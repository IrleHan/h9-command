package com.h9command

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AprsIsClientTest {

    @Test
    fun passcodeCalculationMatchesStandardAprsIs() {
        assertEquals(13023, AprsIsClient.computePasscode("N0CALL"))
        assertEquals(
            AprsIsClient.computePasscode("TA2TST"),
            AprsIsClient.computePasscode("ta2tst-7")
        )
    }

    @Test
    fun directAndIGatePacketFormatting() {
        assertEquals(
            "TA2TST-7>APH901,TCPIP*:!3955.25N/03251.25E>Hello",
            AprsIsClient.buildDirectPacket("ta2tst-7", "!3955.25N/03251.25E>Hello")
        )
        assertEquals(
            "TB2KIL-9>APH901,WIDE1-1,qAR,TA2TST-7:!3954.00N/03250.00E>Mobile",
            AprsIsClient.buildIGatePacket("TB2KIL-9>APH901,WIDE1-1:!3954.00N/03250.00E>Mobile", "ta2tst-7")
        )
        assertNull(AprsIsClient.buildIGatePacket("TA2X>APRS,TCPIP*:!0000.00N/00000.00E>", "TA2TST-7"))
        assertNull(AprsIsClient.buildIGatePacket("TA2X>APRS,NOGATE:!0000.00N/00000.00E>", "TA2TST-7"))
        assertNull(AprsIsClient.buildIGatePacket("TA2X>APRS,RFONLY:!0000.00N/00000.00E>", "TA2TST-7"))
    }

    @Test
    fun filterLoginReadOnlyAndVerified() {
        val ro = AprsIsClient.buildFilterLogin("", "", 39.9208, 32.8541, 50)
        assertEquals("user N0CALL pass -1 vers H9Command 1.3.3 filter r/39.921/32.854/50", ro)

        val auth = AprsIsClient.buildFilterLogin("ta2tst-7", "12345", 39.9208, 32.8541, 2500)
        assertEquals("user TA2TST-7 pass 12345 vers H9Command 1.3.3 filter r/39.921/32.854/2500 g/TA2TST*", auth)

        val world = AprsIsClient.buildFilterLogin("TA2TST-7", "12345", 39.9208, 32.8541, 0)
        assertEquals("user TA2TST-7 pass 12345 vers H9Command 1.3.3 filter t/pmw g/TA2TST*", world)

        val minRadius = AprsIsClient.buildFilterLogin("", "", 39.9208, 32.8541, 2)
        assertEquals("user N0CALL pass -1 vers H9Command 1.3.3 filter r/39.921/32.854/10", minRadius)
    }

    @Test
    fun crlfSanitizationPreventsStreamInjection() {
        val direct = AprsIsClient.buildDirectPacket("ta2tst-7\r\n", "!3955.25N/03251.25E>Hi\r\nFAKE>APRS:evil")
        assertEquals("TA2TST-7>APH901,TCPIP*:!3955.25N/03251.25E>HiFAKE>APRS:evil", direct)

        val igate = AprsIsClient.buildIGatePacket("TB2KIL-9>APH901,WIDE1-1:!3954.00N/03250.00E>Ok\r\n", "ta2tst-7\n")
        assertEquals("TB2KIL-9>APH901,WIDE1-1,qAR,TA2TST-7:!3954.00N/03250.00E>Ok", igate)
    }
}
