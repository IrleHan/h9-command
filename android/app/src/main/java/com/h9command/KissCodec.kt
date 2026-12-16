package com.h9command

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import kotlin.math.abs

object KissCodec {
    const val FEND = 0xC0
    const val FESC = 0xDB
    const val TFEND = 0xDC
    const val TFESC = 0xDD

    const val CMD_DATA = 0x00
    const val CMD_SET_HARDWARE = 0x06

    const val MODE_IDLE = 0
    const val MODE_VFO = 1
    const val MODE_SPEC = 2
    const val MODE_APRS = 3
    const val MODE_CATCH = 4

    const val CMD_PING = 0x01
    const val CMD_TUNE = 0x02
    const val CMD_SPEC_START = 0x03
    const val CMD_SPEC_STOP = 0x04
    const val CMD_APRS_MODE = 0x05
    const val CMD_CATCH_START = 0x06
    const val CMD_SET_AUDIO = 0x07
    const val CMD_VOICE_PTT = 0x08
    const val CMD_AUDIO_CFG = 0x09
    const val CMD_AUDIO_TX = 0x0A
    const val CMD_RF_CFG = 0x0B
    const val CMD_CH_READ = 0x0C
    const val CMD_SET_REGION = 0x0D

    const val RSP_STATUS = 0x81
    const val RSP_SPEC_CHUNK = 0x83
    const val RSP_GPS_NMEA = 0x85
    const val RSP_CATCH_HIT = 0x86
    const val RSP_TX_ACK = 0x88
    const val RSP_AUDIO_RX = 0x89
    const val RSP_AUDIO_STAT = 0x8A
    const val RSP_CH_DATA = 0x8C

    const val MIN_RX_10HZ = 1_800_000L
    const val MAX_RX_10HZ = 60_000_000L

    data class GpsFix(val lat: Double, val lon: Double, val valid: Boolean, val sats: Int = 0)

    data class RadioChannel(
        val number: Int,
        val name: String,
        val rxFreq10: Long,
        val txFreq10: Long,
        val rxToneRaw: Int,
        val txToneRaw: Int,
        val rxToneLabel: String,
        val txToneLabel: String,
        val am: Boolean,
        val narrow: Boolean,
        val power: Int
    )

    data class AprsPacket(
        val src: String,
        val dest: String,
        val path: String,
        val kind: String, // POS, MSG, WX, STS
        val lat: Double? = null,
        val lon: Double? = null,
        val symbolTable: Char = '/',
        val symbolCode: Char = '>',
        val text: String = "",
        val addressee: String? = null,
        val msgId: String? = null,
        val ackForId: String? = null,
        val rejForId: String? = null,
        val wxTempC: Int? = null,
        val wxWindKmh: Int? = null,
        val wxHumidity: Int? = null,
        val wxPressureHpa: Double? = null,
        val rawTnc2: String = ""
    )

    sealed class H9Event {
        data class StatusEvent(
            val version: Int,
            val mode: Int,
            val freq10: Long,
            val am: Boolean,
            val spk: Boolean,
            val rssiDb: Int,
            val noise: Int,
            val toneRaw: Int,
            val toneLabel: String,
            val txOn: Boolean,
            val xport: Int,
            val battCv: Int = 0
        ) : H9Event()

        data class SpecChunkEvent(
            val offset: Int,
            val total: Int,
            val start10: Long,
            val step10: Long,
            val binsDb: IntArray
        ) : H9Event()

        data class GpsNmeaEvent(val sentence: String, val fix: GpsFix?) : H9Event()

        data class CatchHitEvent(
            val freq10: Long,
            val toneRaw: Int,
            val toneLabel: String,
            val rssiDb: Int
        ) : H9Event()

        data class TxAckEvent(val ok: Boolean, val code: Int) : H9Event()

        data class AudioRxEvent(
            val seq: Int,
            val stepIndex: Int,
            val predictor: Int,
            val rawFrame: ByteArray
        ) : H9Event()

        data class AudioStatEvent(
            val flags: Int,
            val adcErr: Int,
            val adcMask: Int,
            val peakPct: Int,
            val bkMicLevel: Int,
            val txRingPct: Int = 0
        ) : H9Event() {
            val enabled: Boolean get() = (flags and 1) != 0
            val adcActive: Boolean get() = (flags and 2) != 0
            val txDacActive: Boolean get() = (flags and 4) != 0
            val squelchOpen: Boolean get() = (flags and 8) != 0
        }

