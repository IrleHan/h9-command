package com.h9command

import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.exp
import kotlin.random.Random

class SimulatorEngine(
    private val onEvent: (KissCodec.H9Event) -> Unit
) {
    private val exec = Executors.newSingleThreadScheduledExecutor()
    private val active = AtomicBoolean(false)
    private var tickTask: ScheduledFuture<*>? = null

    @Volatile private var mode = KissCodec.MODE_VFO
    @Volatile private var freq10 = 14_480_000L
    @Volatile private var am = false
    @Volatile private var spk = false
    @Volatile private var txOn = false
    @Volatile private var specStart10 = 14_400_000L
    @Volatile private var specStep10 = 2_500L
    @Volatile private var specBins = 120
    @Volatile private var catchBand = 0
    @Volatile private var centerLat = 39.9208 // Ankara default; updated if Phone GPS moves
    @Volatile private var centerLon = 32.8541
    private var tickCount = 0L

    private data class SimStation(
        val call: String,
        var latOff: Double,
        var lonOff: Double,
        val dLat: Double,
        val dLon: Double,
        val symTable: Char,
        val symCode: Char,
        val comment: String
    )

    private val stations = mutableListOf(
        SimStation("TA2H9-7", 0.012, 0.018, 0.0004, -0.0003, '/', '[', "Kizilay Mobil 144.800"),
        SimStation("TB2KIL-9", -0.015, -0.022, -0.0003, 0.0005, '/', '>', "Cankaya Track TD-H9"),
        SimStation("YM2KAE-1", 0.038, -0.011, 0.0, 0.0, '/', '#', "Ankara Digipeater WIDE1-1"),
        SimStation("TA2BCR-10", -0.028, 0.032, 0.0, 0.0, '/', '&', "IGate Ankara 73"),
        SimStation("TB2ABC-5", 0.007, -0.036, 0.0002, 0.0002, '/', 'b', "Bike Mobile Eymir"),
        SimStation("YM2WX-13", 0.024, 0.044, 0.0, 0.0, '/', '_', "c090s008g014t064r000p000h48b10152 H9WX")
    )

    // Strong RF carriers in 10 Hz units + label / tone
    private val carriers = listOf(
        Triple(14_480_000L, 96, 0xFFFF), // APRS burst
        Triple(14_550_000L, 88, 885),    // 2m Simplex 88.5 Hz
        Triple(14_560_000L, 92, 885),    // 2m Repeater
        Triple(14_575_000L, 74, 0x8023), // DCS 023N
        Triple(43_350_000L, 84, 1000),   // 70cm Simplex
        Triple(43_392_000L, 94, 0xFFFF), // ISM 433.92
        Triple(44_600_625L, 82, 885),    // PMR Ch1
        Triple(44_605_625L, 78, 1000),   // PMR Ch5
        Triple(12_150_000L, 70, 0xFFFF)  // Airband AM
    )

    fun isActive(): Boolean = active.get()

    fun updateAnchorGps(lat: Double, lon: Double) {
        if (lat != 0.0 && lon != 0.0) {
            centerLat = lat
            centerLon = lon
        }
    }

    fun start() {
        if (active.getAndSet(true)) return
        tickCount = 0L
        emitStatus()
        // Emit initial APRS snapshot right away so Map + APRS Feed are populated immediately
        exec.execute {
            stations.indices.forEach { emitStationPacket(it) }
            emitNmeaFix()
        }
        tickTask = exec.scheduleAtFixedRate({
            runCatching { step() }
        }, 80, 65, TimeUnit.MILLISECONDS)
    }

    fun stop() {
        active.set(false)
        txOn = false
        tickTask?.cancel(false)
        tickTask = null
    }

    fun shutdown() {
        stop()
        exec.shutdownNow()
    }

    fun handleCommand(rawKiss: ByteArray) {
        KissCodec.KissStreamFramer { cmd, payload ->
            if (cmd == KissCodec.CMD_DATA) {
                if (!KissCodec.isTxBandAllowed(freq10)) {
                    onEvent(KissCodec.H9Event.TxAckEvent(false, 1))
                    return@KissStreamFramer
                }
                val pkt = KissCodec.decodeAprs(payload)
                onEvent(KissCodec.H9Event.TxAckEvent(true, 0))
                if (pkt != null && pkt.kind == "MSG" && !pkt.msgId.isNullOrBlank()) {
                    val sender = pkt.addressee ?: "TA2H9-7"
                    val myCall = pkt.src
                    exec.schedule({
                        if (!active.get()) return@schedule
                        val ackInfo = KissCodec.formatAprsMessage(myCall, "ack${pkt.msgId}")
                        KissCodec.encodeAx25(sender, "APH901", "WIDE1-1", ackInfo)?.let { ax ->
                            onEvent(KissCodec.H9Event.AprsFrameEvent(ax, KissCodec.decodeAprs(ax)))
                        }
                    }, 900, TimeUnit.MILLISECONDS)
                    if (!pkt.text.startsWith("ack", ignoreCase = true)) {
                        exec.schedule({
                            if (!active.get()) return@schedule
                            val replyInfo = KissCodec.formatAprsMessage(
                                myCall,
                                "QSL 73 de $sender (Demo)",
                                ((Random.nextInt(10, 99))).toString()
                            )
                            KissCodec.encodeAx25(sender, "APH901", "WIDE1-1", replyInfo)?.let { ax ->
                                onEvent(KissCodec.H9Event.AprsFrameEvent(ax, KissCodec.decodeAprs(ax)))
                            }
                        }, 2100, TimeUnit.MILLISECONDS)
                    }
                }
                return@KissStreamFramer
            }

            if (cmd == KissCodec.CMD_SET_HARDWARE && payload.size >= 3 &&
                payload[0] == 'H'.code.toByte() && payload[1] == 'L'.code.toByte()
            ) {
                val op = payload[2].toInt() and 0xFF
                when (op) {
                    KissCodec.CMD_PING -> emitStatus()
                    KissCodec.CMD_TUNE -> if (payload.size >= 9) {
                        txOn = false
                        mode = KissCodec.MODE_VFO
                        freq10 = le32(payload, 3)
                        am = payload[7].toInt() != 0
                        spk = payload[8].toInt() != 0
                        emitStatus()
                    }
                    KissCodec.CMD_SPEC_START -> if (payload.size >= 14) {
                        txOn = false
                        specStart10 = le32(payload, 3)
                        specStep10 = le32(payload, 7).coerceAtLeast(100L)
                        specBins = le16(payload, 11).coerceIn(10, 240)
                        am = payload[13].toInt() != 0
                        mode = KissCodec.MODE_SPEC
                    }
                    KissCodec.CMD_SPEC_STOP -> {
                        mode = KissCodec.MODE_VFO
                        emitStatus()
                    }
                    KissCodec.CMD_APRS_MODE -> if (payload.size >= 8) {
                        txOn = false
                        mode = KissCodec.MODE_APRS
                        freq10 = le32(payload, 3)
                        am = false
                        spk = payload[7].toInt() != 0
                        emitStatus()
                    }
                    KissCodec.CMD_CATCH_START -> if (payload.size >= 4) {
                        txOn = false
                        mode = KissCodec.MODE_CATCH
                        catchBand = payload[3].toInt() and 0xFF
                        emitStatus()
                    }
                    KissCodec.CMD_SET_AUDIO -> if (payload.size >= 4) {
                        spk = payload[3].toInt() != 0
                        emitStatus()
                    }
                    KissCodec.CMD_VOICE_PTT -> if (payload.size >= 8) {
                        val on = payload[3].toInt() != 0
                        val f = le32(payload, 4).let { if (it == 0L) freq10 else it }
                        if (on && !KissCodec.isTxBandAllowed(f)) {
                            onEvent(KissCodec.H9Event.TxAckEvent(false, 1))
                        } else {
                            freq10 = f
                            txOn = on
                            onEvent(KissCodec.H9Event.TxAckEvent(true, if (on) 2 else 3))
                            emitStatus()
                        }
                    }
                }
            }
        }.feed(rawKiss)
    }

    private fun step() {
        tickCount++
        if (mode == KissCodec.MODE_SPEC && !txOn) {
            val bins = IntArray(specBins)
            for (i in 0 until specBins) {
                val bf = specStart10 + i * specStep10
                bins[i] = simRssiAt(bf)
            }
            var off = 0
            while (off < specBins) {
                val take = (specBins - off).coerceAtMost(40)
                onEvent(
                    KissCodec.H9Event.SpecChunkEvent(
                        off, specBins, specStart10, specStep10, bins.copyOfRange(off, off + take)
                    )
                )
                off += take
            }
        }
        if (tickCount % 4L == 0L) emitStatus()
        if (mode == KissCodec.MODE_CATCH && tickCount % 28L == 0L) {
            val pool = carriers.filter {
                when (catchBand) {
                    1 -> it.first <= 29_999_999L
                    2 -> it.first > 29_999_999L
                    else -> true
                }
            }
            val pick = pool[Random.nextInt(pool.size)]
            val db = (pick.second + Random.nextInt(-5, 6)).coerceIn(30, 125)
            onEvent(KissCodec.H9Event.CatchHitEvent(pick.first, pick.third, KissCodec.formatTone(pick.third), db))
        }
        if (tickCount % 32L == 0L) {
            emitNmeaFix()
        }
        if (tickCount % 45L == 0L) {
            val idx = ((tickCount / 45L) % stations.size).toInt()
            val s = stations[idx]
            s.latOff += s.dLat * (if ((tickCount / 400L) % 2L == 0L) 1.0 else -1.0)
            s.lonOff += s.dLon * (if ((tickCount / 400L) % 2L == 0L) 1.0 else -1.0)
            emitStationPacket(idx)
        }
    }

    private fun simRssiAt(f10: Long): Int {
        var db = 39.0 + Random.nextDouble(-2.5, 3.2)
        for ((cf, amp, _) in carriers) {
            val diff = kotlin.math.abs(f10 - cf).toDouble()
            if (diff < 6000.0) {
                val burst = if (cf == 14_480_000L && (tickCount % 5L != 0L)) 0.35 else 1.0
                val bump = (amp - 40.0) * burst * exp(-(diff * diff) / (2.0 * 950.0 * 950.0))
                db = maxOf(db, 40.0 + bump + Random.nextDouble(-2.0, 2.0))
            }
        }
        return db.toInt().coerceIn(28, 128)
    }

    private fun emitStatus() {
        val db = if (txOn) 120 else simRssiAt(freq10)
        val match = carriers.firstOrNull { kotlin.math.abs(it.first - freq10) <= 1250L }
        val tone = if (!am && match != null && db >= 52) match.third else 0xFFFF
        val noise = ((110 - db) / 2).coerceIn(4, 65)
        onEvent(
            KissCodec.H9Event.StatusEvent(
                1, mode, freq10, am, spk, db, noise, tone, KissCodec.formatTone(tone), txOn, 9
            )
        )
    }

    private fun emitStationPacket(idx: Int) {
        val s = stations[idx]
        val lat = centerLat + s.latOff
        val lon = centerLon + s.lonOff
        val info = KissCodec.formatAprsPosition(lat, lon, s.symTable, s.symCode, s.comment)
        val ax = KissCodec.encodeAx25(s.call, "APH901", "WIDE1-1", info) ?: return
        onEvent(KissCodec.H9Event.AprsFrameEvent(ax, KissCodec.decodeAprs(ax)))
    }

    private fun emitNmeaFix() {
        val latAbs = kotlin.math.abs(centerLat)
        val lonAbs = kotlin.math.abs(centerLon)
        val latStr = String.format(Locale.US, "%02d%07.4f", latAbs.toInt(), (latAbs - latAbs.toInt()) * 60.0)
        val lonStr = String.format(Locale.US, "%03d%07.4f", lonAbs.toInt(), (lonAbs - lonAbs.toInt()) * 60.0)
        val line = "\$GNRMC,093000.00,A,$latStr,${if (centerLat >= 0) 'N' else 'S'},$lonStr,${if (centerLon >= 0) 'E' else 'W'},0.0,0.0,091226,,,A*00"
        onEvent(KissCodec.H9Event.GpsNmeaEvent(line, KissCodec.parseNmea(line)))
    }

    private fun le32(b: ByteArray, o: Int): Long =
        (b[o].toLong() and 0xFF) or
            ((b[o + 1].toLong() and 0xFF) shl 8) or
            ((b[o + 2].toLong() and 0xFF) shl 16) or
            ((b[o + 3].toLong() and 0xFF) shl 24)

    private fun le16(b: ByteArray, o: Int): Int =
        (b[o].toInt() and 0xFF) or ((b[o + 1].toInt() and 0xFF) shl 8)
}
