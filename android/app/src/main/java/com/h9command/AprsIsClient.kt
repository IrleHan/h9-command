package com.h9command

import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Pure Kotlin APRS-IS TCP client for uploading packets directly to aprs.fi
 * (via Tier-2 APRS-IS servers such as euro.aprs2.net:14580 or rotate.aprs2.net:14580).
 */
class AprsIsClient {
    companion object {
        const val DEFAULT_HOST = "euro.aprs2.net"
        const val FALLBACK_HOST = "rotate.aprs2.net"
        const val DEFAULT_PORT = 14580

        fun computePasscode(callsign: String): Int {
            val base = callsign.trim().uppercase(Locale.US).substringBefore('-')
            var hash = 0x73e2
            var i = 0
            while (i < base.length) {
                hash = hash xor (base[i].code shl 8)
                if (i + 1 < base.length) {
                    hash = hash xor base[i + 1].code
                }
                i += 2
            }
            return hash and 0x7FFF
        }

        private fun sanitizeLine(s: String): String =
            s.replace("\r", "").replace("\n", "")

        fun buildDirectPacket(srcCall: String, info: String): String {
            val src = sanitizeLine(srcCall.trim().uppercase(Locale.US))
            return "$src>APH901,TCPIP*:${sanitizeLine(info)}"
        }

        fun buildIGatePacket(rawTnc2: String, gateCall: String): String? {
            val cleanRaw = sanitizeLine(rawTnc2)
            val colon = cleanRaw.indexOf(':')
            if (colon <= 0 || colon >= cleanRaw.lastIndex) return null
            val header = cleanRaw.substring(0, colon)
            val info = cleanRaw.substring(colon + 1)
            val upperHdr = header.uppercase(Locale.US)
            if (upperHdr.contains("TCPIP") || upperHdr.contains("NOGATE") || upperHdr.contains("RFONLY")) {
                return null
            }
            val gate = sanitizeLine(gateCall.trim().uppercase(Locale.US))
            if (gate.isEmpty()) return null
            return "$header,qAR,$gate:$info"
        }

        fun buildFilterLogin(
            callsign: String,
            passcode: String,
            lat: Double,
            lon: Double,
            radiusKm: Int
        ): String {
            val cleanCall = sanitizeLine(callsign.trim().uppercase(Locale.US)).ifEmpty { "N0CALL" }
            val cleanPass = sanitizeLine(passcode.trim()).ifEmpty { "-1" }
            val base = cleanCall.substringBefore('-')
            val group = if (cleanCall == "N0CALL" || base.isEmpty()) "" else " g/$base*"
            return if (radiusKm <= 0) {
                "user $cleanCall pass $cleanPass vers H9Command 1.3.3 filter t/pmw$group"
            } else {
                val r = radiusKm.coerceIn(10, 20_000)
                String.format(
                    Locale.US,
                    "user %s pass %s vers H9Command 1.3.3 filter r/%.3f/%.3f/%d%s",
                    cleanCall,
                    cleanPass,
                    lat,
                    lon,
                    r,
                    group
                )
            }
        }
    }

    private val exec = Executors.newSingleThreadExecutor()
    private val streamRunning = AtomicBoolean(false)
    @Volatile private var streamSocket: Socket? = null
    private var streamThread: Thread? = null

    fun uploadPacket(
        host: String,
        port: Int,
        loginCall: String,
        passcode: String,
        tnc2Line: String,
        onResult: (ok: Boolean, msg: String) -> Unit
    ) {
        val cleanCall = loginCall.trim().uppercase(Locale.US)
        if (cleanCall.isEmpty() || cleanCall == "N0CALL") {
            onResult(false, "Valid amateur callsign required for aprs.fi")
            return
        }
        val cleanPass = if (passcode.trim().equals("AUTO", ignoreCase = true) || passcode.isBlank()) {
            computePasscode(cleanCall).toString()
        } else {
            passcode.trim()
        }
        val targetHost = host.trim().ifEmpty { DEFAULT_HOST }
        val targetPort = if (port in 1..65535) port else DEFAULT_PORT

        exec.execute {
            val candidates = if (targetHost.equals(FALLBACK_HOST, ignoreCase = true)) {
                listOf(targetHost to targetPort)
            } else {
                listOf(targetHost to targetPort, FALLBACK_HOST to DEFAULT_PORT)
            }

            val cleanPayload = sanitizeLine(tnc2Line)
            var lastErr = "Connection failed"
            for ((h, p) in candidates) {
                val res = trySend(h, p, cleanCall, cleanPass, cleanPayload)
                if (res.first) {
                    onResult(true, res.second)
                    return@execute
                }
                lastErr = res.second
                // Do not retry fallback if server explicitly rejected verification
                if (lastErr.contains("unverified", ignoreCase = true)) break
            }
            onResult(false, lastErr)
        }
    }

