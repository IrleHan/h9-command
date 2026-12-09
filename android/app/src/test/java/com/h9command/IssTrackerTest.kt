package com.h9command

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class IssTrackerTest {

    @Test
    fun parseAndPropagateIssTleStaysInOrbitalBounds() {
        val tle = IssTracker.parseTle(IssTracker.DEFAULT_TLE)
        assertNotNull(tle)
        assertEquals("ISS (ZARYA)", tle!!.name)
        assertEquals(51.6296, tle.incDeg, 0.0001)

        // Propagate at 2026-12-09T12:00:00Z (~epoch)
        val (lat, lon, alt) = IssTracker.propagateTle(tle, 1796817600.0)
        assertTrue("lat out of ISS inclination: $lat", lat in -52.5..52.5)
        assertTrue("lon out of range: $lon", lon in -180.0..180.0)
        assertTrue("alt out of LEO range: $alt", alt in 380.0..460.0)
    }

    @Test
    fun computeLookAnglesOverheadAndHorizon() {
        val overhead = IssTracker.computeLookAngles(39.9208, 32.8541, 39.9208, 32.8541, 420.0)
        assertEquals(90.0, overhead.elDeg, 0.5)
        assertEquals(420.0, overhead.slantKm, 1.0)

        val far = IssTracker.computeLookAngles(39.9208, 32.8541, -39.9208, -147.1459, 420.0)
        assertTrue("antipodal pass must be below horizon: ${far.elDeg}", far.elDeg < -40.0)
    }
}