        data class AprsFrameEvent(val rawAx25: ByteArray, val packet: AprsPacket?) : H9Event()

        data class ChannelDataEvent(val channel: RadioChannel) : H9Event()

        data class UnknownEvent(val command: Int, val payload: ByteArray) : H9Event()
    }

    class KissStreamFramer(private val onFrame: (cmd: Int, payload: ByteArray) -> Unit) {
        private var state = 0 // 0=WAIT_FEND, 1=WAIT_CMD, 2=DATA, 3=ESC
        private var cmd = 0
        private val buf = ByteArrayOutputStream(512)

        @Synchronized
        fun reset() {
            state = 0
            buf.reset()
        }

        @Synchronized
        fun feed(bytes: ByteArray, length: Int = bytes.size) {
            for (i in 0 until length) {
                val b = bytes[i].toInt() and 0xFF
                if (b == FEND) {
                    if (state >= 2 && buf.size() > 0) {
                        onFrame(cmd, buf.toByteArray())
                    }
                    buf.reset()
                    state = 1
                    continue
                }
                when (state) {
                    0 -> Unit
                    1 -> {
                        cmd = b and 0x0F
                        buf.reset()
                        state = 2
                    }
                    2 -> {
                        if (b == FESC) {
                            state = 3
                        } else if (buf.size() < 520) {
                            buf.write(b)
                        } else {
                            buf.reset()
                            state = 0
                        }
                    }
                    3 -> {
                        val unesc = when (b) {
                            TFEND -> FEND
                            TFESC -> FESC
                            else -> {
                                buf.reset()
                                state = 0
                                continue
                            }
                        }
                        if (buf.size() < 520) {
                            buf.write(unesc)
                            state = 2
                        } else {
                            buf.reset()
                            state = 0
                        }
                    }
                }
            }
        }
    }

    fun kissEncode(cmd: Int, payload: ByteArray): ByteArray {
        val out = ByteArrayOutputStream(payload.size + 16)
        out.write(FEND)
        out.write(cmd and 0x0F)
        for (byte in payload) {
            val b = byte.toInt() and 0xFF
            when (b) {
                FEND -> {
                    out.write(FESC)
                    out.write(TFEND)
                }
                FESC -> {
                    out.write(FESC)
                    out.write(TFESC)
                }
                else -> out.write(b)
            }
        }
        out.write(FEND)
        return out.toByteArray()
    }

    fun isTxBandAllowed(freq10Hz: Long, region2: Boolean = false): Boolean =
        (freq10Hz in 14_400_000L..(if (region2) 14_800_000L else 14_600_000L)) ||
            (freq10Hz in 43_000_000L..44_000_000L)

    fun clampRx(freq10Hz: Long): Long = freq10Hz.coerceIn(MIN_RX_10HZ, MAX_RX_10HZ)

    private fun hlCommand(opcode: Int, bodySize: Int, fill: (ByteBuffer) -> Unit = {}): ByteArray {
        val bb = ByteBuffer.allocate(3 + bodySize).order(ByteOrder.LITTLE_ENDIAN)
        bb.put('H'.code.toByte())
        bb.put('L'.code.toByte())
        bb.put(opcode.toByte())
        fill(bb)
        return kissEncode(CMD_SET_HARDWARE, bb.array())
    }

    fun cmdPing(): ByteArray = hlCommand(CMD_PING, 0)

    fun buildSetRegion(region2: Boolean): ByteArray = hlCommand(CMD_SET_REGION, 1) {
        it.put(if (region2) 1 else 0)
    }

    fun cmdTune(freq10: Long, am: Boolean, spk: Boolean): ByteArray = hlCommand(CMD_TUNE, 6) {
        it.putInt(clampRx(freq10).toInt())
        it.put(if (am) 1 else 0)
        it.put(if (spk) 1 else 0)
    }

    fun cmdSpecStart(start10: Long, step10: Long, bins: Int, am: Boolean): ByteArray =
        hlCommand(CMD_SPEC_START, 11) {
            it.putInt(clampRx(start10).toInt())
            it.putInt(step10.coerceAtLeast(100L).toInt())
            it.putShort(bins.coerceIn(10, 240).toShort())
            it.put(if (am) 1 else 0)
        }

    fun cmdSpecStop(): ByteArray = hlCommand(CMD_SPEC_STOP, 0)

    fun cmdAprsMode(freq10: Long, spk: Boolean): ByteArray = hlCommand(CMD_APRS_MODE, 5) {
        it.putInt(clampRx(freq10).toInt())
        it.put(if (spk) 1 else 0)
    }

