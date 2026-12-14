package com.h9command

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * Bidirectional 8 kHz mono phone voice audio engine for Silent-Radio mode.
 * - RX: decodes incoming 84-byte IMA-ADPCM frames from TD-H9 into Android AudioTrack.
 * - TX: captures 160-sample (20 ms) mic frames via AudioRecord, encodes IMA-ADPCM, and invokes callback.
 */
class VoiceAudioEngine(
    private val onLevel: (rxPct: Int, txPct: Int) -> Unit = { _, _ -> }
) {
    private val rxActive = AtomicBoolean(false)
    private val rxPaused = AtomicBoolean(false)
    private val txActive = AtomicBoolean(false)
    private val trackLock = Any()

    @Volatile private var audioTrack: AudioTrack? = null
    @Volatile private var audioRecord: AudioRecord? = null
    private var txThread: Thread? = null

    @Volatile private var lastRxLevel = 0
    @Volatile private var lastTxLevel = 0
    @Volatile private var lastLevelEmitMs = 0L

    fun startRx(): Boolean {
        if (rxActive.get() && audioTrack != null) {
            rxPaused.set(false)
            return true
        }
        synchronized(trackLock) {
            releaseTrackLocked()
            val minBuf = AudioTrack.getMinBufferSize(
                ImaAdpcm.SAMPLE_RATE,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            ).coerceAtLeast(ImaAdpcm.FRAME_SAMPLES * 2 * 4)
            val bufBytes = (minBuf * 2).coerceAtLeast(ImaAdpcm.FRAME_SAMPLES * 2 * 6)
            val track = runCatching {
                AudioTrack.Builder()
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                    )
                    .setAudioFormat(
                        AudioFormat.Builder()
                            .setSampleRate(ImaAdpcm.SAMPLE_RATE)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .build()
                    )
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .setBufferSizeInBytes(bufBytes)
                    .build()
            }.getOrNull() ?: return false

            runCatching { track.play() }.onFailure {
                runCatching { track.release() }
                return false
            }
            audioTrack = track
            rxPaused.set(false)
            rxActive.set(true)
            return true
        }
    }

    fun pauseRx() {
        rxPaused.set(true)
        synchronized(trackLock) {
            runCatching { audioTrack?.pause(); audioTrack?.flush() }
        }
        lastRxLevel = 0
        maybeEmitLevel(force = true)
    }

    fun resumeRx() {
        rxPaused.set(false)
        synchronized(trackLock) {
            if (rxActive.get()) runCatching { audioTrack?.play() }
        }
    }

    fun stopRx() {
        rxActive.set(false)
        rxPaused.set(false)
        synchronized(trackLock) {
            releaseTrackLocked()
        }
        lastRxLevel = 0
        maybeEmitLevel(force = true)
    }

    fun feedRxFrame(adpcmFrame: ByteArray) {
        if (!rxActive.get() || rxPaused.get() || adpcmFrame.size <= 4) return
        val pcm = ImaAdpcm.decodeFrame(adpcmFrame)
        if (pcm.isEmpty()) return
        lastRxLevel = ImaAdpcm.rmsPercent(pcm)
        maybeEmitLevel(force = false)
        synchronized(trackLock) {
            val track = audioTrack ?: return
            if (rxActive.get() && !rxPaused.get()) {
                runCatching {
                    track.write(pcm, 0, pcm.size, AudioTrack.WRITE_NON_BLOCKING)
                }
            }
        }
    }

    @SuppressLint("MissingPermission")
    fun startTx(onTxFrame: (ByteArray) -> Unit): Boolean {
        if (txActive.get()) return true
        val minBuf = AudioRecord.getMinBufferSize(
            ImaAdpcm.SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        if (minBuf <= 0) return false
        val bufBytes = (minBuf * 2).coerceAtLeast(ImaAdpcm.FRAME_SAMPLES * 2 * 6)

        val rec = createRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, bufBytes)
            ?: createRecord(MediaRecorder.AudioSource.MIC, bufBytes)
            ?: return false

        runCatching { rec.startRecording() }.onFailure {
            runCatching { rec.release() }
            return false
        }
        if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
            runCatching { rec.release() }
            return false
        }

        audioRecord = rec
        txActive.set(true)
        txThread = thread(isDaemon = true, name = "H9VoiceTx") {
            val pcm = ShortArray(ImaAdpcm.FRAME_SAMPLES)
            var seq = 0
            var stepIdx = 0
            while (txActive.get()) {
                val read = runCatching {
                    rec.read(pcm, 0, pcm.size, AudioRecord.READ_BLOCKING)
                }.getOrDefault(-1)
                if (read <= 0) break
                val slice = if (read == pcm.size) pcm else pcm.copyOf(read)
                lastTxLevel = ImaAdpcm.rmsPercent(slice)
                maybeEmitLevel(force = false)
                val (encoded, nextIdx) = ImaAdpcm.encodeFrame(slice, seq, stepIdx)
                seq = (seq + 1) and 0xFF
                stepIdx = nextIdx
                onTxFrame(encoded)
            }
            lastTxLevel = 0
            maybeEmitLevel(force = true)
        }
        return true
    }

    @SuppressLint("MissingPermission")
    private fun createRecord(source: Int, bufBytes: Int): AudioRecord? = runCatching {
        val r = AudioRecord(
            source,
            ImaAdpcm.SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            bufBytes
        )
        if (r.state == AudioRecord.STATE_INITIALIZED) r else {
            r.release()
            null
        }
    }.getOrNull()

    fun stopTx() {
        txActive.set(false)
        val rec = audioRecord
        audioRecord = null
        runCatching {
            rec?.stop()
            rec?.release()
        }
        val t = txThread
        txThread = null
        if (t != null && Thread.currentThread() !== t) {
            runCatching { t.join(250) }
        }
        lastTxLevel = 0
        maybeEmitLevel(force = true)
    }

    fun shutdown() {
        stopTx()
        stopRx()
    }

    private fun releaseTrackLocked() {
        val t = audioTrack
        audioTrack = null
        if (t != null) {
            runCatching {
                t.pause()
                t.flush()
                t.release()
            }
        }
    }

    private fun maybeEmitLevel(force: Boolean) {
        val now = System.currentTimeMillis()
        if (!force && now - lastLevelEmitMs < 95L) return
        lastLevelEmitMs = now
        onLevel(lastRxLevel, lastTxLevel)
    }
}
