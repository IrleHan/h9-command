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
}