    fun cmdCatchStart(band: Int): ByteArray = hlCommand(CMD_CATCH_START, 1) {
        it.put(band.coerceIn(0, 2).toByte())
    }

    fun cmdSetAudio(spk: Boolean): ByteArray = hlCommand(CMD_SET_AUDIO, 1) {
        it.put(if (spk) 1 else 0)
    }

    fun cmdVoicePtt(on: Boolean, freq10: Long): ByteArray = hlCommand(CMD_VOICE_PTT, 5) {
        it.put(if (on) 1 else 0)
        it.putInt(freq10.toInt())
    }

    fun sanitizeAdcMask(adcMask: Int): Int = 0

    fun cmdAudioCfg(
        enable: Boolean,
        squelchDb: Int,
        adcMask: Int,
        rxGain: Int,
        txVol: Int,
        bleChunk: Int
    ): ByteArray = hlCommand(CMD_AUDIO_CFG, 6) {
        it.put(if (enable) 1 else 0)
        it.put(squelchDb.coerceIn(0, 255).toByte())
        it.put(sanitizeAdcMask(adcMask).toByte())
        it.put(rxGain.coerceIn(0, 14).toByte())
        it.put(txVol.coerceIn(0, 30).toByte())
        it.put(bleChunk.coerceIn(20, 180).toByte())
    }

    fun cmdAudioTx(adpcmFrame: ByteArray): ByteArray = hlCommand(CMD_AUDIO_TX, adpcmFrame.size) {
        it.put(adpcmFrame)
    }

    fun cmdRfCfg(
        txFreq10: Long,
        rxToneRaw: Int,
        txToneRaw: Int,
        narrow: Boolean,
        power: Int
    ): ByteArray = hlCommand(CMD_RF_CFG, 10) {
        val tx = if (txFreq10 <= 0L) 0L else clampRx(txFreq10)
        it.putInt(tx.toInt())
        it.putShort((rxToneRaw and 0xFFFF).toShort())
        it.putShort((txToneRaw and 0xFFFF).toShort())
        it.put(if (narrow) 1 else 0)
        it.put(power.coerceIn(0, 2).toByte())
    }

    fun cmdChRead(startCh: Int, count: Int): ByteArray = hlCommand(CMD_CH_READ, 2) {
        it.put(startCh.coerceIn(1, 199).toByte())
        it.put(count.coerceIn(1, 8).toByte())
    }

    fun decodeBcdFreq10(buf: ByteArray, off: Int): Long {
        if (off < 0 || off + 4 > buf.size) return -1L
        var v = 0L
        var p = 1L
        for (i in 0 until 4) {
            val b = buf[off + i].toInt() and 0xFF
            val lo = b and 0x0F
            val hi = (b ushr 4) and 0x0F
            if (lo > 9 || hi > 9) return -1L
            v += (lo + 10 * hi) * p
            p *= 100L
        }
        return v
    }

    fun encodeBcdFreq10(freq10: Long): ByteArray {
        var v = freq10.coerceAtLeast(0L)
        val out = ByteArray(4)
        for (i in 0 until 4) {
            val pair = (v % 100L).toInt()
            out[i] = ((pair % 10) or ((pair / 10) shl 4)).toByte()
            v /= 100L
        }
        return out
    }

    fun formatBcdTone(toneRaw: Int): String {
        val t = toneRaw and 0xFFFF
        if (t == 0xFFFF || t == 0x0000) return "OFF"
        if ((t and 0x8000) != 0) {
            val inv = if ((t and 0x4000) != 0) 'I' else 'N'
            val d1 = (t shr 8) and 7
            val d2 = (t shr 4) and 7
            val d3 = t and 7
            return "D$d1$d2$d3$inv"
        }
        val n3 = (t shr 12) and 0x0F
        val n2 = (t shr 8) and 0x0F
        val n1 = (t shr 4) and 0x0F
        val n0 = t and 0x0F
        if (n3 > 9 || n2 > 9 || n1 > 9 || n0 > 9) return "OFF"
        val tenths = n3 * 1000 + n2 * 100 + n1 * 10 + n0
        if (tenths == 0) return "OFF"
        return String.format(Locale.US, "%.1f Hz", tenths / 10.0)
    }

    fun ctcssTenthsToBcd(tenths: Int): Int {
        val t = tenths.coerceIn(0, 9999)
        val n3 = (t / 1000) % 10
        val n2 = (t / 100) % 10
        val n1 = (t / 10) % 10
        val n0 = t % 10
        return (n3 shl 12) or (n2 shl 8) or (n1 shl 4) or n0
    }

