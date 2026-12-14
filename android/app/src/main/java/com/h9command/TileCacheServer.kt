package com.h9command

import android.content.Context
import java.io.BufferedInputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.tan

class TileCacheServer(context: Context) {
    private val cacheRoot = File(context.filesDir, "tile_cache").apply { mkdirs() }
    private val pool = Executors.newFixedThreadPool(8)
    private val running = AtomicBoolean(false)
    private val prefetchCancelled = AtomicBoolean(false)
    private val prefetching = AtomicBoolean(false)
    private var serverSocket: ServerSocket? = null
    var port: Int = 0
        private set

    companion object {
        internal fun normalizeSource(src: String): String = when (src) {
            "topo" -> "topo"
            "sat" -> "sat"
            else -> "osm"
        }

        internal fun latLonToTile(lat: Double, lon: Double, z: Int): Pair<Int, Int> {
            val n = 1 shl z
            val cLat = lat.coerceIn(-85.0, 85.0)
            val x = (((lon + 180.0) / 360.0) * n).toInt().coerceIn(0, n - 1)
            val r = Math.toRadians(cLat)
            val y = ((1.0 - ln(tan(r) + 1.0 / cos(r)) / PI) / 2.0 * n).toInt().coerceIn(0, n - 1)
            return x to y
        }
    }

    data class CacheStats(val files: Int, val bytes: Long)

    fun start() {
        if (running.getAndSet(true)) return
        // Clean legacy CARTO basemap cache so old API-key nag PNGs are purged
        runCatching { File(cacheRoot, "carto_dark").deleteRecursively() }
        val ss = ServerSocket(0, 48, InetAddress.getByName("127.0.0.1"))
        serverSocket = ss
        port = ss.localPort
        Thread({
            while (running.get()) {
                val client = try {
                    ss.accept()
                } catch (_: Throwable) {
                    if (!running.get()) break
                    continue
                }
                runCatching {
                    pool.execute {
                        try {
                            handleClient(client)
                        } catch (_: Throwable) {
                            runCatching { client.close() }
                        }
                    }
                }.onFailure {
                    runCatching { client.close() }
                }
            }
        }, "H9-TileServer").apply { isDaemon = true; start() }
    }

    fun stop() {
        running.set(false)
        runCatching { serverSocket?.close() }
        serverSocket = null
        pool.shutdownNow()
    }

    fun getStats(): CacheStats {
        var count = 0
        var total = 0L
        cacheRoot.walkTopDown().forEach { f ->
            if (f.isFile) {
                count++
                total += f.length()
            }
        }
        return CacheStats(count, total)
    }

    fun clearCache(): CacheStats {
        cacheRoot.listFiles()?.forEach { it.deleteRecursively() }
        return CacheStats(0, 0L)
    }

    fun cancelPrefetch() {
        prefetchCancelled.set(true)
    }

    fun prefetchRegion(
        layer: String,
        lat: Double,
        lon: Double,
        radiusKm: Double,
        minZoom: Int,
        maxZoom: Int,
        onProgress: (done: Int, total: Int, downloaded: Int, finished: Boolean) -> Unit
    ) {
        if (prefetching.getAndSet(true)) return
        prefetchCancelled.set(false)
        Thread({
            try {
                val cacheSrc = normalizeSource(layer)
                val ext = if (cacheSrc == "sat") "jpg" else "png"
                val srcDir = File(cacheRoot, cacheSrc).apply { mkdirs() }
                val coords = ArrayList<Triple<Int, Int, Int>>()
                val latDeg = radiusKm / 111.32
                val lonDeg = radiusKm / (111.32 * cos(Math.toRadians(lat)).coerceAtLeast(0.2))
                val zMin = minZoom.coerceIn(4, 15)
                val zMax = maxZoom.coerceIn(zMin, 15)
                for (z in zMin..zMax) {
                    val (x1, y1) = latLonToTile(lat + latDeg, lon - lonDeg, z)
                    val (x2, y2) = latLonToTile(lat - latDeg, lon + lonDeg, z)
                    for (x in minOf(x1, x2)..maxOf(x1, x2)) {
                        for (y in minOf(y1, y2)..maxOf(y1, y2)) {
                            if (coords.size < 400) coords += Triple(z, x, y)
                        }
                    }
                }
                val total = coords.size
                var done = 0
                var downloaded = 0
                onProgress(0, total, 0, false)
                for ((z, x, y) in coords) {
                    if (prefetchCancelled.get() || !running.get()) break
                    val f = File(srcDir, "${z}_${x}_${y}.$ext")
                    if (!f.isFile || f.length() == 0L) {
                        val url = when (cacheSrc) {
                            "topo" -> "https://tile.opentopomap.org/$z/$x/$y.png"
                            "sat" -> "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/$z/$y/$x"
                            else -> "https://tile.openstreetmap.org/$z/$x/$y.png"
                        }
                        val bytes = fetchUpstream(url)
                        if (bytes != null && bytes.size > 64) {
                            val tmp = File(srcDir, "${z}_${x}_${y}.tmp")
                            runCatching {
                                tmp.writeBytes(bytes)
                                tmp.renameTo(f)
                            }
                            downloaded++
                        }
                    }
                    done++
                    if (done % 10 == 0 || done == total) {
                        onProgress(done, total, downloaded, false)
                    }
                }
                onProgress(done, total, downloaded, true)
            } finally {
                prefetching.set(false)
            }
        }, "H9-TilePrefetch").start()
    }

