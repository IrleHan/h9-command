package com.h9command

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt

class ImaAdpcmTest {
    @Test
    fun `encode and decode preserve 160-sample frame layout and sine wave correlation`() {
        val pcm = ShortArray(ImaAdpcm.FRAME_SAMPLES) { i ->
            (sin(2.0 * PI * 750.0 * i / ImaAdpcm.SAMPLE_RATE) * 12000.0).toInt().toShort()
        }
        val (frame, endIdx) = ImaAdpcm.encodeFrame(pcm, seq = 0x5A, startStepIndex = 12)
        assertEquals(ImaAdpcm.FRAME_BYTES, frame.size)
        assertEquals(0x5A, frame[0].toInt() and 0xFF)
        assertEquals(12, frame[1].toInt() and 0xFF)
        assertEquals(pcm[0].toInt(), (((frame[3].toInt() and 0xFF) shl 8) or (frame[2].toInt() and 0xFF)).toShort().toInt())
        assertTrue(endIdx in 0..88)

        val decoded = ImaAdpcm.decodeFrame(frame)
        assertEquals(ImaAdpcm.FRAME_SAMPLES, decoded.size)

        // Pearson correlation between original and decoded 750 Hz sine wave should be high (> 0.95)
        var dot = 0.0
        var normA = 0.0
        var normB = 0.0
        for (i in pcm.indices) {
            val a = pcm[i].toDouble()
            val b = decoded[i].toDouble()
            dot += a * b
            normA += a * a
            normB += b * b
        }
        val corr = dot / (sqrt(normA) * sqrt(normB))
        assertTrue("Expected high sine correlation, got $corr", corr > 0.95)
    }

    @Test
    fun `handles silence, extreme clipping, invalid header step index, and short frames`() {
        val silence = ShortArray(ImaAdpcm.FRAME_SAMPLES)
        val (silFrame, _) = ImaAdpcm.encodeFrame(silence, seq = 1, startStepIndex = 999)
        assertEquals(0, silFrame[1].toInt() and 0xFF)
        val decSil = ImaAdpcm.decodeFrame(silFrame)
        assertTrue(decSil.all { abs(it.toInt()) <= 8 })

        val clipped = ShortArray(ImaAdpcm.FRAME_SAMPLES) { i ->
            if (i % 2 == 0) Short.MAX_VALUE else Short.MIN_VALUE
        }
        val (clipFrame, _) = ImaAdpcm.encodeFrame(clipped, seq = 2, startStepIndex = 88)
        val decClip = ImaAdpcm.decodeFrame(clipFrame)
        assertEquals(ImaAdpcm.FRAME_SAMPLES, decClip.size)

        // Out-of-range stepIndex in incoming header safely resets to 0
        clipFrame[1] = 200.toByte()
        assertEquals(ImaAdpcm.FRAME_SAMPLES, ImaAdpcm.decodeFrame(clipFrame).size)

        // Short/malformed frames yield empty PCM
        assertEquals(0, ImaAdpcm.decodeFrame(ByteArray(4)).size)
    }

    @Test
    fun `rmsPercent returns bounded level`() {
        assertEquals(0, ImaAdpcm.rmsPercent(ShortArray(0)))
        assertEquals(0, ImaAdpcm.rmsPercent(ShortArray(160)))
        val loud = ShortArray(160) { 24000 }
        assertEquals(100, ImaAdpcm.rmsPercent(loud))
    }
}