    fun decodeRadioChannel(rec: ByteArray, off: Int = 0): RadioChannel? {
        if (off < 0 || off + 25 > rec.size) return null
        val number = rec[off].toInt() and 0xFF
        if (number !in 1..199) return null
        val rxFreq10 = decodeBcdFreq10(rec, off + 1)
        if (rxFreq10 < MIN_RX_10HZ || rxFreq10 > MAX_RX_10HZ) return null
        val rawTx = decodeBcdFreq10(rec, off + 5)
        val txFreq10 = if (rawTx in MIN_RX_10HZ..MAX_RX_10HZ) rawTx else rxFreq10
        val rxToneRaw = (rec[off + 9].toInt() and 0xFF) or ((rec[off + 10].toInt() and 0xFF) shl 8)
        val txToneRaw = (rec[off + 11].toInt() and 0xFF) or ((rec[off + 12].toInt() and 0xFF) shl 8)
        val flags14 = rec[off + 15].toInt() and 0xFF
        val flags15 = rec[off + 16].toInt() and 0xFF
        val narrow = ((flags14 shr 3) and 1) != 0
        val power = ((flags14 shr 4) and 3).coerceIn(0, 2)
        val am = (flags15 and 1) != 0
        val sb = StringBuilder(8)
        for (i in 0 until 8) {
            val c = rec[off + 17 + i].toInt() and 0xFF
            sb.append(if (c in 0x20..0x7E) c.toChar() else ' ')
        }
        val cleanName = sb.toString().trim().ifEmpty { "CH $number" }
        return RadioChannel(
            number = number,
            name = cleanName,
            rxFreq10 = rxFreq10,
            txFreq10 = txFreq10,
            rxToneRaw = rxToneRaw,
            txToneRaw = txToneRaw,
            rxToneLabel = formatBcdTone(rxToneRaw),
            txToneLabel = formatBcdTone(txToneRaw),
            am = am,
            narrow = narrow,
            power = power
        )
    }

    fun formatTone(toneRaw: Int): String {
        val t = toneRaw and 0xFFFF
        if (t == 0xFFFF) return "NONE"
        if ((t and 0x8000) != 0) {
            val inv = if ((t and 0x4000) != 0) 'I' else 'N'
            val d1 = (t shr 8) and 7
            val d2 = (t shr 4) and 7
            val d3 = t and 7
            return "D$d1$d2$d3$inv"
        }
        return String.format(Locale.US, "%.1f Hz", t / 10.0)
    }