    private fun trySend(
        host: String,
        port: Int,
        call: String,
        passcode: String,
        tnc2Line: String
    ): Pair<Boolean, String> = try {
        Socket().use { sock ->
            sock.soTimeout = 5500
            sock.connect(InetSocketAddress(host, port), 5500)
            val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.US_ASCII))
            val writer = OutputStreamWriter(sock.getOutputStream(), Charsets.US_ASCII)

            // Read initial server banner (# javAPRSSrvr ...)
            reader.readLine()
            writer.write("user $call pass $passcode vers H9Command 1.3.3\r\n")
            writer.flush()

            var verified = false
            var logResp = ""
            for (i in 0 until 6) {
                val line = reader.readLine() ?: break
                if (line.startsWith("# logresp", ignoreCase = true)) {
                    logResp = line
                    verified = line.contains("verified", ignoreCase = true) &&
                        !line.contains("unverified", ignoreCase = true)
                    break
                }
            }

            if (!verified) {
                return false to (if (logResp.isNotEmpty()) "aprs.fi rejected: $logResp" else "No APRS-IS login response")
            }

            writer.write("$tnc2Line\r\n")
            writer.flush()
            true to "Uploaded to aprs.fi ($host)"
        }
    } catch (t: Throwable) {
        false to "APRS-IS error ($host): ${t.message ?: t.javaClass.simpleName}"
    }

    fun startStream(
        host: String,
        port: Int,
        callsign: String,
        passcode: String,
        lat: Double,
        lon: Double,
        radiusKm: Int,
        onPacket: (KissCodec.AprsPacket) -> Unit,
        onState: (connected: Boolean, status: String, rxCount: Int) -> Unit
    ) {
        stopStream()
        val targetHost = host.trim().ifEmpty { DEFAULT_HOST }
        val targetPort = if (port in 1..65535) port else DEFAULT_PORT
        val cleanCall = callsign.trim().uppercase(Locale.US)
        val loginLine = buildFilterLogin(callsign, passcode, lat, lon, radiusKm)
        val scopeLabel = if (radiusKm <= 0) "ALL WORLD" else "${radiusKm.coerceIn(10, 20_000)}km"
        val minIntervalMs = if (radiusKm <= 0 || radiusKm >= 1000) 80L else 0L

        streamRunning.set(true)
        streamThread = Thread({
            val candidates = if (targetHost.equals(FALLBACK_HOST, ignoreCase = true)) {
                listOf(targetHost to targetPort)
            } else {
                listOf(targetHost to targetPort, FALLBACK_HOST to DEFAULT_PORT)
            }
            var rxCount = 0
            var exitMsg = "Disconnected"

            for ((h, p) in candidates) {
                if (!streamRunning.get()) break
                onState(false, "Connecting $h...", rxCount)
                try {
                    Socket().use { sock ->
                        streamSocket = sock
                        sock.soTimeout = 45_000
                        sock.connect(InetSocketAddress(h, p), 6000)
                        val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.ISO_8859_1))
                        val writer = OutputStreamWriter(sock.getOutputStream(), Charsets.US_ASCII)

                        reader.readLine()
                        writer.write("$loginLine\r\n")
                        writer.flush()
                        onState(true, "APRS-IS Live ($h, $scopeLabel)", rxCount)

                        var lastStateAt = System.currentTimeMillis()
                        var lastForwardAt = 0L
                        while (streamRunning.get()) {
                            val line = try {
                                reader.readLine()
                            } catch (_: SocketTimeoutException) {
                                continue
                            } ?: break
                            if (line.isBlank() || line.startsWith('#')) continue
                            val pkt = KissCodec.decodeTnc2(line) ?: continue
                            rxCount++
                            val now = System.currentTimeMillis()
                            val myMsg = pkt.kind == "MSG" && cleanCall != "N0CALL" &&
                                pkt.addressee.equals(cleanCall, ignoreCase = true)
                            if (minIntervalMs == 0L || myMsg || (now - lastForwardAt >= minIntervalMs)) {
                                lastForwardAt = now
                                onPacket(pkt)
                            }
                            if (now - lastStateAt >= 1200L) {
                                lastStateAt = now
                                onState(true, "APRS-IS Live ($h, $scopeLabel)", rxCount)
                            }
                        }
                    }
                    streamSocket = null
                    exitMsg = "APRS-IS stream stopped"
                    break
                } catch (t: Throwable) {
                    streamSocket = null
                    exitMsg = "APRS-IS error ($h): ${t.message ?: t.javaClass.simpleName}"
                }
            }
            streamRunning.set(false)
            onState(false, exitMsg, rxCount)
        }, "H9-AprsIsRx").apply { isDaemon = true; start() }
    }

    fun stopStream() {
        streamRunning.set(false)
        runCatching { streamSocket?.close() }
        streamSocket = null
        streamThread?.let { t -> runCatching { t.join(250) } }
        streamThread = null
    }

    fun shutdown() {
        stopStream()
        exec.shutdownNow()
    }
}
