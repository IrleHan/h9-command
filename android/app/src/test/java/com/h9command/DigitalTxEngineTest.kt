package com.h9command

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

class DigitalTxEngineTest {

    @Test
    fun `synthesizeMorse8k produces PARIS duration and bounded peak`() {
        // "PARIS" = 43 dot units; at 20 WPM dot = 60 ms -> 2.58 s -> 20640 samples
        val pcm20 = DigitalTxEngine.synthesizeMorse8k("PARIS", wpm = 20, toneHz = 750)
        assertEquals(20_640, pcm20.size)
        val peak = pcm20.maxOf { abs(it.toInt()) }
        assertTrue("Expected peak <= 14000, got $peak", peak in 1000..14000)

        // Two words with punctuation: "CQ 73."
        val pcmPunct = DigitalTxEngine.synthesizeMorse8k("CQ, 73? = + - / @ :", wpm = 15, toneHz = 800)
        assertTrue(pcmPunct.isNotEmpty())
        assertTrue(pcmPunct.maxOf { abs(it.toInt()) } <= 14000)
    }

    @Test
    fun `synthesizeMorse8k handles empty and unknown-only input`() {
        assertEquals(0, DigitalTxEngine.synthesizeMorse8k("", wpm = 20, toneHz = 700).size)
        assertEquals(0, DigitalTxEngine.synthesizeMorse8k("   \t\n  ", wpm = 20, toneHz = 700).size)
        assertEquals(0, DigitalTxEngine.synthesizeMorse8k("~#%*()", wpm = 20, toneHz = 700).size)
    }

    @Test
    fun `synthesizeSstv8k robot36 martin1 pd120 durations and peak amplitude`() {
        val w = 32
        val h = 32
        val rgb = ByteArray(w * h * 3) { i -> ((i * 37) and 0xFF).toByte() }

        val robot = DigitalTxEngine.synthesizeSstv8k("robot36", w, h, rgb)
        val robotSec = robot.size.toDouble() / DigitalTxEngine.SAMPLE_RATE
        assertTrue("Robot36 duration $robotSec out of range", abs(robotSec - 36.91) <= 3.0)
        assertTrue(robot.maxOf { abs(it.toInt()) } <= 14000)

        val martin = DigitalTxEngine.synthesizeSstv8k("martin1", w, h, rgb)
        val martinSec = martin.size.toDouble() / DigitalTxEngine.SAMPLE_RATE
        assertTrue("Martin1 duration $martinSec out of range", abs(martinSec - 115.20) <= 3.0)
        assertTrue(martin.maxOf { abs(it.toInt()) } <= 14000)

        val pd = DigitalTxEngine.synthesizeSstv8k("pd120", w, h, rgb)
        val pdSec = pd.size.toDouble() / DigitalTxEngine.SAMPLE_RATE
        assertTrue("PD120 duration $pdSec out of range", abs(pdSec - 127.01) <= 3.0)
        assertTrue(pd.maxOf { abs(it.toInt()) } <= 14000)
    }

    @Test
    fun `synthesizeSstv8k scales black to 1500 Hz and white to 2300 Hz`() {
        val w = 4
        val h = 4
        val blackRgb = ByteArray(w * h * 3) { 0 }
        val whiteRgb = ByteArray(w * h * 3) { 0xFF.toByte() }

        val blackPcm = DigitalTxEngine.synthesizeSstv8k("robot36", w, h, blackRgb)
        val whitePcm = DigitalTxEngine.synthesizeSstv8k("robot36", w, h, whiteRgb)

        // First line Y scan starts after 910 ms header + 9 ms sync + 3 ms porch = 922 ms, lasts 88 ms.
        // Sample safely inside [930 ms, 995 ms] -> samples [7440, 7960].
        val blackFreq = dominantFreqGoertzel(blackPcm, 7440, 7960, 1400.0, 2400.0)
        val whiteFreq = dominantFreqGoertzel(whitePcm, 7440, 7960, 1400.0, 2400.0)

        assertTrue("Expected black ~1500 Hz, got $blackFreq", abs(blackFreq - 1500.0) <= 25.0)
        assertTrue("Expected white ~2300 Hz, got $whiteFreq", abs(whiteFreq - 2300.0) <= 25.0)
    }