    fun parseFrame(cmd: Int, payload: ByteArray): H9Event {
        if (cmd == CMD_DATA) {
            return H9Event.AprsFrameEvent(payload, decodeAprs(payload))
        }
        if (cmd == CMD_SET_HARDWARE && payload.size >= 3 &&
            payload[0] == 'H'.code.toByte() && payload[1] == 'L'.code.toByte()
        ) {
            val op = payload[2].toInt() and 0xFF
            val bb = ByteBuffer.wrap(payload, 3, payload.size - 3).order(ByteOrder.LITTLE_ENDIAN)
            when (op) {
                RSP_STATUS -> if (bb.remaining() >= 14) {
                    val ver = bb.get().toInt() and 0xFF
                    val mode = bb.get().toInt() and 0xFF
                    val freq10 = bb.int.toLong() and 0xFFFFFFFFL
                    val am = bb.get().toInt() != 0
                    val spk = bb.get().toInt() != 0
                    val rssi = bb.get().toInt() and 0xFF
                    val noise = bb.get().toInt() and 0xFF
                    val tone = bb.short.toInt() and 0xFFFF
                    val txOn = bb.get().toInt() != 0
                    val xport = bb.get().toInt() and 0xFF
                    val battCv = if (bb.remaining() >= 2) (bb.short.toInt() and 0xFFFF) else 0
                    return H9Event.StatusEvent(
                        ver, mode, freq10, am, spk, rssi, noise, tone, formatTone(tone), txOn, xport, battCv
                    )
                }
                RSP_SPEC_CHUNK -> if (bb.remaining() >= 12) {
                    val offset = bb.short.toInt() and 0xFFFF
                    val total = bb.short.toInt() and 0xFFFF
                    val start10 = bb.int.toLong() and 0xFFFFFFFFL
                    val step10 = bb.int.toLong() and 0xFFFFFFFFL
                    val count = bb.remaining()
                    val bins = IntArray(count) { bb.get().toInt() and 0xFF }
                    return H9Event.SpecChunkEvent(offset, total, start10, step10, bins)
                }
                RSP_GPS_NMEA -> {
                    val line = String(payload, 3, payload.size - 3, Charsets.US_ASCII).trim()
                    return H9Event.GpsNmeaEvent(line, parseNmea(line))
                }
                RSP_CATCH_HIT -> if (bb.remaining() >= 7) {
                    val freq10 = bb.int.toLong() and 0xFFFFFFFFL
                    val tone = bb.short.toInt() and 0xFFFF
                    val rssi = bb.get().toInt() and 0xFF
                    return H9Event.CatchHitEvent(freq10, tone, formatTone(tone), rssi)
                }
                RSP_TX_ACK -> if (bb.remaining() >= 2) {
                    val ok = bb.get().toInt() != 0
                    val code = bb.get().toInt() and 0xFF
                    return H9Event.TxAckEvent(ok, code)
                }
                RSP_AUDIO_RX -> if (bb.remaining() > 4) {
                    val raw = ByteArray(bb.remaining())
                    bb.get(raw)
                    val seq = raw[0].toInt() and 0xFF
                    val idx = raw[1].toInt() and 0xFF
                    val pred = (((raw[3].toInt() and 0xFF) shl 8) or (raw[2].toInt() and 0xFF)).toShort().toInt()
                    return H9Event.AudioRxEvent(seq, idx, pred, raw)
                }
                RSP_AUDIO_STAT -> if (bb.remaining() >= 6) {
                    val flags = bb.get().toInt() and 0xFF
                    val adcErr = bb.get().toInt() and 0xFF
                    val adcMask = bb.get().toInt() and 0xFF
                    val peakPct = bb.get().toInt() and 0xFF
                    val bkMic = bb.short.toInt() and 0xFFFF
                    val txRingPct = if (bb.remaining() >= 1) (bb.get().toInt() and 0xFF) else 0
                    return H9Event.AudioStatEvent(flags, adcErr, adcMask, peakPct, bkMic, txRingPct)
                }
                RSP_CH_DATA -> if (bb.remaining() >= 25) {
                    val rec = ByteArray(25)
                    bb.get(rec)
                    val ch = decodeRadioChannel(rec)
                    if (ch != null) return H9Event.ChannelDataEvent(ch)
                }
            }
        }
        return H9Event.UnknownEvent(cmd, payload)
    }

    private fun encodeAx25Address(callsign: String, isLast: Boolean, commandBit: Boolean): ByteArray? {
        val clean = callsign.trim().uppercase(Locale.US)
        if (clean.isEmpty()) return null
        val parts = clean.split('-', limit = 2)
        val base = parts[0]
        if (base.isEmpty() || base.length > 6 || !base.all { it in 'A'..'Z' || it in '0'..'9' }) return null
        val ssid = if (parts.size == 2) {
            val v = parts[1].toIntOrNull() ?: return null
            if (v !in 0..15) return null
            v
        } else 0

        val out = ByteArray(7)
        for (i in 0 until 6) {
            val ch = if (i < base.length) base[i].code else ' '.code
            out[i] = (ch shl 1).toByte()
        }
        val flag = (if (commandBit) 0x80 else 0) or (if (isLast) 0x01 else 0)
        out[6] = (0x60 or (ssid shl 1) or flag).toByte()
        return out
    }

    private fun decodeAx25Address(buf: ByteArray, off: Int): String {
        val sb = StringBuilder(9)
        for (i in 0 until 6) {
            val c = ((buf[off + i].toInt() and 0xFF) ushr 1).toChar()
            if (c != ' ' && c != '\u0000') sb.append(c)
        }
        val ssid = (buf[off + 6].toInt() ushr 1) and 0x0F
        if (ssid > 0) sb.append('-').append(ssid)
        return sb.toString()
    }

    fun encodeAx25(src: String, dest: String = "APH901", digiPath: String? = "WIDE1-1", info: String): ByteArray? {
        if (info.isEmpty() || info.length > 256) return null
        val digis = digiPath
            ?.split(',')
            ?.map { it.trim() }
            ?.filter { it.isNotEmpty() && !it.equals("DIRECT", ignoreCase = true) }
            ?: emptyList()
        if (digis.size > 8) return null

        val out = ByteArrayOutputStream(32 + info.length)
        val destBytes = encodeAx25Address(dest, isLast = false, commandBit = true) ?: return null
        val srcBytes = encodeAx25Address(src, isLast = digis.isEmpty(), commandBit = false) ?: return null
        out.write(destBytes)
        out.write(srcBytes)
        for (i in digis.indices) {
            val dBytes = encodeAx25Address(digis[i], isLast = (i == digis.lastIndex), commandBit = false)
                ?: return null
            out.write(dBytes)
        }
        out.write(0x03) // UI frame
        out.write(0xF0) // No layer 3
        out.write(info.toByteArray(Charsets.US_ASCII))
        return out.toByteArray()
    }

