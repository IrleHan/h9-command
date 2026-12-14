package com.h9command

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

class SimulatorEngineTest {

    @Test
    fun tuneVoicePttAndBandLockWorkWithoutHardware() {
        val events = CopyOnWriteArrayList<KissCodec.H9Event>()
        val sim = SimulatorEngine { events += it }
        try {
            sim.handleCommand(KissCodec.cmdTune(14_550_000L, am = false, spk = true))
            val tuned = events.filterIsInstance<KissCodec.H9Event.StatusEvent>().lastOrNull()
            assertTrue("expected StatusEvent after CMD_TUNE", tuned != null)
            assertEquals(14_550_000L, tuned!!.freq10)
            assertFalse(tuned.am)
            assertTrue(tuned.spk)

            // Valid ham band PTT allowed
            events.clear()
            sim.handleCommand(KissCodec.cmdVoicePtt(true, 14_550_000L))
            val ackOn = events.filterIsInstance<KissCodec.H9Event.TxAckEvent>().last()
            assertTrue(ackOn.ok)
            assertEquals(2, ackOn.code)

            sim.handleCommand(KissCodec.cmdVoicePtt(false, 14_550_000L))
            val ackOff = events.filterIsInstance<KissCodec.H9Event.TxAckEvent>().last()
            assertTrue(ackOff.ok)
            assertEquals(3, ackOff.code)

            // Out-of-band PMR446 PTT rejected
            events.clear()
            sim.handleCommand(KissCodec.cmdVoicePtt(true, 44_600_625L))
            val ackBlocked = events.filterIsInstance<KissCodec.H9Event.TxAckEvent>().last()
            assertFalse(ackBlocked.ok)
            assertEquals(1, ackBlocked.code)
        } finally {
            sim.shutdown()
        }
    }

    @Test
    fun aprsTxAndSpectrumModeTransitions() {
        val events = CopyOnWriteArrayList<KissCodec.H9Event>()
        val sim = SimulatorEngine { events += it }
        try {
            sim.handleCommand(KissCodec.cmdAprsMode(14_480_000L, spk = false))
            val aprsStatus = events.filterIsInstance<KissCodec.H9Event.StatusEvent>().last()
            assertEquals(KissCodec.MODE_APRS, aprsStatus.mode)

            val ax = KissCodec.encodeAx25("TA2TST-7", "APH901", "WIDE1-1", "!3955.25N/03251.25E>Sim")!!
            sim.handleCommand(KissCodec.kissEncode(KissCodec.CMD_DATA, ax))
            val txAck = events.filterIsInstance<KissCodec.H9Event.TxAckEvent>().last()
            assertTrue(txAck.ok)
            assertEquals(0, txAck.code)

            // Tune to PMR then attempt APRS TX -> rejected (code 1)
            sim.handleCommand(KissCodec.cmdTune(44_600_625L, am = false, spk = false))
            sim.handleCommand(KissCodec.kissEncode(KissCodec.CMD_DATA, ax))
            val rxOnlyAck = events.filterIsInstance<KissCodec.H9Event.TxAckEvent>().last()
            assertFalse(rxOnlyAck.ok)
            assertEquals(1, rxOnlyAck.code)
        } finally {
            sim.shutdown()
        }
    }

    @Test
    fun silentRadioVoiceAudioEmitsStatAndAdpcmFramesAndHandlesTx() {
        val events = CopyOnWriteArrayList<KissCodec.H9Event>()
        val sim = SimulatorEngine { events += it }
        try {
            sim.handleCommand(KissCodec.cmdAudioCfg(true, 0, 0x08, 4, 24, 180))
            val stat = events.filterIsInstance<KissCodec.H9Event.AudioStatEvent>().lastOrNull()
            assertTrue("expected AudioStatEvent", stat != null)
            assertTrue(stat!!.enabled)
            assertTrue(stat.adcActive)
            assertEquals(0, stat.adcMask)

            val rxFrame = events.filterIsInstance<KissCodec.H9Event.AudioRxEvent>().lastOrNull()
            assertTrue("expected initial AudioRxEvent", rxFrame != null)
            assertEquals(ImaAdpcm.FRAME_BYTES, rxFrame!!.rawFrame.size)
            assertEquals(ImaAdpcm.FRAME_SAMPLES, ImaAdpcm.decodeFrame(rxFrame.rawFrame).size)

            // Hold PTT and feed a TX audio frame -> txDacActive becomes true
            sim.handleCommand(KissCodec.cmdVoicePtt(true, 14_480_000L))
            val (txPcmFrame, _) = ImaAdpcm.encodeFrame(ShortArray(ImaAdpcm.FRAME_SAMPLES) { 4000 }, seq = 1)
            events.clear()
            sim.handleCommand(KissCodec.cmdAudioTx(txPcmFrame))
            val txStat = events.filterIsInstance<KissCodec.H9Event.AudioStatEvent>().last()
            assertTrue(txStat.txDacActive)
            assertTrue(txStat.bkMicLevel > 0)

            // Disable phone audio cleanly
            sim.handleCommand(KissCodec.cmdVoicePtt(false, 14_480_000L))
            sim.handleCommand(KissCodec.cmdAudioCfg(false, 0, 0, 4, 24, 180))
            val offStat = events.filterIsInstance<KissCodec.H9Event.AudioStatEvent>().last()
            assertFalse(offStat.enabled)
            assertFalse(offStat.adcActive)
        } finally {
            sim.shutdown()
        }
    }

    @Test
    fun rfCfgAndChannelReadEmitDemoRadioChannels() {
        val events = CopyOnWriteArrayList<KissCodec.H9Event>()
        val sim = SimulatorEngine { events += it }
        try {
            sim.handleCommand(KissCodec.cmdRfCfg(14_502_500L, 0x0885, 0x0885, true, 2))
            sim.handleCommand(KissCodec.cmdChRead(1, 8))
            val channels = events.filterIsInstance<KissCodec.H9Event.ChannelDataEvent>().map { it.channel }
            assertEquals(8, channels.size)
            assertEquals("APRS TR", channels[0].name)
            assertEquals("ANK R1", channels[1].name)
            assertEquals(14_562_500L, channels[1].rxFreq10)
            assertEquals(14_502_500L, channels[1].txFreq10)
            assertEquals("88.5 Hz", channels[1].txToneLabel)
            assertTrue(channels[7].am)
        } finally {
            sim.shutdown()
        }
    }
}