    private fun handleClient(socket: Socket) {
        socket.use { s ->
            s.soTimeout = 6000
            val inp = BufferedInputStream(s.getInputStream())
            val out = s.getOutputStream()
            val reqLine = readLine(inp) ?: return
            // Consume headers cleanly
            while (true) {
                val h = readLine(inp) ?: break
                if (h.isEmpty()) break
            }
            val parts = reqLine.split(' ')
            if (parts.size < 2 || parts[0] != "GET") {
                sendEmpty(out, 405, "Method Not Allowed")
                return
            }
            val path = parts[1].substringBefore('?')
            val match = Regex("""^/tiles/([a-z0-9_]+)/(\d+)/(\d+)/(\d+)\.png$""").matchEntire(path)
            if (match == null) {
                sendEmpty(out, 404, "Not Found")
                return
            }
            val (src, zStr, xStr, yStr) = match.destructured
            val z = zStr.toIntOrNull() ?: 0
            val x = xStr.toIntOrNull() ?: 0
            val y = yStr.toIntOrNull() ?: 0
            if (z !in 0..19) {
                sendEmpty(out, 400, "Bad Zoom")
                return
            }

            val cacheSrc = normalizeSource(src)
            val ext = if (cacheSrc == "sat") "jpg" else "png"
            val mime = if (cacheSrc == "sat") "image/jpeg" else "image/png"
            val srcDir = File(cacheRoot, cacheSrc).apply { mkdirs() }
            val tileFile = File(srcDir, "${z}_${x}_${y}.$ext")
            if (tileFile.isFile && tileFile.length() > 0L) {
                sendTile(out, mime, tileFile.readBytes())
                return
            }

            val upstreamUrl = when (cacheSrc) {
                "topo" -> "https://tile.opentopomap.org/$z/$x/$y.png"
                "sat" -> "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/$z/$y/$x"
                else -> "https://tile.openstreetmap.org/$z/$x/$y.png"
            }

            val bytes = fetchUpstream(upstreamUrl)
            if (bytes != null && bytes.size > 64) {
                val tmp = File(srcDir, "${z}_${x}_${y}.tmp")
                runCatching {
                    tmp.writeBytes(bytes)
                    tmp.renameTo(tileFile)
                }
                sendTile(out, mime, bytes)
            } else {
                sendEmpty(out, 204, "No Content")
            }
        }
    }

    private fun fetchUpstream(urlStr: String): ByteArray? = runCatching {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            connectTimeout = 4500
            readTimeout = 5500
            setRequestProperty("User-Agent", "H9Command/1.0 (TD-H9 Amateur Radio APRS App)")
        }
        try {
            if (conn.responseCode == 200) conn.inputStream.readBytes() else null
        } finally {
            conn.disconnect()
        }
    }.getOrNull()

    private fun readLine(inp: InputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val c = inp.read()
            if (c < 0) return if (sb.isEmpty()) null else sb.toString()
            if (c == '\n'.code) break
            if (c != '\r'.code) sb.append(c.toChar())
        }
        return sb.toString()
    }

    private fun sendTile(out: OutputStream, mime: String, bytes: ByteArray) {
        val hdr = "HTTP/1.1 200 OK\r\n" +
            "Content-Type: $mime\r\n" +
            "Content-Length: ${bytes.size}\r\n" +
            "Access-Control-Allow-Origin: *\r\n" +
            "Cache-Control: max-age=2592000\r\n" +
            "Connection: close\r\n\r\n"
        runCatching {
            out.write(hdr.toByteArray(Charsets.US_ASCII))
            out.write(bytes)
            out.flush()
        }
    }

    private fun sendEmpty(out: OutputStream, code: Int, msg: String) {
        val hdr = "HTTP/1.1 $code $msg\r\n" +
            "Content-Length: 0\r\n" +
            "Access-Control-Allow-Origin: *\r\n" +
            "Connection: close\r\n\r\n"
        runCatching {
            out.write(hdr.toByteArray(Charsets.US_ASCII))
            out.flush()
        }
    }
}
