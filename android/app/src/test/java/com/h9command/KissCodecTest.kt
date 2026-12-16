package com.h9command

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class KissCodecTest {

    @Test
    fun kissEscapeRoundTrip() {
        val raw = byteArrayOf(0x01, 0xC0.toByte(), 0x48, 0xDB.toByte(), 0xFF.toByte())
        val wire = KissCodec.kissEncode(KissCodec.CMD_SET_HARDWARE, raw)
        val received = mutableListOf<Pair<Int, ByteArray>>()
        val framer = KissCodec.KissStreamFramer { c, p -> received += c to p }

        // Feed in fragmented chunks (like BLE 20B packets)
        framer.feed(wire.copyOfRange(0, 3))
        framer.feed(wire.copyOfRange(3, wire.size))

        assertEquals(1, received.size)
        assertEquals(KissCodec.CMD_SET_HARDWARE, received[0].first)
        assertArrayEquals(raw, received[0].second)
    }

    @Test
    fun parseStatusAndSpecChunkAndCatchHit() {
        // STATUS event
        val statusWire = KissCodec.kissEncode(
            KissCodec.CMD_SET_HARDWARE,
            byteArrayOf(
                'H'.code.toByte(), 'L'.code.toByte(), KissCodec.RSP_STATUS.toByte(),
                1, KissCodec.MODE_VFO.toByte(),
                0x80.toByte(), 0xF2.toByte(), 0xDC.toByte(), 0x00, // 14480000 (144.80000 MHz)
                0, 1, 78, 12,
                0x70, 0x03, // 880 -> 88.0 Hz
                0, 1
            )
        )
        var parsed: KissCodec.H9Event? = null
        KissCodec.KissStreamFramer { c, p -> parsed = KissCodec.parseFrame(c, p) }.feed(statusWire)
        val s = parsed as KissCodec.H9Event.StatusEvent
        assertEquals(14_480_000L, s.freq10)
        assertEquals(true, s.spk)
        assertEquals(78, s.rssiDb)
        assertEquals(1, s.xport)

        // SPEC_CHUNK event
        val specWire = KissCodec.kissEncode(
            KissCodec.CMD_SET_HARDWARE,
            byteArrayOf(
                'H'.code.toByte(), 'L'.code.toByte(), KissCodec.RSP_SPEC_CHUNK.toByte(),
                0, 0, 50, 0,
                0x00, 0x65.toByte(), 0xCD.toByte(), 0x00, // 13,460,736
                0xE8.toByte(), 0x03, 0, 0,               // 1000 (10 kHz)
                41, 55, 92
            )
        )
        KissCodec.KissStreamFramer { c, p -> parsed = KissCodec.parseFrame(c, p) }.feed(specWire)
        val sc = parsed as KissCodec.H9Event.SpecChunkEvent
        assertEquals(50, sc.total)
        assertArrayEquals(intArrayOf(41, 55, 92), sc.binsDb)

        // CATCH_HIT event with DCS 023N (0x8023)
        val catchWire = KissCodec.kissEncode(
            KissCodec.CMD_SET_HARDWARE,
            byteArrayOf(
                'H'.code.toByte(), 'L'.code.toByte(), KissCodec.RSP_CATCH_HIT.toByte(),
                0x20, 0xAF.toByte(), 0xA8.toByte(), 0x02, // 44601120 -> 446.01120 MHz
                0x23, 0x80.toByte(),
                84
            )
        )
        KissCodec.KissStreamFramer { c, p -> parsed = KissCodec.parseFrame(c, p) }.feed(catchWire)
        val ch = parsed as KissCodec.H9Event.CatchHitEvent
        assertEquals("D023N", ch.toneLabel)
        assertEquals(84, ch.rssiDb)
    }

    @Test
    fun ax25AndAprsRoundTrip() {
        val info = KissCodec.formatAprsPosition(39.9208, 32.8541, '/', '>', "Ankara Test")
        val ax = KissCodec.encodeAx25("TA2TST-7", "APH901", "WIDE1-1,WIDE2-1", info)
        assertNotNull(ax)

        val pkt = KissCodec.decodeAprs(ax!!)
        assertNotNull(pkt)
        assertEquals("TA2TST-7", pkt!!.src)
        assertEquals("POS", pkt.kind)
        assertEquals(39.9208, pkt.lat!!, 0.001)
        assertEquals(32.8541, pkt.lon!!, 0.001)
        assertTrue(pkt.text.contains("Ankara Test"))

        val msgInfo = KissCodec.formatAprsMessage("TB2ABC-9", "Selam 73!", "42")
        val msgAx = KissCodec.encodeAx25("TA2TST-7", "APH901", "WIDE1-1", msgInfo)!!
        val msgPkt = KissCodec.decodeAprs(msgAx)!!
        assertEquals("MSG", msgPkt.kind)
        assertEquals("TB2ABC-9", msgPkt.addressee)
        assertEquals("Selam 73!", msgPkt.text)
        assertEquals("42", msgPkt.msgId)
    }

    @Test
    fun nmeaAndBandSafety() {
        val rmc = "\$GNRMC,093000.00,A,3955.2480,N,03251.2460,E,0.0,0.0,091226,,,A*7E"
        val fix = KissCodec.parseNmea(rmc)
        assertNotNull(fix)
        assertTrue(fix!!.valid)
        assertEquals(39.9208, fix.lat, 0.001)
        assertEquals(32.8541, fix.lon, 0.001)

        assertTrue(KissCodec.isTxBandAllowed(14_480_000L))
        assertTrue(KissCodec.isTxBandAllowed(14_600_000L))
        assertFalse(KissCodec.isTxBandAllowed(14_650_000L)) // ITU R1 default blocks 146-148 MHz
        assertTrue(KissCodec.isTxBandAllowed(14_650_000L, region2 = true))
        assertTrue(KissCodec.isTxBandAllowed(43_350_000L))
        assertFalse(KissCodec.isTxBandAllowed(44_600_625L)) // PMR446 TX locked
        assertFalse(KissCodec.isTxBandAllowed(12_150_000L)) // Airband TX locked
    }

    @Test
    fun decodeTnc2PositionMessageAndWx() {
        val pos = KissCodec.decodeTnc2("TA2H9-7>APH901,WIDE1-1,qAR,TA2GATE:!3955.25N/03251.25E>Ankara")!!
        assertEquals("TA2H9-7", pos.src)
        assertEquals("POS", pos.kind)
        assertEquals(39.9208, pos.lat!!, 0.001)
        assertEquals(32.8541, pos.lon!!, 0.001)
        assertEquals("Ankara", pos.text)

        val msg = KissCodec.decodeTnc2("TB2KIL-9>APH901,TCPIP*::TA2TST-7 :APRS-IS selam{77")!!
        assertEquals("MSG", msg.kind)
        assertEquals("TA2TST-7", msg.addressee)
        assertEquals("APRS-IS selam", msg.text)
        assertEquals("77", msg.msgId)

        val wx = KissCodec.decodeTnc2("YM2WX-13>APRS,qAR,YM2KAE:!3956.00N/03252.00E_090/008g014t068r000p000h48b10152")!!
        assertEquals("WX", wx.kind)
        assertEquals(20, wx.wxTempC)
        assertEquals(48, wx.wxHumidity)
        assertEquals(1015.2, wx.wxPressureHpa!!, 0.1)

        val stsInfo = KissCodec.formatAprsStatus("Mobile on 144.800")
        assertEquals(">Mobile on 144.800", stsInfo)
        val sts = KissCodec.decodeTnc2("TA2TST-7>APH901,TCPIP*:$stsInfo")!!
        assertEquals("STS", sts.kind)
        assertEquals("Mobile on 144.800", sts.text)
    }

    @Test
    fun boundaryFrequenciesAndMalformedKissFramesAreHandledSafely() {
        // Exact TX band boundaries (ITU R1 default vs R2)
        assertTrue(KissCodec.isTxBandAllowed(14_400_000L))
        assertTrue(KissCodec.isTxBandAllowed(14_600_000L))
        assertFalse(KissCodec.isTxBandAllowed(14_600_001L))
        assertTrue(KissCodec.isTxBandAllowed(14_800_000L, region2 = true))
        assertFalse(KissCodec.isTxBandAllowed(14_399_999L))
        assertFalse(KissCodec.isTxBandAllowed(14_800_001L, region2 = true))
        assertTrue(KissCodec.isTxBandAllowed(43_000_000L))
        assertTrue(KissCodec.isTxBandAllowed(44_000_000L))
        assertFalse(KissCodec.isTxBandAllowed(42_999_999L))
        assertFalse(KissCodec.isTxBandAllowed(44_000_001L))

        // clampRx clamps 18-600 MHz
        assertEquals(KissCodec.MIN_RX_10HZ, KissCodec.clampRx(500_000L))
        assertEquals(KissCodec.MAX_RX_10HZ, KissCodec.clampRx(90_000_000L))
        assertEquals(14_550_000L, KissCodec.clampRx(14_550_000L))

        // Invalid escape sequence aborts dirty frame and cleanly recovers on next FEND
        val frames = mutableListOf<Pair<Int, ByteArray>>()
        val framer = KissCodec.KissStreamFramer { cmd, payload -> frames += cmd to payload }
        framer.feed(byteArrayOf(0xC0.toByte(), 0x06, 0xDB.toByte(), 0x99.toByte(), 0xC0.toByte()))
        assertEquals(0, frames.size)
        val valid = KissCodec.cmdPing()
        framer.feed(valid)
        assertEquals(1, frames.size)
        assertEquals(KissCodec.CMD_SET_HARDWARE, frames[0].first)
    }

    @Test
    fun compressedAprsAndAckRejMessageParsing() {
        val ack = KissCodec.decodeTnc2("TB2ABC-9>APH901,WIDE1-1::TA2TST-7 :ack42")!!
        assertEquals("MSG", ack.kind)
        assertEquals("42", ack.ackForId)

        val rej = KissCodec.decodeTnc2("TB2ABC-9>APH901,WIDE1-1::TA2TST-7 :rej19")!!
        assertEquals("MSG", rej.kind)
        assertEquals("19", rej.rejForId)

        // GGA fix parsing
        val gga = KissCodec.parseNmea("\$GNGGA,093000.00,3955.2480,N,03251.2460,E,1,09,1.0,850.0,M,,,,*00")!!
        assertTrue(gga.valid)
        assertEquals(9, gga.sats)
        assertEquals(39.9208, gga.lat, 0.001)
        assertEquals(32.8541, gga.lon, 0.001)
    }

    @Test
    fun audioOpcodesAndEventsRoundTripAndSanitizePinMask() {
        // Hardware-verified TD-H9 silent-radio RX uses PC6 + PA0=0 (mask 0); PA1 is output and PB7..PB10 are flash
        assertEquals(0, KissCodec.sanitizeAdcMask(0))
        assertEquals(0, KissCodec.sanitizeAdcMask(0x08))
        assertEquals(0, KissCodec.sanitizeAdcMask(0x10))
        assertEquals(0, KissCodec.sanitizeAdcMask(0xC0))

        val parsed = mutableListOf<Pair<Int, ByteArray>>()
        val framer = KissCodec.KissStreamFramer { c, p -> parsed += c to p }
        framer.feed(KissCodec.cmdAudioCfg(true, 35, 0x40, 14, 26, 160))
        assertEquals(1, parsed.size)
        val cfgPayload = parsed[0].second
        assertEquals(KissCodec.CMD_AUDIO_CFG, cfgPayload[2].toInt() and 0xFF)
        assertEquals(1, cfgPayload[3].toInt() and 0xFF)
        assertEquals(35, cfgPayload[4].toInt() and 0xFF)
        assertEquals(0x00, cfgPayload[5].toInt() and 0xFF) // sanitized to PC6 + PA0=0
        assertEquals(14, cfgPayload[6].toInt() and 0xFF)
        assertEquals(26, cfgPayload[7].toInt() and 0xFF)
        assertEquals(160, cfgPayload[8].toInt() and 0xFF)

        val pcm = ShortArray(ImaAdpcm.FRAME_SAMPLES) { (it * 50).toShort() }
        val (adpcmFrame, _) = ImaAdpcm.encodeFrame(pcm, seq = 7, startStepIndex = 3)
        parsed.clear()
        framer.feed(KissCodec.cmdAudioTx(adpcmFrame))
        assertEquals(1, parsed.size)
        assertEquals(KissCodec.CMD_AUDIO_TX, parsed[0].second[2].toInt() and 0xFF)
        assertEquals(3 + ImaAdpcm.FRAME_BYTES, parsed[0].second.size)

        // RSP_AUDIO_RX decode
        val rxWire = ByteArray(3 + adpcmFrame.size)
        rxWire[0] = 'H'.code.toByte()
        rxWire[1] = 'L'.code.toByte()
        rxWire[2] = KissCodec.RSP_AUDIO_RX.toByte()
        System.arraycopy(adpcmFrame, 0, rxWire, 3, adpcmFrame.size)
        val rxEv = KissCodec.parseFrame(KissCodec.CMD_SET_HARDWARE, rxWire) as KissCodec.H9Event.AudioRxEvent
        assertEquals(7, rxEv.seq)
        assertEquals(3, rxEv.stepIndex)
        assertEquals(ImaAdpcm.FRAME_BYTES, rxEv.rawFrame.size)

        // RSP_AUDIO_STAT decode
        val statWire = byteArrayOf('H'.code.toByte(), 'L'.code.toByte(), KissCodec.RSP_AUDIO_STAT.toByte(), 0x0B, 0x00, 0x00, 42, 0x34, 0x12)
        val statEv = KissCodec.parseFrame(KissCodec.CMD_SET_HARDWARE, statWire) as KissCodec.H9Event.AudioStatEvent
        assertTrue(statEv.enabled)
        assertTrue(statEv.adcActive)
        assertFalse(statEv.txDacActive)
        assertTrue(statEv.squelchOpen)
        assertEquals(0, statEv.adcErr)
        assertEquals(0, statEv.adcMask)
        assertEquals(42, statEv.peakPct)
        assertEquals(0x1234, statEv.bkMicLevel)
    }

    @Test
    fun rfCfgAndRadioChannelDecodeRoundTrip() {
        assertEquals(0x0885, KissCodec.ctcssTenthsToBcd(885))
        assertEquals(0x1000, KissCodec.ctcssTenthsToBcd(1000))
        assertEquals("OFF", KissCodec.formatBcdTone(0xFFFF))
        assertEquals("88.5 Hz", KissCodec.formatBcdTone(0x0885))
        assertEquals("D023N", KissCodec.formatBcdTone(0x8023))
        assertEquals("D754I", KissCodec.formatBcdTone(0xC754))

        val parsed = mutableListOf<Pair<Int, ByteArray>>()
        val framer = KissCodec.KissStreamFramer { c, p -> parsed += c to p }
        framer.feed(KissCodec.cmdRfCfg(14_502_500L, 0x0885, 0x8023, true, 2))
        framer.feed(KissCodec.cmdChRead(1, 8))
        assertEquals(2, parsed.size)
        val rfP = parsed[0].second
        assertEquals(KissCodec.CMD_RF_CFG, rfP[2].toInt() and 0xFF)
        assertEquals(13, rfP.size)
        val chReqP = parsed[1].second
        assertEquals(KissCodec.CMD_CH_READ, chReqP[2].toInt() and 0xFF)
        assertEquals(1, chReqP[3].toInt() and 0xFF)
        assertEquals(8, chReqP[4].toInt() and 0xFF)

        // Build exact 25-byte RSP_CH_DATA record matching phone_link.c
        val chWire = ByteArray(3 + 25)
        chWire[0] = 'H'.code.toByte()
        chWire[1] = 'L'.code.toByte()
        chWire[2] = KissCodec.RSP_CH_DATA.toByte()
        chWire[3] = 7 // CH 7
        System.arraycopy(KissCodec.encodeBcdFreq10(14_562_500L), 0, chWire, 4, 4)
        System.arraycopy(KissCodec.encodeBcdFreq10(14_502_500L), 0, chWire, 8, 4)
        chWire[12] = 0x85.toByte(); chWire[13] = 0x08 // RX 88.5 Hz
        chWire[14] = 0x23; chWire[15] = 0x80.toByte() // TX D023N
        chWire[18] = ((1 shl 3) or (2 shl 4)).toByte() // raw[14]: narrow=1, power=2 (HIGH)
        chWire[19] = 0 // raw[15]: FM
        val nm = "ANK R1  ".toByteArray(Charsets.US_ASCII)
        System.arraycopy(nm, 0, chWire, 20, 8)
        val ev = KissCodec.parseFrame(KissCodec.CMD_SET_HARDWARE, chWire) as KissCodec.H9Event.ChannelDataEvent
        assertEquals(7, ev.channel.number)
        assertEquals("ANK R1", ev.channel.name)
        assertEquals(14_562_500L, ev.channel.rxFreq10)
        assertEquals(14_502_500L, ev.channel.txFreq10)
        assertEquals("88.5 Hz", ev.channel.rxToneLabel)
        assertEquals("D023N", ev.channel.txToneLabel)
        assertFalse(ev.channel.am)
        assertTrue(ev.channel.narrow)
        assertEquals(2, ev.channel.power)
    }

    @Test
    fun setRegionBatteryStatusAndTxRingStatRoundTrip() {
        val regFrames = mutableListOf<Pair<Int, ByteArray>>()
        val framer = KissCodec.KissStreamFramer { c, p -> regFrames += c to p }
        framer.feed(KissCodec.buildSetRegion(true))
        framer.feed(KissCodec.buildSetRegion(false))
        assertEquals(2, regFrames.size)
        assertEquals(KissCodec.CMD_SET_REGION, regFrames[0].second[2].toInt() and 0xFF)
        assertEquals(1, regFrames[0].second[3].toInt() and 0xFF)
        assertEquals(0, regFrames[1].second[3].toInt() and 0xFF)

        val stWire = byteArrayOf(
            'H'.code.toByte(), 'L'.code.toByte(), KissCodec.RSP_STATUS.toByte(),
            1, KissCodec.MODE_VFO.toByte(),
            0x80.toByte(), 0xF2.toByte(), 0xDC.toByte(), 0x00,
            0, 1, 78, 12,
            0x70, 0x03,
            0, 2,
            0x36, 0x03 // 822 cV -> 8.22V
        )
        val stEv = KissCodec.parseFrame(KissCodec.CMD_SET_HARDWARE, stWire) as KissCodec.H9Event.StatusEvent
        assertEquals(822, stEv.battCv)

        val statWire = byteArrayOf(
            'H'.code.toByte(), 'L'.code.toByte(), KissCodec.RSP_AUDIO_STAT.toByte(),
            0x05, 0x00, 0x00, 18, 0x10, 0x01, 63
        )
        val statEv = KissCodec.parseFrame(KissCodec.CMD_SET_HARDWARE, statWire) as KissCodec.H9Event.AudioStatEvent
        assertEquals(63, statEv.txRingPct)
    }
}