    fun formatAprsPosition(
        lat: Double,
        lon: Double,
        symbolTable: Char = '/',
        symbolCode: Char = '>',
        comment: String = ""
    ): String {
        val ns = if (lat >= 0) 'N' else 'S'
        val ew = if (lon >= 0) 'E' else 'W'
        val aLat = abs(lat)
        val aLon = abs(lon)
        val latDeg = aLat.toInt()
        val latMin = (aLat - latDeg) * 60.0
        val lonDeg = aLon.toInt()
        val lonMin = (aLon - lonDeg) * 60.0
        val latStr = String.format(Locale.US, "%02d%05.2f%c", latDeg, latMin, ns)
        val lonStr = String.format(Locale.US, "%03d%05.2f%c", lonDeg, lonMin, ew)
        return "!$latStr$symbolTable$lonStr$symbolCode$comment"
    }

    fun formatAprsMessage(toCallsign: String, text: String, msgId: String? = null): String {
        val padded = toCallsign.trim().uppercase(Locale.US).take(9).padEnd(9, ' ')
        val suffix = if (!msgId.isNullOrBlank()) "{${msgId.take(5)}" else ""
        return ":$padded:$text$suffix"
    }

    fun formatAprsStatus(text: String): String {
        val clean = text.trim().replace("\r", " ").replace("\n", " ").take(62)
        return ">$clean"
    }

    fun decodeAprs(raw: ByteArray): AprsPacket? {
        if (raw.size < 16) return null
        var off = 0
        val addrs = mutableListOf<String>()
        var last = false
        while (!last && off + 7 <= raw.size && addrs.size < 10) {
            addrs += decodeAx25Address(raw, off)
            last = (raw[off + 6].toInt() and 0x01) != 0
            off += 7
        }
        if (!last || addrs.size < 2 || off + 2 > raw.size) return null
        // Expect UI control 0x03 PID 0xF0 (allow minor variations if UI)
        off += 2
        if (off >= raw.size) return null

        val dest = addrs[0]
        val src = addrs[1]
        val path = if (addrs.size > 2) addrs.drop(2).joinToString(",") else ""
        val info = String(raw, off, raw.size - off, Charsets.ISO_8859_1)
        return decodeTnc2Parts(src, dest, path, info)
    }

    fun decodeTnc2(line: String): AprsPacket? {
        val trimmed = line.trimEnd('\r', '\n')
        if (trimmed.isBlank() || trimmed.startsWith('#')) return null
        val colon = trimmed.indexOf(':')
        if (colon <= 2 || colon >= trimmed.lastIndex) return null
        val header = trimmed.substring(0, colon)
        val info = trimmed.substring(colon + 1)
        val gt = header.indexOf('>')
        if (gt <= 0 || gt >= header.lastIndex) return null
        val src = header.substring(0, gt).trim()
        val destAndPath = header.substring(gt + 1)
        val comma = destAndPath.indexOf(',')
        val dest = (if (comma >= 0) destAndPath.substring(0, comma) else destAndPath).trim()
        val path = if (comma >= 0 && comma < destAndPath.lastIndex) destAndPath.substring(comma + 1).trim() else ""
        if (src.isEmpty() || dest.isEmpty() || info.isEmpty()) return null
        return decodeTnc2Parts(src, dest, path, info)
    }

