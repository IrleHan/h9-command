package com.h9command

import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Digital TX audio streaming engine for SSTV (Robot36 / Martin M1 / PD120) and CW Morse.
 *
 * Synthesizes 8 kHz 16-bit mono PCM waveforms and streams them as 20 ms (160-sample)
 * IMA-ADPCM frames wrapped in KISS `CMD_AUDIO_TX` packets with monotonic `nanoTime()`
 * pacing and radio ring-buffer backpressure (`txRingPct >= 75`).
 */
class DigitalTxEngine(
    private val sendKissFrame: (ByteArray) -> Unit,
    private val sendAudioFrame: (ByteArray) -> Boolean,
    private val pauseVoiceRx: () -> Unit = {},
    private val resumeVoiceRx: () -> Unit = {},
    private val onStatusEvent: (
        state: String,
        kind: String,
        progress: Int,
        elapsedSec: Double,
        totalSec: Double,
        message: String
    ) -> Unit = { _, _, _, _, _, _ -> }
) {
    enum class State {
        IDLE,
        TX,
        PAUSED,
        STOPPED
    }

    @Volatile
    var state: State = State.IDLE
        private set

    @Volatile
    private var txRingPct: Int = 0

    @Volatile
    private var stopRequested = false

    @Volatile
    private var paused = false

    private val stateLock = Any()
    private val pauseLock = Object()
    private var workerThread: Thread? = null

    @Volatile
    private var activeFreq10: Long = 0L

    @Volatile
    private var activeTxToneRaw: Int = 0xFFFF

    @Volatile
    private var activeNarrow: Boolean = false

    @Volatile
    private var activePower: Int = 0

    @Volatile
    private var activeKind: String = ""

    @Volatile
    private var activeTotalSec: Double = 0.0

    @Volatile
    private var activeElapsedSec: Double = 0.0

    @Volatile
    private var activeProgress: Int = 0

    @Volatile
    private var audioSquelchDb: Int = 0

    @Volatile
    private var audioRxGain: Int = 4

    @Volatile
    private var audioTxVol: Int = 24

    @Volatile
    private var audioBleChunk: Int = 180

    fun configureAudio(
        squelchDb: Int = 0,
        rxGain: Int = 4,
        txVol: Int = 24,
        bleChunk: Int = 180
    ) {
        audioSquelchDb = squelchDb.coerceIn(0, 255)
        audioRxGain = rxGain.coerceIn(0, 14)
        audioTxVol = txVol.coerceIn(0, 30)
        audioBleChunk = bleChunk.coerceIn(20, 180)
    }

    fun updateTxRingPct(pct: Int) {
        txRingPct = pct.coerceIn(0, 100)
    }

    fun startSstv(
        freq10: Long,
        txToneRaw: Int,
        narrow: Boolean,
        power: Int,
        mode: String,
        width: Int,
        height: Int,
        rgb: ByteArray,
        region: Int
    ): Boolean {
        if (!KissCodec.isTxBandAllowed(freq10, region == 2)) return false
        val pcm = runCatching { synthesizeSstv8k(mode, width, height, rgb) }.getOrNull() ?: return false
        if (pcm.isEmpty()) return false
        val cleanMode = mode.trim().lowercase(Locale.US)
        return startPcmTransmission(
            freq10 = freq10,
            txToneRaw = txToneRaw,
            narrow = narrow,
            power = power,
            kind = "sstv:$cleanMode",
            pcm = pcm,
            startMessage = "SSTV $cleanMode TX"
        )
    }

    fun startMorse(
        freq10: Long,
        txToneRaw: Int,
        narrow: Boolean,
        power: Int,
        text: String,
        wpm: Int,
        toneHz: Int,
        region: Int
    ): Boolean {
        if (!KissCodec.isTxBandAllowed(freq10, region == 2)) return false
        val pcm = synthesizeMorse8k(text, wpm, toneHz)
        if (pcm.isEmpty()) return false
        val clampedWpm = wpm.coerceIn(5, 45)
        return startPcmTransmission(
            freq10 = freq10,
            txToneRaw = txToneRaw,
            narrow = narrow,
            power = power,
            kind = "morse",
            pcm = pcm,
            startMessage = "CW $clampedWpm WPM TX"
        )
    }

    private fun startPcmTransmission(
        freq10: Long,
        txToneRaw: Int,
        narrow: Boolean,
        power: Int,
        kind: String,
        pcm: ShortArray,
        startMessage: String
    ): Boolean {
        synchronized(stateLock) {
            if (state == State.TX || state == State.PAUSED) return false
            if (workerThread?.isAlive == true) return false

            stopRequested = false
            paused = false
            activeFreq10 = freq10
            activeTxToneRaw = txToneRaw and 0xFFFF
            activeNarrow = narrow
            activePower = power.coerceIn(0, 2)
            activeKind = kind
            activeTotalSec = pcm.size.toDouble() / SAMPLE_RATE
            activeElapsedSec = 0.0
            activeProgress = 0
            state = State.TX

            val sessionCleaned = AtomicBoolean(false)
            val t = Thread({
                runStreamingWorker(pcm, kind, freq10, activeTxToneRaw, activeNarrow, activePower, startMessage, sessionCleaned)
            }, "H9-DigitalTx")
            workerThread = t
            t.start()
            return true
        }
    }

    private fun runStreamingWorker(
        pcm: ShortArray,
        kind: String,
        freq10: Long,
        txToneRaw: Int,
        narrow: Boolean,
        power: Int,
        startMessage: String,
        sessionCleaned: AtomicBoolean
    ) {
        val totalSec = pcm.size.toDouble() / SAMPLE_RATE
        var completedNaturally = false
        try {
            pauseVoiceRx()
            onStatusEvent("tx", kind, 0, 0.0, totalSec, startMessage)

            sendRadioPrepareAndPtt(freq10, txToneRaw, narrow, power)
            if (stopRequested) return

            val totalFrames = (pcm.size + FRAME_SAMPLES - 1) / FRAME_SAMPLES
            val frameBuf = ShortArray(FRAME_SAMPLES)
            var frameIndex = 0
            var seq = 0
            var stepIdx = 0
            var nextFrameNs = System.nanoTime() + FRAME_PERIOD_NS
            var lastEmitNs = 0L

            while (frameIndex < totalFrames && !stopRequested) {
                if (paused) {
                    synchronized(pauseLock) {
                        while (paused && !stopRequested) {
                            pauseLock.wait(100L)
                        }
                    }
                    if (stopRequested) break
                    nextFrameNs = System.nanoTime() + FRAME_PERIOD_NS
                }

                // Backpressure wait while radio TX ring buffer is >= 75% full (up to 80 ms per frame)
                var waitedMs = 0
                while (txRingPct >= RING_BACKPRESSURE_PCT && waitedMs < MAX_BACKPRESSURE_WAIT_MS && !stopRequested && !paused) {
                    Thread.sleep(BACKPRESSURE_POLL_MS)
                    waitedMs += BACKPRESSURE_POLL_MS.toInt()
                }
                if (stopRequested) break
                if (paused) continue

                val sampleStart = frameIndex * FRAME_SAMPLES
                val copyLen = minOf(FRAME_SAMPLES, pcm.size - sampleStart)
                System.arraycopy(pcm, sampleStart, frameBuf, 0, copyLen)
                if (copyLen < FRAME_SAMPLES) {
                    frameBuf.fill(0, copyLen, FRAME_SAMPLES)
                }

                val (encoded, nextIdx) = ImaAdpcm.encodeFrame(frameBuf, seq, stepIdx)
                seq = (seq + 1) and 0xFF
                stepIdx = nextIdx

                val kissAudio = KissCodec.cmdAudioTx(encoded)
                if (!sendAudioFrame(kissAudio) && !stopRequested && !paused) {
                    Thread.sleep(BACKPRESSURE_POLL_MS)
                }

                frameIndex++
                val sentSamples = minOf(frameIndex * FRAME_SAMPLES, pcm.size)
                val elapsedSec = sentSamples.toDouble() / SAMPLE_RATE
                val progress = ((sentSamples.toLong() * 100L) / pcm.size).toInt().coerceIn(0, 100)
                activeElapsedSec = elapsedSec
                activeProgress = progress

                val nowNs = System.nanoTime()
                if (nowNs - lastEmitNs >= STATUS_INTERVAL_NS || frameIndex == totalFrames) {
                    lastEmitNs = nowNs
                    onStatusEvent("tx", kind, progress, elapsedSec, totalSec, startMessage)
                }

                val remainingNs = nextFrameNs - nowNs
                if (remainingNs > 0L) {
                    val sleepMs = remainingNs / 1_000_000L
                    val sleepNanos = (remainingNs % 1_000_000L).toInt()
                    if (sleepMs > 0L || sleepNanos > 0) {
                        Thread.sleep(sleepMs, sleepNanos)
                    }
                    nextFrameNs += FRAME_PERIOD_NS
                } else if (-remainingNs > FRAME_PERIOD_NS * 3L) {
                    // Re-anchor pacing after extended backpressure or OS preemption to avoid burst catch-up
                    nextFrameNs = nowNs + FRAME_PERIOD_NS
                } else {
                    nextFrameNs += FRAME_PERIOD_NS
                }
            }

            completedNaturally = !stopRequested && frameIndex >= totalFrames
        } catch (_: InterruptedException) {
            // Stop requested via thread interruption
        } finally {
            cleanupSession(
                sessionCleaned = sessionCleaned,
                finalState = if (stopRequested) State.STOPPED else State.IDLE,
                finalMessage = if (completedNaturally) "TX complete" else "TX stopped",
                finalProgress = if (completedNaturally) 100 else activeProgress,
                finalElapsed = if (completedNaturally) totalSec else activeElapsedSec,
                totalSec = totalSec,
                kind = kind
            )
            synchronized(stateLock) {
                if (workerThread === Thread.currentThread()) {
                    workerThread = null
                }
            }
        }
    }

    private fun sendRadioPrepareAndPtt(
        freq10: Long,
        txToneRaw: Int,
        narrow: Boolean,
        power: Int
    ) {
        sendKissFrame(KissCodec.cmdTune(freq10, am = false, spk = false))
        sendKissFrame(KissCodec.cmdRfCfg(freq10, 0xFFFF, txToneRaw, narrow, power))
        sendKissFrame(
            KissCodec.cmdAudioCfg(
                enable = true,
                squelchDb = audioSquelchDb,
                adcMask = 0,
                rxGain = audioRxGain,
                txVol = audioTxVol,
                bleChunk = audioBleChunk
            )
        )
        Thread.sleep(AUDIO_CFG_SETTLE_MS)
        if (stopRequested) return
        sendKissFrame(KissCodec.cmdVoicePtt(true, freq10))
        Thread.sleep(PTT_SETTLE_MS)
    }

    private fun cleanupSession(
        sessionCleaned: AtomicBoolean,
        finalState: State,
        finalMessage: String,
        finalProgress: Int,
        finalElapsed: Double,
        totalSec: Double,
        kind: String
    ) {
        if (!sessionCleaned.compareAndSet(false, true)) return
        paused = false
        runCatching { sendKissFrame(KissCodec.cmdVoicePtt(false, activeFreq10)) }
        runCatching { Thread.sleep(AUDIO_CFG_SETTLE_MS) }
        runCatching {
            sendKissFrame(
                KissCodec.cmdAudioCfg(
                    enable = false,
                    squelchDb = audioSquelchDb,
                    adcMask = 0,
                    rxGain = audioRxGain,
                    txVol = audioTxVol,
                    bleChunk = audioBleChunk
                )
            )
        }
        runCatching { resumeVoiceRx() }
        state = finalState
        onStatusEvent("idle", kind, finalProgress, finalElapsed, totalSec, finalMessage)
    }

    fun pause(): Boolean {
        synchronized(stateLock) {
            if (state != State.TX || stopRequested) return false
            paused = true
            state = State.PAUSED
        }
        runCatching { sendKissFrame(KissCodec.cmdVoicePtt(false, activeFreq10)) }
        onStatusEvent("paused", activeKind, activeProgress, activeElapsedSec, activeTotalSec, "TX paused")
        return true
    }

    fun resume(): Boolean {
        synchronized(stateLock) {
            if (state != State.PAUSED || stopRequested) return false
            if (workerThread?.isAlive != true) return false
            runCatching {
                sendKissFrame(KissCodec.cmdTune(activeFreq10, am = false, spk = false))
                sendKissFrame(KissCodec.cmdRfCfg(activeFreq10, 0xFFFF, activeTxToneRaw, activeNarrow, activePower))
                sendKissFrame(KissCodec.cmdVoicePtt(true, activeFreq10))
            }
            paused = false
            state = State.TX
        }
        synchronized(pauseLock) {
            pauseLock.notifyAll()
        }
        onStatusEvent("tx", activeKind, activeProgress, activeElapsedSec, activeTotalSec, "TX resumed")
        return true
    }

    fun stop() {
        val threadToJoin: Thread?
        synchronized(stateLock) {
            val wasActive = state == State.TX || state == State.PAUSED || workerThread?.isAlive == true
            stopRequested = true
            paused = false
            state = State.STOPPED
            threadToJoin = workerThread
            if (!wasActive && threadToJoin == null) {
                onStatusEvent("idle", activeKind, activeProgress, activeElapsedSec, activeTotalSec, "TX stopped")
                return
            }
        }
        synchronized(pauseLock) {
            pauseLock.notifyAll()
        }
        if (threadToJoin != null && Thread.currentThread() !== threadToJoin) {
            runCatching { threadToJoin.join(STOP_JOIN_TIMEOUT_MS) }
            if (threadToJoin.isAlive) {
                runCatching { threadToJoin.interrupt() }
                runCatching { threadToJoin.join(300L) }
            }
        }
    }

    companion object {
        const val SAMPLE_RATE = ImaAdpcm.SAMPLE_RATE
        const val FRAME_SAMPLES = ImaAdpcm.FRAME_SAMPLES
        const val FRAME_PERIOD_NS = 20_000_000L
        const val MAX_PEAK_AMPLITUDE = 14000.0
        private const val SYNTH_PEAK = 13500.0
        private const val RING_BACKPRESSURE_PCT = 75
        private const val BACKPRESSURE_POLL_MS = 10L
        private const val MAX_BACKPRESSURE_WAIT_MS = 80
        private const val AUDIO_CFG_SETTLE_MS = 60L
        private const val PTT_SETTLE_MS = 80L
        private const val STOP_JOIN_TIMEOUT_MS = 1500L
        private const val STATUS_INTERVAL_NS = 200_000_000L

        private const val SSTV_SYNC_HZ = 1200.0
        private const val SSTV_BLACK_HZ = 1500.0
        private const val SSTV_MID_HZ = 1900.0
        private const val SSTV_WHITE_HZ = 2300.0
        private const val SSTV_VIS_ONE_HZ = 1100.0
        private const val SSTV_VIS_ZERO_HZ = 1300.0

        private val MORSE_TABLE: Map<Char, String> = mapOf(
            'A' to ".-",
            'B' to "-...",
            'C' to "-.-.",
            'D' to "-..",
            'E' to ".",
            'F' to "..-.",
            'G' to "--.",
            'H' to "....",
            'I' to "..",
            'J' to ".---",
            'K' to "-.-",
            'L' to ".-..",
            'M' to "--",
            'N' to "-.",
            'O' to "---",
            'P' to ".--.",
            'Q' to "--.-",
            'R' to ".-.",
            'S' to "...",
            'T' to "-",
            'U' to "..-",
            'V' to "...-",
            'W' to ".--",
            'X' to "-..-",
            'Y' to "-.--",
            'Z' to "--..",
            '0' to "-----",
            '1' to ".----",
            '2' to "..---",
            '3' to "...--",
            '4' to "....-",
            '5' to ".....",
            '6' to "-....",
            '7' to "--...",
            '8' to "---..",
            '9' to "----.",
            '.' to ".-.-.-",
            ',' to "--..--",
            '?' to "..--..",
            '/' to "-..-.",
            '-' to "-....-",
            '@' to ".--.-.",
            '+' to ".-.-.",
            ':' to "---...",
            '=' to "-...-"
        )

        /**
         * Synthesizes an 8 kHz 16-bit mono SSTV audio waveform (`robot36`, `martin1`, or `pd120`).
         * Input `rgb` must contain at least `width * height * 3` tightly packed R,G,B bytes.
         */
        fun synthesizeSstv8k(
            mode: String,
            width: Int,
            height: Int,
            rgb: ByteArray
        ): ShortArray {
            require(width > 0 && height > 0) { "Invalid SSTV dimensions: ${width}x$height" }
            val requiredBytes = width.toLong() * height.toLong() * 3L
            require(rgb.size.toLong() >= requiredBytes) {
                "RGB buffer too small: got ${rgb.size}, need $requiredBytes"
            }

            val normMode = mode.trim().lowercase(Locale.US)
            val visCode: Int
            val targetW: Int
            val targetH: Int
            val estimatedSec: Double

            when (normMode) {
                "robot36" -> {
                    visCode = 8
                    targetW = 320
                    targetH = 240
                    estimatedSec = 0.91 + 240 * 0.150
                }
                "martin1" -> {
                    visCode = 44
                    targetW = 320
                    targetH = 256
                    estimatedSec = 0.91 + 256 * 0.446446
                }
                "pd120" -> {
                    visCode = 95
                    targetW = 640
                    targetH = 496
                    estimatedSec = 0.91 + 248 * 0.50848
                }
                else -> throw IllegalArgumentException("Unsupported SSTV mode: $mode")
            }

            val writer = SstvSynthWriter((estimatedSec * SAMPLE_RATE).roundToInt() + 1024)
            writer.emitCalibrationAndVis(visCode)

            when (normMode) {
                "martin1" -> {
                    for (y in 0 until targetH) {
                        val srcY = (y.toLong() * height / targetH).toInt().coerceIn(0, height - 1)
                        writer.emitToneMs(4.862, SSTV_SYNC_HZ)
                        writer.emitToneMs(0.572, SSTV_BLACK_HZ)
                        writer.emitScanMs(146.432, targetW) { px ->
                            val srcX = (px.toLong() * width / targetW).toInt().coerceIn(0, width - 1)
                            val g = rgbChannel(rgb, width, srcX, srcY, 1)
                            valueToFreq(g.toDouble())
                        }
                        writer.emitToneMs(0.572, SSTV_BLACK_HZ)
                        writer.emitScanMs(146.432, targetW) { px ->
                            val srcX = (px.toLong() * width / targetW).toInt().coerceIn(0, width - 1)
                            val b = rgbChannel(rgb, width, srcX, srcY, 2)
                            valueToFreq(b.toDouble())
                        }
                        writer.emitToneMs(0.572, SSTV_BLACK_HZ)
                        writer.emitScanMs(146.432, targetW) { px ->
                            val srcX = (px.toLong() * width / targetW).toInt().coerceIn(0, width - 1)
                            val r = rgbChannel(rgb, width, srcX, srcY, 0)
                            valueToFreq(r.toDouble())
                        }
                        writer.emitToneMs(0.572, SSTV_BLACK_HZ)
                    }
                }
                "robot36" -> {
                    for (y in 0 until targetH) {
                        val srcY = (y.toLong() * height / targetH).toInt().coerceIn(0, height - 1)
                        val pairY0 = ((y and 1.inv()).toLong() * height / targetH).toInt().coerceIn(0, height - 1)
                        val pairY1 = (((y or 1).coerceAtMost(targetH - 1)).toLong() * height / targetH).toInt().coerceIn(0, height - 1)
                        val isEven = (y and 1) == 0

                        writer.emitToneMs(9.0, SSTV_SYNC_HZ)
                        writer.emitToneMs(3.0, SSTV_BLACK_HZ)
                        writer.emitScanMs(88.0, targetW) { px ->
                            val srcX = (px.toLong() * width / targetW).toInt().coerceIn(0, width - 1)
                            valueToFreq(rgbToY(rgb, width, srcX, srcY))
                        }
                        writer.emitToneMs(4.5, if (isEven) SSTV_BLACK_HZ else SSTV_WHITE_HZ)
                        writer.emitToneMs(1.5, SSTV_MID_HZ)
                        writer.emitScanMs(44.0, targetW) { px ->
                            val srcX = (px.toLong() * width / targetW).toInt().coerceIn(0, width - 1)
                            val chroma = if (isEven) {
                                0.5 * (rgbToCr(rgb, width, srcX, pairY0) + rgbToCr(rgb, width, srcX, pairY1))
                            } else {
                                0.5 * (rgbToCb(rgb, width, srcX, pairY0) + rgbToCb(rgb, width, srcX, pairY1))
                            }
                            valueToFreq(chroma)
                        }
                    }
                }
                "pd120" -> {
                    for (y in 0 until targetH step 2) {
                        val srcY0 = (y.toLong() * height / targetH).toInt().coerceIn(0, height - 1)
                        val srcY1 = ((y + 1).coerceAtMost(targetH - 1).toLong() * height / targetH).toInt().coerceIn(0, height - 1)

                        writer.emitToneMs(20.0, SSTV_SYNC_HZ)
                        writer.emitToneMs(2.08, SSTV_BLACK_HZ)
                        writer.emitScanMs(121.6, targetW) { px ->
                            val srcX = (px.toLong() * width / targetW).toInt().coerceIn(0, width - 1)
                            valueToFreq(rgbToY(rgb, width, srcX, srcY0))
                        }
                        writer.emitScanMs(121.6, targetW) { px ->
                            val srcX = (px.toLong() * width / targetW).toInt().coerceIn(0, width - 1)
                            val cr = 0.5 * (rgbToCr(rgb, width, srcX, srcY0) + rgbToCr(rgb, width, srcX, srcY1))
                            valueToFreq(cr)
                        }
                        writer.emitScanMs(121.6, targetW) { px ->
                            val srcX = (px.toLong() * width / targetW).toInt().coerceIn(0, width - 1)
                            val cb = 0.5 * (rgbToCb(rgb, width, srcX, srcY0) + rgbToCb(rgb, width, srcX, srcY1))
                            valueToFreq(cb)
                        }
                        writer.emitScanMs(121.6, targetW) { px ->
                            val srcX = (px.toLong() * width / targetW).toInt().coerceIn(0, width - 1)
                            valueToFreq(rgbToY(rgb, width, srcX, srcY1))
                        }
                    }
                }
            }

            return writer.toShortArray()
        }

        /**
         * Synthesizes an 8 kHz 16-bit mono CW Morse audio waveform using PARIS timing
         * (`dotSec = 1.2 / wpm`) and 5 ms raised-cosine key-click shaping.
         */
        fun synthesizeMorse8k(text: String, wpm: Int, toneHz: Int): ShortArray {
            val clampedWpm = wpm.coerceIn(5, 45)
            val hz = toneHz.coerceIn(300, 3000)
            val dotSec = 1.2 / clampedWpm
            val dotSamples = (dotSec * SAMPLE_RATE).roundToInt().coerceAtLeast(1)
            val dashSamples = dotSamples * 3
            val intraGapSamples = dotSamples
            val interCharGapSamples = dotSamples * 3
            val wordGapSamples = dotSamples * 7
            val rampSamples = (0.005 * SAMPLE_RATE).roundToInt()

            val words = text.trim()
                .uppercase(Locale.US)
                .split(Regex("\\s+"))
                .map { word -> word.mapNotNull { MORSE_TABLE[it] } }
                .filter { it.isNotEmpty() }

            if (words.isEmpty()) return ShortArray(0)

            var totalSamples = 0
            for (wi in words.indices) {
                val chars = words[wi]
                for (ci in chars.indices) {
                    val code = chars[ci]
                    for (ei in code.indices) {
                        totalSamples += if (code[ei] == '-') dashSamples else dotSamples
                        if (ei < code.lastIndex) totalSamples += intraGapSamples
                    }
                    if (ci < chars.lastIndex) totalSamples += interCharGapSamples
                }
                if (wi < words.lastIndex) totalSamples += wordGapSamples
            }

            if (totalSamples <= 0) return ShortArray(0)

            val out = ShortArray(totalSamples)
            var cursor = 0
            var phase = 0.0
            val phaseInc = 2.0 * PI * hz / SAMPLE_RATE

            for (wi in words.indices) {
                val chars = words[wi]
                for (ci in chars.indices) {
                    val code = chars[ci]
                    for (ei in code.indices) {
                        val len = if (code[ei] == '-') dashSamples else dotSamples
                        val ramp = minOf(rampSamples, len / 2)
                        for (i in 0 until len) {
                            val env = when {
                                ramp <= 0 -> 1.0
                                i < ramp -> 0.5 * (1.0 - cos(PI * i / ramp))
                                i >= len - ramp -> 0.5 * (1.0 - cos(PI * (len - 1 - i) / ramp))
                                else -> 1.0
                            }
                            out[cursor++] = (sin(phase) * SYNTH_PEAK * env).roundToInt().toShort()
                            phase += phaseInc
                            if (phase >= 2.0 * PI) phase -= 2.0 * PI
                        }
                        if (ei < code.lastIndex) {
                            cursor += intraGapSamples
                        }
                    }
                    if (ci < chars.lastIndex) {
                        cursor += interCharGapSamples
                    }
                }
                if (wi < words.lastIndex) {
                    cursor += wordGapSamples
                }
            }

            return out
        }

        private fun rgbChannel(rgb: ByteArray, width: Int, x: Int, y: Int, ch: Int): Int {
            val idx = (y * width + x) * 3 + ch
            return rgb[idx].toInt() and 0xFF
        }

        private fun rgbToY(rgb: ByteArray, width: Int, x: Int, y: Int): Double {
            val base = (y * width + x) * 3
            val r = rgb[base].toInt() and 0xFF
            val g = rgb[base + 1].toInt() and 0xFF
            val b = rgb[base + 2].toInt() and 0xFF
            return (0.299 * r + 0.587 * g + 0.114 * b).coerceIn(0.0, 255.0)
        }

        private fun rgbToCr(rgb: ByteArray, width: Int, x: Int, y: Int): Double {
            val base = (y * width + x) * 3
            val r = rgb[base].toInt() and 0xFF
            val g = rgb[base + 1].toInt() and 0xFF
            val b = rgb[base + 2].toInt() and 0xFF
            return (128.0 + 0.5 * r - 0.418688 * g - 0.081312 * b).coerceIn(0.0, 255.0)
        }

        private fun rgbToCb(rgb: ByteArray, width: Int, x: Int, y: Int): Double {
            val base = (y * width + x) * 3
            val r = rgb[base].toInt() and 0xFF
            val g = rgb[base + 1].toInt() and 0xFF
            val b = rgb[base + 2].toInt() and 0xFF
            return (128.0 - 0.168736 * r - 0.331264 * g + 0.5 * b).coerceIn(0.0, 255.0)
        }

        private fun valueToFreq(value0to255: Double): Double =
            SSTV_BLACK_HZ + (value0to255.coerceIn(0.0, 255.0) / 255.0) * (SSTV_WHITE_HZ - SSTV_BLACK_HZ)

        private class SstvSynthWriter(initialCapacity: Int) {
            private var buf = ShortArray(initialCapacity.coerceAtLeast(1024))
            private var sampleCursor = 0
            private var cursorSec = 0.0
            private var phase = 0.0

            fun emitCalibrationAndVis(visCode: Int) {
                emitToneMs(300.0, SSTV_MID_HZ)
                emitToneMs(10.0, SSTV_SYNC_HZ)
                emitToneMs(300.0, SSTV_MID_HZ)
                emitToneMs(30.0, SSTV_SYNC_HZ) // VIS start bit
                var ones = 0
                for (bit in 0 until 7) {
                    val isOne = ((visCode ushr bit) and 1) != 0
                    if (isOne) ones++
                    emitToneMs(30.0, if (isOne) SSTV_VIS_ONE_HZ else SSTV_VIS_ZERO_HZ)
                }
                val parityOne = (ones and 1) != 0
                emitToneMs(30.0, if (parityOne) SSTV_VIS_ONE_HZ else SSTV_VIS_ZERO_HZ)
                emitToneMs(30.0, SSTV_SYNC_HZ) // VIS stop bit
            }

            fun emitToneMs(ms: Double, freqHz: Double) {
                cursorSec += ms / 1000.0
                val targetSample = (cursorSec * SAMPLE_RATE).roundToInt()
                val count = (targetSample - sampleCursor).coerceAtLeast(0)
                ensureCapacity(sampleCursor + count)
                val inc = 2.0 * PI * freqHz / SAMPLE_RATE
                for (i in 0 until count) {
                    buf[sampleCursor++] = (sin(phase) * SYNTH_PEAK).roundToInt().toShort()
                    phase += inc
                    if (phase >= 2.0 * PI) phase -= 2.0 * PI
                }
            }

            fun emitScanMs(ms: Double, targetW: Int, freqAtPixel: (px: Int) -> Double) {
                val startSample = sampleCursor
                cursorSec += ms / 1000.0
                val endSample = (cursorSec * SAMPLE_RATE).roundToInt()
                val count = (endSample - startSample).coerceAtLeast(1)
                ensureCapacity(startSample + count)
                for (i in 0 until count) {
                    val px = ((i.toLong() * targetW) / count).toInt().coerceIn(0, targetW - 1)
                    val freqHz = freqAtPixel(px)
                    val inc = 2.0 * PI * freqHz / SAMPLE_RATE
                    buf[sampleCursor++] = (sin(phase) * SYNTH_PEAK).roundToInt().toShort()
                    phase += inc
                    if (phase >= 2.0 * PI) phase -= 2.0 * PI
                }
            }

            private fun ensureCapacity(needed: Int) {
                if (needed <= buf.size) return
                var newCap = buf.size
                while (newCap < needed) newCap = newCap * 2
                buf = buf.copyOf(newCap)
            }

            fun toShortArray(): ShortArray = buf.copyOf(sampleCursor)
        }
    }
}
