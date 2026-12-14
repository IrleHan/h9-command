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

    @Test
    fun dopplerAndPassPredictionProduceReasonableValues() {
        val tle = IssTracker.parseTle(IssTracker.DEFAULT_TLE)!!
        val passes = IssTracker.predictPasses(tle, 39.9208, 32.8541, 1796817600.0, 24)
        assertTrue("expected at least 1 ISS pass in 24h", passes.isNotEmpty())
        assertTrue("pass LOS must be after AOS", passes.all { it.losUtc > it.aosUtc && it.maxEl >= 5.0 })
        val (dDown, _) = IssTracker.computeDopplerHz(tle, 39.9208, 32.8541, 1796817600.0, 145.800, 145.990)
        assertTrue("VHF Doppler shift must stay within +/-4 kHz", kotlin.math.abs(dDown) < 4000.0)
    }

    @Test
    fun parseTleCatalogAndAllAmateurSatsPropagateSafely() {
        val catalogText = IssTracker.AMATEUR_SATS.joinToString("\n") { it.fallbackTle }
        val catalog = IssTracker.parseTleCatalog(catalogText)
        assertEquals(IssTracker.AMATEUR_SATS.size, catalog.size)

        for (sat in IssTracker.AMATEUR_SATS) {
            val tle = catalog[sat.catnr]
            assertNotNull("Missing TLE for ${sat.name}", tle)
            val (lat, lon, alt) = IssTracker.propagateTle(tle!!, 1796817600.0)
            assertTrue("lat invalid for ${sat.name}: $lat", lat in -90.0..90.0 && lat.isFinite())
            assertTrue("lon invalid for ${sat.name}: $lon", lon in -180.0..180.0 && lon.isFinite())
            assertTrue("alt invalid for ${sat.name}: $alt", alt in 200.0..40000.0 && alt.isFinite())
            val (dDown, dUp) = IssTracker.computeDopplerHz(tle, 39.9208, 32.8541, 1796817600.0, sat.downMhz, sat.upMhz)
            assertTrue(dDown.isFinite() && dUp.isFinite())
            if (sat.upMhz == 0.0) assertEquals(0.0, dUp, 0.001)
        }
    }
}