    @Test(expected = IllegalArgumentException::class)
    fun `synthesizeSstv8k rejects invalid buffer size`() {
        DigitalTxEngine.synthesizeSstv8k("robot36", 10, 10, ByteArray(100))
    }

    @Test
    fun `tx band guard rejects 147 MHz in region 1`() {
        val kissFrames = CopyOnWriteArrayList<ByteArray>()
        val audioFrames = CopyOnWriteArrayList<ByteArray>()
        val engine = DigitalTxEngine(
            sendKissFrame = { kissFrames.add(it) },
            sendAudioFrame = { audioFrames.add(it); true }
        )

        val freq10 = 147_000_000L / 10L
        assertFalse(engine.startMorse(freq10, 0xFFFF, narrow = false, power = 1, text = "CQ", wpm = 20, toneHz = 750, region = 1))
        assertFalse(engine.startSstv(freq10, 0xFFFF, narrow = false, power = 1, mode = "robot36", width = 2, height = 2, rgb = ByteArray(12), region = 1))
        assertEquals(DigitalTxEngine.State.IDLE, engine.state)
        assertTrue(kissFrames.isEmpty())
        assertTrue(audioFrames.isEmpty())
    }

    @Test
    fun `morse tx streams adpcm frames and supports pause resume stop`() {
        val kissFrames = CopyOnWriteArrayList<ByteArray>()
        val audioFrames = CopyOnWriteArrayList<ByteArray>()
        val statusStates = CopyOnWriteArrayList<String>()
        val idleLatch = CountDownLatch(1)
        var rxPaused = 0
        var rxResumed = 0

        val engine = DigitalTxEngine(
            sendKissFrame = { kissFrames.add(it) },
            sendAudioFrame = { audioFrames.add(it); true },
            pauseVoiceRx = { rxPaused++ },
            resumeVoiceRx = { rxResumed++ },
            onStatusEvent = { state, _, _, _, _, _ ->
                statusStates.add(state)
                if (state == "idle") idleLatch.countDown()
            }
        )
        engine.updateTxRingPct(20)

        val started = engine.startMorse(
            freq10 = 14_480_000L,
            txToneRaw = 0xFFFF,
            narrow = false,
            power = 1,
            text = "CQ CQ DE H9TEST",
            wpm = 10,
            toneHz = 800,
            region = 1
        )
        assertTrue(started)
        assertEquals(DigitalTxEngine.State.TX, engine.state)

        Thread.sleep(220L)
        assertTrue(engine.pause())
        assertEquals(DigitalTxEngine.State.PAUSED, engine.state)
        assertTrue(engine.resume())
        assertEquals(DigitalTxEngine.State.TX, engine.state)

        Thread.sleep(100L)
        engine.stop()
        assertTrue(idleLatch.await(2, TimeUnit.SECONDS))
        assertEquals(DigitalTxEngine.State.STOPPED, engine.state)
        assertEquals(1, rxPaused)
        assertEquals(1, rxResumed)
        assertTrue("Expected ADPCM audio frames sent", audioFrames.isNotEmpty())
        assertTrue("Expected idle status emitted", statusStates.lastOrNull() == "idle")
        assertTrue("Expected KISS control frames sent", kissFrames.size >= 4)
    }

    private fun dominantFreqGoertzel(
        pcm: ShortArray,
        start: Int,
        end: Int,
        minHz: Double,
        maxHz: Double
    ): Double {
        var bestHz = minHz
        var bestMag = -1.0
        val n = end - start
        var hz = minHz
        while (hz <= maxHz) {
            val k = (0.5 + n * hz / DigitalTxEngine.SAMPLE_RATE).roundToInt()
            val omega = 2.0 * PI * k / n
            val coeff = 2.0 * cos(omega)
            var q0: Double
            var q1 = 0.0
            var q2 = 0.0
            for (i in start until end) {
                q0 = coeff * q1 - q2 + pcm[i].toDouble()
                q2 = q1
                q1 = q0
            }
            val mag = sqrt(q1 * q1 + q2 * q2 - q1 * q2 * coeff)
            if (mag > bestMag) {
                bestMag = mag
                bestHz = hz
            }
            hz += 10.0
        }
        return bestHz
    }
}
