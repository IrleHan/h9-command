package com.h9command

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class WebAssetsIntegrityTest {

    private fun mainRoot(): File {
        val cand = listOf(File("src/main"), File("app/src/main"))
        return cand.firstOrNull { it.isDirectory && File(it, "assets/index.html").isFile }
            ?: error("Could not locate app/src/main from ${File(".").absolutePath}")
    }

    private fun countCallArgs(text: String, openParenIdx: Int): Int {
        var depth = 0
        var inStr: Char? = null
        var esc = false
        var args = 0
        var hasToken = false
        var i = openParenIdx + 1
        while (i < text.length) {
            val c = text[i]
            if (inStr != null) {
                if (esc) esc = false
                else if (c == '\\') esc = true
                else if (c == inStr) inStr = null
            } else {
                when (c) {
                    '"', '\'', '`' -> {
                        inStr = c
                        hasToken = true
                    }
                    '(', '[', '{' -> {
                        depth++
                        hasToken = true
                    }
                    ')', ']', '}' -> {
                        if (depth == 0 && c == ')') return args + if (hasToken) 1 else 0
                        depth--
                    }
                    ',' -> if (depth == 0) {
                        args++
                        hasToken = false
                    }
                    else -> if (!c.isWhitespace()) hasToken = true
                }
            }
            i++
        }
        return -1
    }

    @Test
    fun allNativeBridgeCallsAndDomIdsAndEventsMatch() {
        val root = mainRoot()
        val assets = File(root, "assets")
        val mainKt = File(root, "java/com/h9command/MainActivity.kt").readText()

        // 1. Parse @JavascriptInterface methods + parameter counts
        val bridges = mutableMapOf<String, IntRange>()
        val bridgeRe = Regex("""@JavascriptInterface\s+fun\s+(\w+)\s*\(([^)]*)\)""", RegexOption.DOT_MATCHES_ALL)
        for (m in bridgeRe.findAll(mainKt)) {
            val name = m.groupValues[1]
            val params = m.groupValues[2].trim()
            if (params.isEmpty()) {
                bridges[name] = 0..0
            } else {
                val parts = params.split(',').map { it.trim() }.filter { it.isNotEmpty() }
                val req = parts.count { !it.contains('=') }
                bridges[name] = req..parts.size
            }
        }
        assertTrue("Expected >= 25 @JavascriptInterface methods", bridges.size >= 25)

        val jsFiles = listOf(
            "i18n.js",
            "rf_session.js",
            "spectrum_pro.js",
            "rf_tx_panel.js",
            "morse_studio.js",
            "sstv_rf_tx.js",
            "app.js",
            "tools.js",
            "tools_pro.js"
        ).map { it to File(assets, it).readText() }
        val html = File(assets, "index.html").readText()

        // 2. Every Native.fn(...) call must exist and pass valid arg count
        val nativeCallRe = Regex("""\bNative\.(\w+)\s*\(""")
        for ((fname, text) in jsFiles) {
            for (m in nativeCallRe.findAll(text)) {
                val fn = m.groupValues[1]
                val openIdx = m.range.last
                val argc = countCallArgs(text, openIdx)
                val range = bridges[fn]
                assertTrue("Missing Native.$fn called in $fname", range != null)
                assertTrue("Native.$fn arg count $argc not in $range in $fname", argc in range!!)
            }
        }

        // 3. Every emitJs("event") in MainActivity must be handled in JS
        val emitRe = Regex("""emitJs\(\s*"([^"]+)"""")
        val allJs = jsFiles.joinToString("\n") { it.second }
        val handledRe = Regex("""(?:case\s+['"]([^'"]+)['"]\s*:|type\s*===?\s*['"]([^'"]+)['"])""")
        val handled = handledRe.findAll(allJs).mapNotNull { it.groupValues[1].ifEmpty { it.groupValues[2] }.ifEmpty { null } }.toSet()
        for (m in emitRe.findAll(mainKt)) {
            val ev = m.groupValues[1]
            assertTrue("Event '$ev' emitted by Kotlin is not handled in JS", ev in handled)
        }

        // 4. Every $("id") / getElementById("id") must be defined in HTML or JS templates
        val definedIds = mutableSetOf<String>()
        val idAttrRe = Regex("""\bid=["']([^"'${'$'}{}]+)["']""")
        val propIdRe = Regex("""\.id\s*=\s*["']([^"']+)["']""")
        for (src in listOf(html) + jsFiles.map { it.second }) {
            idAttrRe.findAll(src).forEach { definedIds += it.groupValues[1] }
            propIdRe.findAll(src).forEach { definedIds += it.groupValues[1] }
        }
        val lookupRe = Regex("""(?:(?<!\w)\$\(|getElementById\()\s*["']([^"']+)["']\s*\)""")
        for ((fname, text) in jsFiles) {
            for (m in lookupRe.findAll(text)) {
                val id = m.groupValues[1]
                assertTrue("DOM id '$id' referenced in $fname is never defined", id in definedIds)
            }
        }
    }

    @Test
    fun androidUsbOtgTransportIsCompletelyRemoved() {
        val root = mainRoot()
        assertFalse(File(root, "java/com/h9command/UsbSerialTransport.kt").exists())
        assertFalse(File(root, "res/xml/device_filter.xml").exists())

        val manifest = File(root, "AndroidManifest.xml").readText()
        assertFalse(manifest.contains("USB_DEVICE_ATTACHED"))
        assertFalse(manifest.contains("android.hardware.usb.host"))

        val mainKt = File(root, "java/com/h9command/MainActivity.kt").readText()
        assertFalse(mainKt.contains("connectUsb"))
        assertFalse(mainKt.contains("UsbSerialTransport"))

        val html = File(root, "assets/index.html").readText()
        assertFalse(html.contains("btn-usb-conn"))

        val appJs = File(root, "assets/app.js").readText()
        assertFalse(appJs.contains("connectUsb"))
        assertFalse(appJs.contains("btn-usb-conn"))
    }
}
