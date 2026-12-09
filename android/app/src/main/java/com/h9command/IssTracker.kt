package com.h9command

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.PI
import kotlin.math.acos
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.cbrt
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Live International Space Station (ISS / ARISS) tracker.
 * Uses Open-Notify (real-time lat/lon), CelesTrak NORAD 25544 TLE (90-min orbit track + offline propagation),
 * and computes observer Azimuth/Elevation/Slant Range & RF footprint.
 */
class IssTracker(
    private val onTelemetry: (IssTelemetry) -> Unit,
    private val onTleUpdated: (rawTle: String) -> Unit
) {
    data class Tle(
        val name: String,
        val epochYear: Int,
        val epochDay: Double,
        val incDeg: Double,
        val raanDeg: Double,
        val ecc: Double,
        val argPerDeg: Double,
        val meanAnomDeg: Double,
        val meanMotionRevPerDay: Double
    )

    data class LookAngles(val azDeg: Double, val elDeg: Double, val slantKm: Double)

    data class SatPass(val aosUtc: Long, val losUtc: Long, val aosAz: Int, val losAz: Int, val maxEl: Double)

    data class SatSpec(
        val catnr: Int,
        val name: String,
        val downMhz: Double,
        val upMhz: Double,
        val tone: String,
        val mode: String,
        val fallbackTle: String
    )

    data class IssTelemetry(
        val lat: Double,
        val lon: Double,
        val altKm: Double,
        val velKmh: Double,
        val footprintKm: Double,
        val look: LookAngles?,
        val source: String,
        val track: List<Pair<Double, Double>>
    )

    companion object {
        private const val EARTH_RADIUS_KM = 6371.0
        private const val EARTH_EQ_KM = 6378.137
        private const val MU_KM3_S2 = 398600.4418
        private const val J2 = 1.08262668e-3
        private const val OPEN_NOTIFY_URL = "http://api.open-notify.org/iss-now.json"
        private const val CELESTRAK_TLE_URL = "https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=TLE"
        private const val CELESTRAK_AMATEUR_URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP=amateur&FORMAT=TLE"

        // Fallback recent ISS TLE so track/position still propagates cleanly if device is offline on first launch
        const val DEFAULT_TLE =
            "ISS (ZARYA)\n" +
                "1 25544U 98067A   26342.93840586  .00007265  00000+0  13607-3 0  9999\n" +
                "2 25544  51.6296 155.2355 0007295 109.3959 250.7819 15.49794853598847"

        val AMATEUR_SATS = listOf(
            SatSpec(25544, "ISS (ARISS)", 145.800, 145.990, "67.0", "FM Voice / 145.825 APRS", DEFAULT_TLE),
            SatSpec(27607, "SO-50", 436.795, 145.850, "67.0", "FM Repeater (74.4 arm)",
                "SO-50\n1 27607U 02058C   26342.50000000  .00000500  00000+0  40000-4 0  9991\n2 27607  64.5550  82.1200 0058000 120.4000 240.1000 14.74950000280001"),
            SatSpec(43017, "AO-91 (RadFxSat)", 145.960, 435.250, "67.0", "FM Repeater",
                "AO-91\n1 43017U 17073E   26342.50000000  .00002000  00000+0  10000-3 0  9992\n2 43017  97.5400  45.3000 0140000 210.0000 150.0000 14.81200000470002"),
            SatSpec(43678, "PO-101 (Diwata-2)", 145.900, 437.500, "141.3", "FM Repeater",
                "PO-101\n1 43678U 18084H   26342.50000000  .00001200  00000+0  60000-4 0  9993\n2 43678  97.8000 112.0000 0016000  95.0000 265.0000 14.87500000430003"),
            SatSpec(33591, "NOAA-19", 137.100, 0.0, "-", "APT Weather (137.1 MHz)",
                "NOAA 19\n1 33591U 09005A   26342.50000000  .00000150  00000+0  90000-4 0  9994\n2 33591  99.1000 310.0000 0014000 150.0000 210.0000 14.12500000910004")
        )

        fun parseTleCatalog(text: String): Map<Int, Tle> {
            val out = LinkedHashMap<Int, Tle>()
            val lines = text.lines().map { it.trimEnd() }.filter { it.isNotBlank() }
            var i = 0
            while (i < lines.size - 1) {
                val cur = lines[i]
                if (cur.startsWith("1 ") && i + 1 < lines.size && lines[i + 1].startsWith("2 ")) {
                    val name = if (i > 0 && !lines[i - 1].startsWith("1 ") && !lines[i - 1].startsWith("2 ")) lines[i - 1].trim() else "SAT"
                    val block = "$name\n${lines[i]}\n${lines[i + 1]}"
                    val catnr = lines[i].substring(2, 7).trim().toIntOrNull()
                    val parsed = parseTle(block)
                    if (catnr != null && parsed != null) out[catnr] = parsed
                    i += 2
                } else {
                    i += 1
                }
            }
            return out
        }

        fun computeDopplerHz(tle: Tle, obsLat: Double, obsLon: Double, utcSec: Double, downMhz: Double, upMhz: Double): Pair<Double, Double> {
            val (lat1, lon1, alt1) = propagateTle(tle, utcSec - 1.0)
            val (lat2, lon2, alt2) = propagateTle(tle, utcSec + 1.0)
            val l1 = computeLookAngles(obsLat, obsLon, lat1, lon1, alt1)
            val l2 = computeLookAngles(obsLat, obsLon, lat2, lon2, alt2)
            val rangeRateKmS = (l2.slantKm - l1.slantKm) / 2.0
            val cKmS = 299792.458
            val dDown = if (downMhz > 0) -downMhz * 1e6 * (rangeRateKmS / cKmS) else 0.0
            val dUp = if (upMhz > 0) upMhz * 1e6 * (rangeRateKmS / cKmS) else 0.0
            return dDown to dUp
        }

        fun predictPasses(
            tle: Tle,
            obsLat: Double,
            obsLon: Double,
            startUtcSec: Double,
            hoursAhead: Int = 24
        ): List<SatPass> {
            val arr = ArrayList<SatPass>()
            val endSec = startUtcSec + hoursAhead * 3600.0
            var t = startUtcSec
            var inPass = false
            var aos = 0.0
            var aosAz = 0.0
            var maxEl = -90.0
            while (t <= endSec && arr.size < 5) {
                val (lat, lon, alt) = propagateTle(tle, t)
                val look = computeLookAngles(obsLat, obsLon, lat, lon, alt)
                if (look.elDeg >= 0.0) {
                    if (!inPass) {
                        inPass = true
                        aos = t
                        aosAz = look.azDeg
                        maxEl = look.elDeg
                    } else if (look.elDeg > maxEl) {
                        maxEl = look.elDeg
                    }
                } else if (inPass) {
                    inPass = false
                    if (maxEl >= 5.0) {
                        arr += SatPass(
                            aosUtc = aos.toLong(),
                            losUtc = t.toLong(),
                            aosAz = Math.round(aosAz).toInt(),
                            losAz = Math.round(look.azDeg).toInt(),
                            maxEl = Math.round(maxEl * 10.0) / 10.0
                        )
                    }
                }
                t += 30.0
            }
            return arr
        }

        fun parseTle(text: String): Tle? = runCatching {
            val lines = text.lines().map { it.trimEnd() }.filter { it.isNotBlank() }
            val idx1 = lines.indexOfFirst { it.startsWith("1 ") && it.length >= 60 }
            val idx2 = lines.indexOfFirst { it.startsWith("2 ") && it.length >= 63 }
            if (idx1 < 0 || idx2 <= idx1) return null
            val name = if (idx1 > 0) lines[idx1 - 1].trim() else "ISS (ZARYA)"
            val l1 = lines[idx1]
            val l2 = lines[idx2]
            val yy = l1.substring(18, 20).trim().toInt()
            val epochYear = if (yy < 57) 2000 + yy else 1900 + yy
            val epochDay = l1.substring(20, 32).trim().toDouble()
            val incDeg = l2.substring(8, 16).trim().toDouble()
            val raanDeg = l2.substring(17, 25).trim().toDouble()
            val ecc = ("0." + l2.substring(26, 33).trim()).toDouble()
            val argPerDeg = l2.substring(34, 42).trim().toDouble()
            val meanAnomDeg = l2.substring(43, 51).trim().toDouble()
            val meanMotion = l2.substring(52, 63).trim().toDouble()
            Tle(name, epochYear, epochDay, incDeg, raanDeg, ecc, argPerDeg, meanAnomDeg, meanMotion)
        }.getOrNull()

        fun propagateTle(tle: Tle, utcSeconds: Double): Triple<Double, Double, Double> {
            val jd = 2440587.5 + utcSeconds / 86400.0
            val epochJd = julianJan1(tle.epochYear) + (tle.epochDay - 1.0)
            val dtSec = (jd - epochJd) * 86400.0

            val nRad = tle.meanMotionRevPerDay * 2.0 * PI / 86400.0
            val a = cbrt(MU_KM3_S2 / (nRad * nRad))
            val inc = Math.toRadians(tle.incDeg)
            val e = tle.ecc
            val p = a * (1.0 - e * e)

            val j2Factor = J2 * (EARTH_EQ_KM / p) * (EARTH_EQ_KM / p) * nRad
            val raanRate = -1.5 * j2Factor * cos(inc)
            val argpRate = 0.75 * j2Factor * (5.0 * cos(inc) * cos(inc) - 1.0)

            val raan = Math.toRadians(tle.raanDeg) + raanRate * dtSec
            val argp = Math.toRadians(tle.argPerDeg) + argpRate * dtSec
            val m = normalizeRad(Math.toRadians(tle.meanAnomDeg) + nRad * dtSec)

            var eAnom = m
            repeat(6) {
                eAnom -= (eAnom - e * sin(eAnom) - m) / (1.0 - e * cos(eAnom))
            }

            val nu = atan2(sqrt(1.0 - e * e) * sin(eAnom), cos(eAnom) - e)
            val r = a * (1.0 - e * cos(eAnom))
            val u = argp + nu

            val cosR = cos(raan); val sinR = sin(raan)
            val cosU = cos(u); val sinU = sin(u)
            val cosI = cos(inc); val sinI = sin(inc)

            val xEci = r * (cosR * cosU - sinR * sinU * cosI)
            val yEci = r * (sinR * cosU + cosR * sinU * cosI)
            val zEci = r * (sinU * sinI)

            val gmst = Math.toRadians((280.46061837 + 360.98564736629 * (jd - 2451545.0)) % 360.0)
            val cosG = cos(gmst); val sinG = sin(gmst)
            val xEcef = cosG * xEci + sinG * yEci
            val yEcef = -sinG * xEci + cosG * yEci

            val lat = Math.toDegrees(atan2(zEci, hypot(xEcef, yEcef)))
            val lon = wrapLonDeg(Math.toDegrees(atan2(yEcef, xEcef)))
            val alt = (r - EARTH_RADIUS_KM).coerceIn(200.0, 40000.0)
            return Triple(lat, lon, alt)
        }

        fun computeLookAngles(
            obsLat: Double,
            obsLon: Double,
            satLat: Double,
            satLon: Double,
            satAltKm: Double
        ): LookAngles {
            val oLat = Math.toRadians(obsLat)
            val oLon = Math.toRadians(obsLon)
            val sLat = Math.toRadians(satLat)
            val sLon = Math.toRadians(satLon)

            val ox = EARTH_RADIUS_KM * cos(oLat) * cos(oLon)
            val oy = EARTH_RADIUS_KM * cos(oLat) * sin(oLon)
            val oz = EARTH_RADIUS_KM * sin(oLat)

            val rSat = EARTH_RADIUS_KM + satAltKm
            val sx = rSat * cos(sLat) * cos(sLon)
            val sy = rSat * cos(sLat) * sin(sLon)
            val sz = rSat * sin(sLat)

            val dx = sx - ox; val dy = sy - oy; val dz = sz - oz
            val slant = sqrt(dx * dx + dy * dy + dz * dz).coerceAtLeast(1e-6)

            val east = -sin(oLon) * dx + cos(oLon) * dy
            val north = -sin(oLat) * cos(oLon) * dx - sin(oLat) * sin(oLon) * dy + cos(oLat) * dz
            val up = cos(oLat) * cos(oLon) * dx + cos(oLat) * sin(oLon) * dy + sin(oLat) * dz

            val az = (Math.toDegrees(atan2(east, north)) + 360.0) % 360.0
            val el = Math.toDegrees(asin((up / slant).coerceIn(-1.0, 1.0)))
            return LookAngles(az, el, slant)
        }

        private fun julianJan1(year: Int): Double {
            val y = year - 1
            val a = y / 100
            val b = 2 - a + (a / 4)
            return kotlin.math.floor(365.25 * (y + 4716)) + kotlin.math.floor(30.6001 * 14) + 1.0 + b - 1524.5
        }

        private fun normalizeRad(v: Double): Double {
            val twoPi = 2.0 * PI
            var r = v % twoPi
            if (r < 0) r += twoPi
            return r
        }

        private fun wrapLonDeg(deg: Double): Double {
            var d = ((deg + 180.0) % 360.0 + 360.0) % 360.0 - 180.0
            if (d == -180.0 && deg > 0) d = 180.0
            return d
        }
    }

    private val exec = Executors.newSingleThreadScheduledExecutor()
    private val active = AtomicBoolean(false)
    private var pollTask: ScheduledFuture<*>? = null

    @Volatile private var obsLat = 39.9208
    @Volatile private var obsLon = 32.8541
    @Volatile private var obsValid = false
    @Volatile private var currentTle: Tle? = parseTle(DEFAULT_TLE)
    private val catalogTles = ConcurrentHashMap<Int, Tle>().apply {
        AMATEUR_SATS.forEach { s -> parseTle(s.fallbackTle)?.let { put(s.catnr, it) } }
    }
    private var lastTleFetchMs = 0L

    fun fetchAmateurCatalog(): String {
        val raw = fetchText(CELESTRAK_AMATEUR_URL)
        if (!raw.isNullOrBlank()) {
            parseTleCatalog(raw).forEach { (k, v) -> catalogTles[k] = v }
        }
        return raw ?: ""
    }

    fun computeSatellitesJson(lat: Double, lon: Double, refreshOnline: Boolean): String {
        if (refreshOnline) runCatching { fetchAmateurCatalog() }
        val nowSec = System.currentTimeMillis() / 1000.0
        val out = JSONArray()
        for (spec in AMATEUR_SATS) {
            val tle = catalogTles[spec.catnr] ?: parseTle(spec.fallbackTle) ?: continue
            val (sLat, sLon, sAlt) = propagateTle(tle, nowSec)
            val look = computeLookAngles(lat, lon, sLat, sLon, sAlt)
            val (dDown, dUp) = computeDopplerHz(tle, lat, lon, nowSec, spec.downMhz, spec.upMhz)
            val passes = JSONArray().apply {
                for (p in predictPasses(tle, lat, lon, nowSec, 24)) {
                    put(JSONObject()
                        .put("aosUtc", p.aosUtc)
                        .put("losUtc", p.losUtc)
                        .put("aosAz", p.aosAz)
                        .put("losAz", p.losAz)
                        .put("maxEl", p.maxEl))
                }
            }
            out.put(JSONObject()
                .put("catnr", spec.catnr)
                .put("name", spec.name)
                .put("downMhz", spec.downMhz)
                .put("upMhz", spec.upMhz)
                .put("rxDopplerMhz", if (spec.downMhz > 0) Math.round((spec.downMhz + dDown / 1e6) * 100000.0) / 100000.0 else 0.0)
                .put("txDopplerMhz", if (spec.upMhz > 0) Math.round((spec.upMhz + dUp / 1e6) * 100000.0) / 100000.0 else 0.0)
                .put("tone", spec.tone)
                .put("mode", spec.mode)
                .put("azDeg", Math.round(look.azDeg))
                .put("elDeg", Math.round(look.elDeg * 10.0) / 10.0)
                .put("slantKm", Math.round(look.slantKm))
                .put("passes", passes))
        }
        return out.toString()
    }

    fun isActive(): Boolean = active.get()

    fun setCachedTle(rawTle: String) {
        if (rawTle.isNotBlank()) {
            parseTle(rawTle)?.let { currentTle = it }
        }
    }

    fun setObserver(lat: Double, lon: Double, valid: Boolean) {
        if (valid) {
            obsLat = lat
            obsLon = lon
            obsValid = true
        }
    }

    fun start() {
        if (active.getAndSet(true)) return
        pollTask = exec.scheduleAtFixedRate({
            runCatching { pollOnce() }
        }, 0, 4, TimeUnit.SECONDS)
    }

    fun stop() {
        active.set(false)
        pollTask?.cancel(false)
        pollTask = null
    }

    fun shutdown() {
        stop()
        exec.shutdownNow()
    }

    private fun pollOnce() {
        if (!active.get()) return
        val nowMs = System.currentTimeMillis()
        if (nowMs - lastTleFetchMs > 6 * 3600_000L) {
            fetchText(CELESTRAK_TLE_URL)?.let { raw ->
                parseTle(raw)?.let { parsed ->
                    currentTle = parsed
                    lastTleFetchMs = nowMs
                    onTleUpdated(raw)
                }
            }
        }

        val nowSec = nowMs / 1000.0
        val tle = currentTle
        val tlePos = tle?.let { propagateTle(it, nowSec) }
        val altKm = tlePos?.third ?: 418.0
        val velKmh = sqrt(MU_KM3_S2 / (EARTH_RADIUS_KM + altKm)) * 3600.0
        val footprintKm = acos(EARTH_RADIUS_KM / (EARTH_RADIUS_KM + altKm)) * EARTH_RADIUS_KM

        val livePos = fetchLiveOpenNotify()
        val lat: Double
        val lon: Double
        val source: String
        if (livePos != null) {
            lat = livePos.first
            lon = livePos.second
            source = "LIVE"
        } else if (tlePos != null) {
            lat = tlePos.first
            lon = tlePos.second
            source = "TLE"
        } else {
            return
        }

        val track = if (tle != null) {
            val pts = ArrayList<Pair<Double, Double>>(46)
            for (step in 0..45) {
                val (pLat, pLon, _) = propagateTle(tle, nowSec + step * 120.0)
                pts += pLat to pLon
            }
            pts
        } else emptyList()

        val look = if (obsValid) computeLookAngles(obsLat, obsLon, lat, lon, altKm) else null
        onTelemetry(IssTelemetry(lat, lon, altKm, velKmh, footprintKm, look, source, track))
    }

    private fun fetchLiveOpenNotify(): Pair<Double, Double>? = runCatching {
        val body = fetchText(OPEN_NOTIFY_URL) ?: return null
        val json = JSONObject(body)
        if (json.optString("message") != "success") return null
        val pos = json.getJSONObject("iss_position")
        pos.getString("latitude").toDouble() to pos.getString("longitude").toDouble()
    }.getOrNull()

    private fun fetchText(urlStr: String): String? = runCatching {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            connectTimeout = 4000
            readTimeout = 4500
            setRequestProperty("User-Agent", "H9Command/1.0.4 (TD-H9 ISS Tracker)")
        }
        try {
            if (conn.responseCode == 200) conn.inputStream.bufferedReader().use { it.readText() } else null
        } finally {
            conn.disconnect()
        }
    }.getOrNull()
}