    private fun decodeTnc2Parts(src: String, dest: String, path: String, info: String): AprsPacket {
        val rawTnc2 = "$src>$dest${if (path.isNotEmpty()) ",$path" else ""}:$info"

        val type = info[0]
        var kind = "STS"
        var lat: Double? = null
        var lon: Double? = null
        var symTable = '/'
        var symCode = '>'
        var text = info
        var addressee: String? = null
        var msgId: String? = null
        var ackFor: String? = null
        var rejFor: String? = null
        var wxTempC: Int? = null
        var wxWindKmh: Int? = null
        var wxHum: Int? = null
        var wxPress: Double? = null

        when {
            type == ':' && info.length >= 11 && info[10] == ':' -> {
                kind = "MSG"
                addressee = info.substring(1, 10).trim()
                val body = info.substring(11)
                when {
                    body.startsWith("ack", ignoreCase = true) -> {
                        ackFor = body.substring(3).trim()
                        text = "ACK $ackFor"
                    }
                    body.startsWith("rej", ignoreCase = true) -> {
                        rejFor = body.substring(3).trim()
                        text = "REJ $rejFor"
                    }
                    else -> {
                        val brace = body.lastIndexOf('{')
                        if (brace >= 0 && brace < body.lastIndex) {
                            msgId = body.substring(brace + 1).trim()
                            text = body.substring(0, brace)
                        } else {
                            text = body
                        }
                    }
                }
            }
            type == '!' || type == '=' -> {
                kind = "POS"
                val parsed = parsePosPayload(info.substring(1))
                if (parsed != null) {
                    lat = parsed.lat
                    lon = parsed.lon
                    symTable = parsed.symTable
                    symCode = parsed.symCode
                    text = parsed.rest
                }
            }
            (type == '/' || type == '@') && info.length > 8 -> {
                kind = "POS"
                val parsed = parsePosPayload(info.substring(8))
                if (parsed != null) {
                    lat = parsed.lat
                    lon = parsed.lon
                    symTable = parsed.symTable
                    symCode = parsed.symCode
                    text = parsed.rest
                }
            }
            (type == '`' || type == '\'') && info.length >= 9 -> {
                kind = "POS"
                val m = parseMicE(dest, info)
                if (m != null) {
                    lat = m.lat
                    lon = m.lon
                    symTable = m.symTable
                    symCode = m.symCode
                    text = info.substring(9).trim()
                }
            }
            type == '>' -> {
                kind = "STS"
                text = info.substring(1).trim()
            }
            type == '_' -> {
                kind = "WX"
            }
        }

        if (symCode == '_' || kind == "WX" || (text.contains("t") && text.contains("b") && text.contains("g"))) {
            val wxSource = if (kind == "WX") info else text
            val w = parseWxFields(wxSource)
            if (w != null) {
                kind = "WX"
                wxTempC = w.tempC
                wxWindKmh = w.windKmh
                wxHum = w.humidity
                wxPress = w.pressureHpa
            }
        }

        return AprsPacket(
            src = src,
            dest = dest,
            path = path,
            kind = kind,
            lat = lat,
            lon = lon,
            symbolTable = symTable,
            symbolCode = symCode,
            text = text.trim(),
            addressee = addressee,
            msgId = msgId,
            ackForId = ackFor,
            rejForId = rejFor,
            wxTempC = wxTempC,
            wxWindKmh = wxWindKmh,
            wxHumidity = wxHum,
            wxPressureHpa = wxPress,
            rawTnc2 = rawTnc2
        )
    }

    private data class PosParsed(
        val lat: Double,
        val lon: Double,
        val symTable: Char,
        val symCode: Char,
        val rest: String
    )

    private fun parsePosPayload(s: String): PosParsed? {
        if (s.length >= 19 && (s[0].isDigit() || s[0] == ' ') && (s[7] == 'N' || s[7] == 'S') &&
            (s[17] == 'E' || s[17] == 'W')
        ) {
            val lat = parseUncompressedCoord(s.substring(0, 8), degDigits = 2) ?: return null
            val symTable = s[8]
            val lon = parseUncompressedCoord(s.substring(9, 18), degDigits = 3) ?: return null
            val symCode = s[18]
            return PosParsed(lat, lon, symTable, symCode, s.substring(19))
        }
        if (s.length >= 13) {
            val symTable = s[0]
            val yChars = s.substring(1, 5)
            val xChars = s.substring(5, 9)
            val symCode = s[9]
            if (yChars.all { it.code in 33..124 } && xChars.all { it.code in 33..124 }) {
                var y = 0L
                var x = 0L
                for (i in 0 until 4) {
                    y = y * 91L + (yChars[i].code - 33)
                    x = x * 91L + (xChars[i].code - 33)
                }
                val lat = 90.0 - y / 380926.0
                val lon = -180.0 + x / 190463.0
                return PosParsed(lat, lon, symTable, symCode, s.substring(13))
            }
        }
        return null
    }

    private fun parseUncompressedCoord(s: String, degDigits: Int): Double? {
        val deg = s.substring(0, degDigits).replace(' ', '0').toDoubleOrNull() ?: return null
        val min = s.substring(degDigits, s.length - 1).replace(' ', '0').toDoubleOrNull() ?: return null
        val hemi = s.last()
        var v = deg + min / 60.0
        if (hemi == 'S' || hemi == 'W') v = -v
        return v
    }

