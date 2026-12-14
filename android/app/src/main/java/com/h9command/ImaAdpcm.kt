package com.h9command

import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * 4-bit IMA-ADPCM codec matching firmware PHONE LINK (`phone_link.c`) bit-for-bit.
 * Frame format: [seq:1B][stepIndex:1B][predictor:2B LE16][adpcm nibbles low-first:(N/2)B].
 * Default frame: 160 samples @ 8 kHz (20 ms) -> 84 bytes.
 */
object ImaAdpcm {
    const val SAMPLE_RATE = 8000
    const val FRAME_SAMPLES = 160
    const val FRAME_BYTES = 84

    val STEP_TABLE = intArrayOf(
        7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31,
        34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143,
        157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658,
        724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024,
        3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
        15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
    )

    val INDEX_TABLE = intArrayOf(-1, -1, -1, -1, 2, 4, 6, 8)

    fun encodeFrame(pcm: ShortArray, seq: Int, startStepIndex: Int = 0): Pair<ByteArray, Int> {
        if (pcm.isEmpty()) {
            val empty = ByteArray(4)
            empty[0] = (seq and 0xFF).toByte()
            empty[1] = startStepIndex.coerceIn(0, 88).toByte()
            return empty to startStepIndex.coerceIn(0, 88)
        }
        var pred = pcm[0].toInt()
        var idx = if (startStepIndex in 0..88) startStepIndex else 0
        val out = ByteArray(4 + ((pcm.size + 1) ushr 1))
        out[0] = (seq and 0xFF).toByte()
        out[1] = idx.toByte()
        out[2] = (pred and 0xFF).toByte()
        out[3] = ((pred ushr 8) and 0xFF).toByte()

        var byteI = 4
        var packed = 0
        for (i in pcm.indices) {
            val step = STEP_TABLE[idx]
            var diff = pcm[i].toInt() - pred
            var code = 0
            if (diff < 0) {
                code = 8
                diff = -diff
            }
            if (diff >= step) {
                code = code or 4
                diff -= step
            }
            if (diff >= (step shr 1)) {
                code = code or 2
                diff -= (step shr 1)
            }
            if (diff >= (step shr 2)) {
                code = code or 1
            }

            val delta = (step shr 3) +
                (if ((code and 4) != 0) step else 0) +
                (if ((code and 2) != 0) (step shr 1) else 0) +
                (if ((code and 1) != 0) (step shr 2) else 0)
            pred = (pred + if ((code and 8) != 0) -delta else delta).coerceIn(-32768, 32767)
            idx = (idx + INDEX_TABLE[code and 7]).coerceIn(0, 88)

            if ((i and 1) == 0) {
                packed = code
            } else {
                out[byteI++] = (packed or (code shl 4)).toByte()
            }
        }
        if ((pcm.size and 1) != 0 && byteI < out.size) {
            out[byteI] = packed.toByte()
        }
        return out to idx
    }

    fun decodeFrame(frame: ByteArray): ShortArray {
        if (frame.size <= 4) return ShortArray(0)
        val rawIdx = frame[1].toInt() and 0xFF
        var idx = if (rawIdx <= 88) rawIdx else 0
        val lo = frame[2].toInt() and 0xFF
        val hi = frame[3].toInt() and 0xFF
        var pred = ((hi shl 8) or lo).toShort().toInt()
        val nibbleBytes = frame.size - 4
        val out = ShortArray(nibbleBytes * 2)
        var outI = 0
        for (i in 4 until frame.size) {
            val b = frame[i].toInt() and 0xFF
            for (n in 0 until 2) {
                val code = if (n == 0) (b and 0x0F) else ((b ushr 4) and 0x0F)
                val step = STEP_TABLE[idx]
                val delta = (step shr 3) +
                    (if ((code and 4) != 0) step else 0) +
                    (if ((code and 2) != 0) (step shr 1) else 0) +
                    (if ((code and 1) != 0) (step shr 2) else 0)
                pred = (pred + if ((code and 8) != 0) -delta else delta).coerceIn(-32768, 32767)
                idx = (idx + INDEX_TABLE[code and 7]).coerceIn(0, 88)
                out[outI++] = pred.toShort()
            }
        }
        return out
    }

    fun rmsPercent(pcm: ShortArray): Int {
        if (pcm.isEmpty()) return 0
        var sumSq = 0.0
        for (s in pcm) {
            val v = s.toDouble()
            sumSq += v * v
        }
        val rms = sqrt(sumSq / pcm.size)
        return ((rms / 12000.0) * 100.0).roundToInt().coerceIn(0, 100)
    }
}
