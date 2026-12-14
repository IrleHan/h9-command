package com.h9command

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TileCacheServerTest {

    @Test
    fun normalizeSourceAllowlistsKnownLayersAndBlocksTraversal() {
        assertEquals("osm", TileCacheServer.normalizeSource("osm"))
        assertEquals("osm", TileCacheServer.normalizeSource("dark"))
        assertEquals("topo", TileCacheServer.normalizeSource("topo"))
        assertEquals("sat", TileCacheServer.normalizeSource("sat"))
        assertEquals("osm", TileCacheServer.normalizeSource("../etc"))
        assertEquals("osm", TileCacheServer.normalizeSource("unknown_src"))
    }

    @Test
    fun latLonToTileClampsCoordinatesWithinZoomGrid() {
        for (z in listOf(4, 9, 13, 15)) {
            val maxIdx = (1 shl z) - 1
            val (ax, ay) = TileCacheServer.latLonToTile(39.9208, 32.8541, z)
            assertTrue(ax in 0..maxIdx)
            assertTrue(ay in 0..maxIdx)

            val (px, py) = TileCacheServer.latLonToTile(89.9, 180.0, z)
            assertEquals(maxIdx, px)
            assertTrue(py in 0..maxIdx)

            val (sx, sy) = TileCacheServer.latLonToTile(-89.9, -180.0, z)
            assertEquals(0, sx)
            assertTrue(sy in 0..maxIdx)
            assertTrue("Mercator y must increase from North ($py) to Ankara ($ay) to South ($sy)", py < ay && ay < sy)
        }
    }
}