    private fun parseMicE(dest: String, info: String): PosParsed? {
        if (dest.length < 6 || info.length < 9) return null
        val digits = IntArray(6)
        for (i in 0 until 6) {
            val c = dest[i]
            digits[i] = when (c) {
                in '0'..'9' -> c - '0'
                in 'A'..'J' -> c - 'A'
                in 'P'..'Y' -> c - 'P'
                'K', 'L', 'Z' -> 0
                else -> return null
            }
        }
        val latDeg = digits[0] * 10 + digits[1]
        val latMin = digits[2] * 10 + digits[3] + (digits[4] * 10 + digits[5]) / 100.0
        var lat = latDeg + latMin / 60.0
        if (dest[3] < 'P') lat = -lat

        var lonDeg = info[1].code - 28 + if (dest[4] >= 'P') 100 else 0
        if (lonDeg in 180..189) lonDeg -= 80
        else if (lonDeg in 190..199) lonDeg -= 190
        var lonMin = info[2].code - 28
        if (lonMin >= 60) lonMin -= 60
        val lonHun = info[3].code - 28
        if (lonDeg !in 0..179 || lonMin !in 0..59 || lonHun !in 0..99) return null
        var lon = lonDeg + (lonMin + lonHun / 100.0) / 60.0
        if (dest[5] >= 'P') lon = -lon

        return PosParsed(lat, lon, info[8], info[7], info.substring(9))
    }

    private data class WxParsed(val tempC: Int?, val windKmh: Int?, val humidity: Int?, val pressureHpa: Double?)

    private fun parseWxFields(s: String): WxParsed? {
        var found = false
        var tempC: Int? = null
        var windKmh: Int? = null
        var hum: Int? = null
        var press: Double? = null

        Regex("""t(-?\d{2,3}|\.{3})""").find(s)?.groupValues?.get(1)?.toIntOrNull()?.let { f ->
            tempC = ((f - 32) * 5.0 / 9.0).toInt()
            found = true
        }
        Regex("""s(\d{3})""").find(s)?.groupValues?.get(1)?.toIntOrNull()?.let { mph ->
            windKmh = (mph * 1.60934).toInt()
            found = true
        }
        Regex("""h(\d{2})""").find(s)?.groupValues?.get(1)?.toIntOrNull()?.let { h ->
            hum = if (h == 0) 100 else h
            found = true
        }
        Regex("""b(\d{5})""").find(s)?.groupValues?.get(1)?.toIntOrNull()?.let { tenths ->
            press = tenths / 10.0
            found = true
        }
        return if (found) WxParsed(tempC, windKmh, hum, press) else null
    }

    fun parseNmea(line: String): GpsFix? {
        val body = line.substringBefore('*').trim()
        val parts = body.split(',')
        if (parts.isEmpty()) return null
        val tag = parts[0]
        return when {
            (tag == "\$GPRMC" || tag == "\$GNRMC") && parts.size >= 7 -> {
                val active = parts[2] == "A"
                val lat = parseNmeaCoord(parts[3], parts[4], degDigits = 2)
                val lon = parseNmeaCoord(parts[5], parts[6], degDigits = 3)
                if (active && lat != null && lon != null) GpsFix(lat, lon, true)
                else GpsFix(0.0, 0.0, false)
            }
            (tag == "\$GPGGA" || tag == "\$GNGGA") && parts.size >= 8 -> {
                val fixQ = parts[6].toIntOrNull() ?: 0
                val sats = parts[7].toIntOrNull() ?: 0
                val lat = parseNmeaCoord(parts[2], parts[3], degDigits = 2)
                val lon = parseNmeaCoord(parts[4], parts[5], degDigits = 3)
                if (fixQ > 0 && lat != null && lon != null) GpsFix(lat, lon, true, sats)
                else GpsFix(0.0, 0.0, false, sats)
            }
            else -> null
        }
    }

    private fun parseNmeaCoord(raw: String, hemi: String, degDigits: Int): Double? {
        if (raw.length < degDigits + 4 || hemi.isEmpty()) return null
        val deg = raw.substring(0, degDigits).toDoubleOrNull() ?: return null
        val min = raw.substring(degDigits).toDoubleOrNull() ?: return null
        var v = deg + min / 60.0
        if (hemi == "S" || hemi == "W") v = -v
        return v
    }
}
