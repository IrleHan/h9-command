package com.h9command

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : Activity() {
    companion object {
        private const val PREFS_NAME = "h9_command_prefs"
        private const val KEY_APP_STATE = "app_state_json"
        private const val KEY_ISS_TLE = "iss_cached_tle"
        private const val REQ_PERMS = 1001
        private const val REQ_MEDIA_PERMS = 1002
        private const val REQ_FILE_PICK = 1003
    }

    private lateinit var webView: WebView
    private lateinit var tileServer: TileCacheServer
    private lateinit var bleTransport: BleKissTransport
    private lateinit var simulator: SimulatorEngine
    private lateinit var issTracker: IssTracker
    private lateinit var voiceAudio: VoiceAudioEngine
    private val aprsIs = AprsIsClient()

    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile private var activeTransport = "OFFLINE" // BLE | DEMO | OFFLINE
    @Volatile private var statusText = "Offline"
    @Volatile private var webReady = false
    @Volatile private var phoneAudioOn = false
    @Volatile private var audioSq = 0
    @Volatile private var audioMask = 0
    @Volatile private var audioRxGain = 4
    @Volatile private var audioTxVol = 24
    private var pttHeld = false
    private var lastFreq10 = 14_480_000L
    private var tts: TextToSpeech? = null
    @Volatile private var ttsReady = false
    private var pendingTtsText: String? = null
    private var pendingMediaReq: PermissionRequest? = null
    private var fileUploadCb: ValueCallback<Array<Uri>>? = null
    private val satBusy = AtomicBoolean(false)
    private val solarBusy = AtomicBoolean(false)
    private val chSyncBusy = AtomicBoolean(false)
    private val chSyncCancelled = AtomicBoolean(false)

    private var phoneLat = 0.0
    private var phoneLon = 0.0
    private var phoneGpsValid = false

    private val locationListener = object : LocationListener {
        override fun onLocationChanged(loc: Location) {
            phoneLat = loc.latitude
            phoneLon = loc.longitude
            phoneGpsValid = true
            simulator.updateAnchorGps(phoneLat, phoneLon)
            issTracker.setObserver(phoneLat, phoneLon, true)
            val obj = JSONObject()
                .put("valid", true)
                .put("lat", phoneLat)
                .put("lon", phoneLon)
                .put("acc", loc.accuracy.toDouble())
                .put("provider", loc.provider ?: "gps")
                .put("ts", loc.time)
            if (loc.hasAltitude()) obj.put("alt", loc.altitude)
            if (loc.hasSpeed()) obj.put("speedKmh", (loc.speed * 3.6).toDouble())
            emitJs("phone_gps", obj)
        }

        @Deprecated("Deprecated in Java")
        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
        override fun onProviderEnabled(provider: String) {}
        override fun onProviderDisabled(provider: String) {}
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.statusBarColor = Color.parseColor("#080B10")
        window.navigationBarColor = Color.parseColor("#080B10")

        tileServer = TileCacheServer(this).apply { start() }
        simulator = SimulatorEngine(::handleH9Event)
        voiceAudio = VoiceAudioEngine { rxPct, txPct ->
            emitJs("audio_vu", JSONObject().put("rx", rxPct).put("tx", txPct))
        }
        issTracker = IssTracker(
            onTelemetry = { t ->
                val trackArr = JSONArray()
                for ((tLat, tLon) in t.track) {
                    trackArr.put(JSONArray().put(tLat).put(tLon))
                }
                val obj = JSONObject()
                    .put("active", issTracker.isActive())
                    .put("lat", t.lat)
                    .put("lon", t.lon)
                    .put("altKm", t.altKm)
                    .put("velKmh", t.velKmh)
                    .put("footprintKm", t.footprintKm)
                    .put("source", t.source)
                    .put("track", trackArr)
                if (t.look != null) {
                    obj.put("azDeg", t.look.azDeg)
                        .put("elDeg", t.look.elDeg)
                        .put("slantKm", t.look.slantKm)
                        .put("visible", t.look.elDeg >= 0.0)
                }
                emitJs("iss", obj)
            },
            onTleUpdated = { raw ->
                getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_ISS_TLE, raw)
                    .apply()
            }
        ).apply {
            val cached = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getString(KEY_ISS_TLE, "") ?: ""
            setCachedTle(cached)
        }
        bleTransport = BleKissTransport(
            this,
            onEvent = ::handleH9Event,
            onScanDevice = { name, addr, rssi, hasService ->
                emitJs(
                    "ble_device",
                    JSONObject()
                        .put("name", name)
                        .put("address", addr)
                        .put("rssi", rssi)
                        .put("h9", hasService)
                )
            },
            onState = { connected, info ->
                if (connected) {
                    simulator.stop()
                    activeTransport = "BLE"
                } else if (activeTransport == "BLE") {
                    activeTransport = "OFFLINE"
                    stopPhoneAudio()
                }
                statusText = info
                emitTransportState()
            },
            onMtuReady = { chunk ->
                if (phoneAudioOn && activeTransport == "BLE") {
                    sendCommandBytes(KissCodec.cmdAudioCfg(true, audioSq, audioMask, audioRxGain, audioTxVol, chunk))
                }
            }
        )

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#080B10"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = true
            @Suppress("DEPRECATION")
            settings.allowFileAccessFromFileURLs = true
            @Suppress("DEPRECATION")
            settings.allowUniversalAccessFromFileURLs = true
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.mediaPlaybackRequiresUserGesture = false
            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    mainHandler.post {
                        val needPerms = mutableListOf<String>()
                        if (request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE) &&
                            checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
                        ) needPerms += Manifest.permission.RECORD_AUDIO
                        if (request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE) &&
                            checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
                        ) needPerms += Manifest.permission.CAMERA
                        if (needPerms.isEmpty()) {
                            request.grant(request.resources)
                        } else {
                            pendingMediaReq?.deny()
                            pendingMediaReq = request
                            requestPermissions(needPerms.toTypedArray(), REQ_MEDIA_PERMS)
                        }
                    }
                }

                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?
                ): Boolean {
                    fileUploadCb?.onReceiveValue(null)
                    fileUploadCb = filePathCallback
                    val pick = runCatching { fileChooserParams?.createIntent() }.getOrNull()
                        ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "image/*"
                        }
                    return runCatching {
                        startActivityForResult(pick, REQ_FILE_PICK)
                        true
                    }.getOrElse {
                        fileUploadCb?.onReceiveValue(null)
                        fileUploadCb = null
                        false
                    }
                }
            }
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    webReady = true
                    emitTransportState()
                    if (phoneGpsValid) {
                        emitJs(
                            "phone_gps",
                            JSONObject().put("valid", true).put("lat", phoneLat).put("lon", phoneLon)
                        )
                    }
                }
            }
            addJavascriptInterface(H9Bridge(), "H9Native")
        }
        setContentView(webView)

        requestRuntimePermissions()
        startPhoneLocation()

        webView.loadUrl("file:///android_asset/index.html")
    }

    private fun requiredPermissions(): List<String> {
        val perms = mutableListOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION
        )
        if (Build.VERSION.SDK_INT >= 31) {
            perms += Manifest.permission.BLUETOOTH_SCAN
            perms += Manifest.permission.BLUETOOTH_CONNECT
        }
        perms += Manifest.permission.RECORD_AUDIO
        perms += Manifest.permission.CAMERA
        return perms.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
    }

    private fun requestRuntimePermissions() {
        val missing = requiredPermissions()
        if (missing.isNotEmpty()) {
            requestPermissions(missing.toTypedArray(), REQ_PERMS)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_PERMS) {
            startPhoneLocation()
        } else if (requestCode == REQ_MEDIA_PERMS) {
            pendingMediaReq?.let { req ->
                val grantedRes = req.resources.filter { res ->
                    when (res) {
                        PermissionRequest.RESOURCE_AUDIO_CAPTURE ->
                            checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                        PermissionRequest.RESOURCE_VIDEO_CAPTURE ->
                            checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                        else -> false
                    }
                }.toTypedArray()
                if (grantedRes.isNotEmpty()) req.grant(grantedRes) else req.deny()
                pendingMediaReq = null
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_FILE_PICK) {
            val res = WebChromeClient.FileChooserParams.parseResult(resultCode, data)
            fileUploadCb?.onReceiveValue(res)
            fileUploadCb = null
        }
    }

    @SuppressLint("MissingPermission")
    private fun startPhoneLocation() {
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED &&
            checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED
        ) return
        val lm = getSystemService(Context.LOCATION_SERVICE) as LocationManager
        runCatching {
            val last = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER)
                ?: lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
            if (last != null) locationListener.onLocationChanged(last)
            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 2500L, 5f, locationListener, Looper.getMainLooper())
            }
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 5000L, 25f, locationListener, Looper.getMainLooper())
            }
        }
    }

    private fun sendCommandBytes(bytes: ByteArray) {
        when (activeTransport) {
            "BLE" -> bleTransport.sendRaw(bytes)
            "DEMO" -> simulator.handleCommand(bytes)
        }
    }

    private fun sendAudioBytes(bytes: ByteArray) {
        when (activeTransport) {
            "BLE" -> bleTransport.sendAudioRaw(bytes)
            "DEMO" -> simulator.handleCommand(bytes)
        }
    }

    private fun stopPhoneAudio() {
        phoneAudioOn = false
        if (::voiceAudio.isInitialized) voiceAudio.shutdown()
    }

    private fun handleH9Event(ev: KissCodec.H9Event) {
        when (ev) {
            is KissCodec.H9Event.StatusEvent -> {
                lastFreq10 = ev.freq10
                pttHeld = ev.txOn
                emitJs(
                    "status",
                    JSONObject()
                        .put("mode", ev.mode)
                        .put("freq10", ev.freq10)
                        .put("am", ev.am)
                        .put("spk", ev.spk)
                        .put("rssiDb", ev.rssiDb)
                        .put("noise", ev.noise)
                        .put("toneRaw", ev.toneRaw)
                        .put("toneLabel", ev.toneLabel)
                        .put("txOn", ev.txOn)
                        .put("xport", ev.xport)
                )
            }
            is KissCodec.H9Event.SpecChunkEvent -> {
                val arr = JSONArray()
                for (b in ev.binsDb) arr.put(b)
                emitJs(
                    "spec_chunk",
                    JSONObject()
                        .put("offset", ev.offset)
                        .put("total", ev.total)
                        .put("start10", ev.start10)
                        .put("step10", ev.step10)
                        .put("bins", arr)
                )
            }
            is KissCodec.H9Event.GpsNmeaEvent -> {
                val obj = JSONObject().put("sentence", ev.sentence)
                if (ev.fix != null) {
                    obj.put("valid", ev.fix.valid)
                        .put("lat", ev.fix.lat)
                        .put("lon", ev.fix.lon)
                        .put("sats", ev.fix.sats)
                    if (ev.fix.valid && !phoneGpsValid) {
                        issTracker.setObserver(ev.fix.lat, ev.fix.lon, true)
                    }
                } else {
                    obj.put("valid", false)
                }
                emitJs("radio_gps", obj)
            }
            is KissCodec.H9Event.CatchHitEvent -> {
                emitJs(
                    "catch_hit",
                    JSONObject()
                        .put("freq10", ev.freq10)
                        .put("toneRaw", ev.toneRaw)
                        .put("toneLabel", ev.toneLabel)
                        .put("rssiDb", ev.rssiDb)
                )
            }
            is KissCodec.H9Event.TxAckEvent -> {
                if (ev.code == 3 || !ev.ok) {
                    pttHeld = false
                    voiceAudio.stopTx()
                    if (phoneAudioOn) voiceAudio.resumeRx()
                }
                emitJs("tx_ack", JSONObject().put("ok", ev.ok).put("code", ev.code))
            }
            is KissCodec.H9Event.AudioRxEvent -> {
                if (phoneAudioOn) voiceAudio.feedRxFrame(ev.rawFrame)
            }
            is KissCodec.H9Event.AudioStatEvent -> {
                emitJs(
                    "audio_stat",
                    JSONObject()
                        .put("flags", ev.flags)
                        .put("enabled", ev.enabled)
                        .put("adcActive", ev.adcActive)
                        .put("txDacActive", ev.txDacActive)
                        .put("squelchOpen", ev.squelchOpen)
                        .put("adcErr", ev.adcErr)
                        .put("adcMask", ev.adcMask)
                        .put("peakPct", ev.peakPct)
                        .put("bkMicLevel", ev.bkMicLevel)
                )
            }
            is KissCodec.H9Event.AprsFrameEvent -> {
                val p = ev.packet ?: return
                emitAprsPacket(p, "RF")
            }
            is KissCodec.H9Event.ChannelDataEvent -> {
                val ch = ev.channel
                emitJs(
                    "radio_channel",
                    JSONObject()
                        .put("number", ch.number)
                        .put("name", ch.name)
                        .put("rxFreq10", ch.rxFreq10)
                        .put("txFreq10", ch.txFreq10)
                        .put("rxToneRaw", ch.rxToneRaw)
                        .put("txToneRaw", ch.txToneRaw)
                        .put("rxToneLabel", ch.rxToneLabel)
                        .put("txToneLabel", ch.txToneLabel)
                        .put("am", ch.am)
                        .put("narrow", ch.narrow)
                        .put("power", ch.power)
                )
            }
            is KissCodec.H9Event.UnknownEvent -> Unit
        }
    }

    private fun emitAprsPacket(p: KissCodec.AprsPacket, source: String) {
        val obj = JSONObject()
            .put("source", source)
            .put("src", p.src)
            .put("dest", p.dest)
            .put("path", p.path)
            .put("kind", p.kind)
            .put("symTable", p.symbolTable.toString())
            .put("symCode", p.symbolCode.toString())
            .put("text", p.text)
            .put("raw", p.rawTnc2)
        if (p.lat != null && p.lon != null) {
            obj.put("lat", p.lat).put("lon", p.lon)
        }
        if (p.addressee != null) obj.put("addressee", p.addressee)
        if (p.msgId != null) obj.put("msgId", p.msgId)
        if (p.ackForId != null) obj.put("ackForId", p.ackForId)
        if (p.rejForId != null) obj.put("rejForId", p.rejForId)
        if (p.wxTempC != null) obj.put("wxTempC", p.wxTempC)
        if (p.wxWindKmh != null) obj.put("wxWindKmh", p.wxWindKmh)
        if (p.wxHumidity != null) obj.put("wxHumidity", p.wxHumidity)
        if (p.wxPressureHpa != null) obj.put("wxPressureHpa", p.wxPressureHpa)
        emitJs("aprs", obj)
    }

    private fun emitTransportState() {
        emitJs(
            "transport",
            JSONObject()
                .put("transport", activeTransport)
                .put("status", statusText)
        )
    }

    private fun emitJs(type: String, payload: JSONObject) {
        if (!webReady) return
        val wrapper = JSONObject().put("type", type).put("data", payload).toString()
            .replace("\u2028", "\\u2028")
            .replace("\u2029", "\\u2029")
        mainHandler.post {
            if (!webReady || isDestroyed || isFinishing) return@post
            webView.evaluateJavascript("window.H9 && window.H9.onEvent($wrapper);", null)
        }
    }

    override fun onDestroy() {
        webReady = false
        runCatching { pendingMediaReq?.deny() }
        pendingMediaReq = null
        runCatching { fileUploadCb?.onReceiveValue(null) }
        fileUploadCb = null
        mainHandler.removeCallbacksAndMessages(null)
        if (pttHeld) {
            runCatching { sendCommandBytes(KissCodec.cmdVoicePtt(false, lastFreq10)) }
        }
        runCatching {
            val lm = getSystemService(Context.LOCATION_SERVICE) as LocationManager
            lm.removeUpdates(locationListener)
        }
        bleTransport.disconnect()
        simulator.shutdown()
        chSyncCancelled.set(true)
        stopPhoneAudio()
        issTracker.shutdown()
        aprsIs.shutdown()
        tileServer.stop()
        runCatching {
            tts?.stop()
            tts?.shutdown()
        }
        webView.destroy()
        super.onDestroy()
    }

    inner class H9Bridge {
        @JavascriptInterface
        fun getInitConfig(): String {
            val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val savedJson = prefs.getString(KEY_APP_STATE, "") ?: ""
            return JSONObject()
                .put("tileBaseUrl", "http://127.0.0.1:${tileServer.port}")
                .put("transport", activeTransport)
                .put("status", statusText)
                .put("savedState", savedJson)
                .toString()
        }

        @JavascriptInterface
        fun saveStateJson(json: String) {
            getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_APP_STATE, json)
                .apply()
        }

        @JavascriptInterface
        fun startBleScan(): Boolean {
            val missingBt = if (Build.VERSION.SDK_INT >= 31) {
                listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
            } else {
                listOf(Manifest.permission.ACCESS_FINE_LOCATION)
            }.any { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
            if (missingBt) {
                mainHandler.post { requestRuntimePermissions() }
                return false
            }
            return bleTransport.startScan()
        }

        @JavascriptInterface
        fun connectBle(address: String) {
            mainHandler.post { bleTransport.connect(address) }
        }

        @JavascriptInterface
        fun startDemo() {
            stopPhoneAudio()
            bleTransport.disconnect()
            activeTransport = "DEMO"
            statusText = "Demo Simulator Active (144.800)"
            if (phoneGpsValid) simulator.updateAnchorGps(phoneLat, phoneLon)
            simulator.start()
            emitTransportState()
        }

        @JavascriptInterface
        fun disconnect() {
            chSyncCancelled.set(true)
            if (pttHeld) sendCommandBytes(KissCodec.cmdVoicePtt(false, lastFreq10))
            stopPhoneAudio()
            bleTransport.disconnect()
            simulator.stop()
            activeTransport = "OFFLINE"
            statusText = "Offline"
            emitTransportState()
        }

        @JavascriptInterface
        fun tune(freq10: Long, am: Boolean, spk: Boolean) {
            lastFreq10 = KissCodec.clampRx(freq10)
            sendCommandBytes(KissCodec.cmdTune(lastFreq10, am, spk))
        }

        @JavascriptInterface
        fun specStart(start10: Long, step10: Long, bins: Int, am: Boolean) {
            sendCommandBytes(KissCodec.cmdSpecStart(start10, step10, bins, am))
        }

        @JavascriptInterface
        fun specStop() {
            sendCommandBytes(KissCodec.cmdSpecStop())
        }

        @JavascriptInterface
        fun aprsMode(freq10: Long, spk: Boolean) {
            lastFreq10 = KissCodec.clampRx(freq10)
            sendCommandBytes(KissCodec.cmdAprsMode(lastFreq10, spk))
        }

        @JavascriptInterface
        fun catchStart(band: Int) {
            sendCommandBytes(KissCodec.cmdCatchStart(band))
        }

        @JavascriptInterface
        fun setAudio(spk: Boolean) {
            sendCommandBytes(KissCodec.cmdSetAudio(spk))
        }

        @JavascriptInterface
        fun setPhoneAudio(enable: Boolean, squelchDb: Int, adcMask: Int, rxGain: Int, txVol: Int): Boolean {
            audioSq = squelchDb.coerceIn(0, 255)
            audioMask = KissCodec.sanitizeAdcMask(adcMask)
            audioRxGain = rxGain.coerceIn(0, 14)
            audioTxVol = txVol.coerceIn(0, 30)
            if (enable) {
                if (activeTransport == "OFFLINE") return false
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    mainHandler.post {
                        requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_PERMS)
                    }
                }
                if (!voiceAudio.startRx()) return false
                phoneAudioOn = true
                val chunk = if (activeTransport == "BLE") bleTransport.negotiatedChunkSize() else 180
                sendCommandBytes(KissCodec.cmdAudioCfg(true, audioSq, audioMask, audioRxGain, audioTxVol, chunk))
                return true
            } else {
                stopPhoneAudio()
                val chunk = if (activeTransport == "BLE") bleTransport.negotiatedChunkSize() else 180
                sendCommandBytes(KissCodec.cmdAudioCfg(false, audioSq, audioMask, audioRxGain, audioTxVol, chunk))
                return true
            }
        }

        @JavascriptInterface
        fun voicePtt(on: Boolean, freq10: Long): Boolean {
            val f = if (freq10 > 0L) freq10 else lastFreq10
            if (on && !KissCodec.isTxBandAllowed(f)) return false
            if (on && activeTransport == "OFFLINE") return false
            pttHeld = on
            if (on) {
                if (phoneAudioOn) voiceAudio.pauseRx()
                sendCommandBytes(KissCodec.cmdVoicePtt(true, f))
                if (phoneAudioOn) {
                    voiceAudio.startTx { frame -> sendAudioBytes(KissCodec.cmdAudioTx(frame)) }
                }
            } else {
                voiceAudio.stopTx()
                sendCommandBytes(KissCodec.cmdVoicePtt(false, f))
                if (phoneAudioOn) voiceAudio.resumeRx()
            }
            return true
        }

        @JavascriptInterface
        fun rfCfg(txFreq10: Long, rxToneRaw: Int, txToneRaw: Int, narrow: Boolean, power: Int) {
            sendCommandBytes(KissCodec.cmdRfCfg(txFreq10, rxToneRaw, txToneRaw, narrow, power))
        }

        @JavascriptInterface
        fun syncRadioChannels(): Boolean {
            if (activeTransport == "OFFLINE") return false
            if (!chSyncBusy.compareAndSet(false, true)) return false
            chSyncCancelled.set(false)
            Thread({
                try {
                    var start = 1
                    while (start <= 199 && !chSyncCancelled.get() && activeTransport != "OFFLINE") {
                        val cnt = minOf(8, 200 - start)
                        emitJs(
                            "ch_sync_state",
                            JSONObject().put("running", true).put("progress", start).put("total", 199)
                        )
                        sendCommandBytes(KissCodec.cmdChRead(start, cnt))
                        start += 8
                        Thread.sleep(if (activeTransport == "DEMO") 8L else 70L)
                    }
                } catch (_: InterruptedException) {
                } finally {
                    chSyncBusy.set(false)
                    emitJs(
                        "ch_sync_state",
                        JSONObject().put("running", false).put("progress", 199).put("total", 199)
                    )
                }
            }, "H9-ChSync").start()
            return true
        }

        private fun dispatchAprs(
            route: String,
            freq10: Long,
            src: String,
            path: String,
            info: String,
            isHost: String,
            isPort: Int,
            passcode: String
        ): String {
            val doRf = route == "RF" || route == "BOTH"
            val doNet = route == "NET" || route == "BOTH"
            var rfSent = false
            var rfErr = ""

            if (doRf) {
                when {
                    activeTransport == "OFFLINE" -> rfErr = "Radio offline"
                    !KissCodec.isTxBandAllowed(freq10) -> rfErr = "TX blocked outside 144-148 / 430-440 MHz"
                    else -> {
                        val ax = KissCodec.encodeAx25(src, "APH901", path, info)
                        if (ax == null) {
                            rfErr = "Invalid callsign/path/info"
                        } else {
                            lastFreq10 = freq10
                            sendCommandBytes(KissCodec.cmdAprsMode(freq10, false))
                            sendCommandBytes(KissCodec.kissEncode(KissCodec.CMD_DATA, ax))
                            rfSent = true
                        }
                    }
                }
                if (!rfSent && route == "RF") {
                    return JSONObject().put("ok", false).put("error", rfErr).toString()
                }
            }

            if (doNet) {
                val netLine = AprsIsClient.buildDirectPacket(src, info)
                aprsIs.uploadPacket(isHost, isPort, src, passcode, netLine) { ok, msg ->
                    emitJs(
                        "aprs_is_result",
                        JSONObject().put("ok", ok).put("msg", msg).put("packetId", "")
                    )
                }
            }

            return JSONObject()
                .put("ok", rfSent || doNet)
                .put("rfSent", rfSent)
                .put("netQueued", doNet)
                .put("rfErr", rfErr)
                .put("tnc2", "$src>APH901:$info")
                .toString()
        }

        @JavascriptInterface
        fun sendAprsPosition(
            freq10: Long,
            src: String,
            path: String,
            lat: Double,
            lon: Double,
            symTable: String,
            symCode: String,
            comment: String,
            route: String,
            isHost: String,
            isPort: Int,
            passcode: String
        ): String {
            val st = symTable.firstOrNull() ?: '/'
            val sc = symCode.firstOrNull() ?: '>'
            val info = KissCodec.formatAprsPosition(lat, lon, st, sc, comment)
            return dispatchAprs(route, freq10, src, path, info, isHost, isPort, passcode)
        }

        @JavascriptInterface
        fun sendAprsMessage(
            freq10: Long,
            src: String,
            path: String,
            toCall: String,
            text: String,
            msgId: String,
            route: String,
            isHost: String,
            isPort: Int,
            passcode: String
        ): String {
            val info = KissCodec.formatAprsMessage(toCall, text, msgId.ifBlank { null })
            return dispatchAprs(route, freq10, src, path, info, isHost, isPort, passcode)
        }

        @JavascriptInterface
        fun sendAprsStatus(
            freq10: Long,
            src: String,
            path: String,
            text: String,
            route: String,
            isHost: String,
            isPort: Int,
            passcode: String
        ): String {
            if (text.isBlank()) return JSONObject().put("ok", false).put("error", "Empty status text").toString()
            val info = KissCodec.formatAprsStatus(text)
            return dispatchAprs(route, freq10, src, path, info, isHost, isPort, passcode)
        }

        @JavascriptInterface
        fun refreshTransport() {
            emitTransportState()
        }

        @JavascriptInterface
        fun speakText(text: String) {
            if (text.isBlank()) return
            mainHandler.post {
                if (tts == null) {
                    pendingTtsText = text
                    tts = TextToSpeech(this@MainActivity) { st ->
                        if (st == TextToSpeech.SUCCESS) {
                            runCatching { tts?.language = Locale.getDefault() }
                            ttsReady = true
                            val toSpeak = pendingTtsText
                            pendingTtsText = null
                            if (!toSpeak.isNullOrBlank()) {
                                tts?.speak(toSpeak, TextToSpeech.QUEUE_ADD, null, "h9_tts")
                            }
                        }
                    }
                } else if (ttsReady) {
                    tts?.speak(text, TextToSpeech.QUEUE_ADD, null, "h9_tts")
                } else {
                    pendingTtsText = text
                }
            }
        }

        @JavascriptInterface
        fun uploadPacketToAprsIs(
            packetId: String,
            rawTnc2: String,
            gateCall: String,
            passcode: String,
            host: String,
            port: Int
        ) {
            val gated = AprsIsClient.buildIGatePacket(rawTnc2, gateCall)
            if (gated == null) {
                emitJs(
                    "aprs_is_result",
                    JSONObject()
                        .put("ok", false)
                        .put("msg", "Packet blocked (TCPIP/NOGATE/RFONLY or invalid)")
                        .put("packetId", packetId)
                )
                return
            }
            aprsIs.uploadPacket(host, port, gateCall, passcode, gated) { ok, msg ->
                emitJs(
                    "aprs_is_result",
                    JSONObject().put("ok", ok).put("msg", msg).put("packetId", packetId)
                )
            }
        }

        @JavascriptInterface
        fun calcAprsPasscode(callsign: String): Int = AprsIsClient.computePasscode(callsign)

        @JavascriptInterface
        fun startAprsIsRx(
            host: String,
            port: Int,
            callsign: String,
            passcode: String,
            lat: Double,
            lon: Double,
            radiusKm: Int
        ) {
            aprsIs.startStream(
                host = host,
                port = port,
                callsign = callsign,
                passcode = passcode,
                lat = lat,
                lon = lon,
                radiusKm = radiusKm,
                onPacket = { pkt -> emitAprsPacket(pkt, "IS") },
                onState = { connected, status, count ->
                    emitJs(
                        "aprs_is_rx_state",
                        JSONObject()
                            .put("connected", connected)
                            .put("status", status)
                            .put("count", count)
                    )
                }
            )
        }

        @JavascriptInterface
        fun stopAprsIsRx() {
            aprsIs.stopStream()
        }

        @JavascriptInterface
        fun startIssTrack() {
            issTracker.start()
        }

        @JavascriptInterface
        fun stopIssTrack() {
            issTracker.stop()
            emitJs("iss", JSONObject().put("active", false))
        }

        @JavascriptInterface
        fun getTileCacheStats(): String {
            val st = tileServer.getStats()
            return JSONObject().put("files", st.files).put("bytes", st.bytes).toString()
        }

        @JavascriptInterface
        fun clearTileCache(): String {
            val st = tileServer.clearCache()
            return JSONObject().put("files", st.files).put("bytes", st.bytes).toString()
        }

        @JavascriptInterface
        fun requestPermissionsNow() {
            mainHandler.post { requestRuntimePermissions() }
        }

        @JavascriptInterface
        fun prefetchMapRegion(layer: String, lat: Double, lon: Double, radiusKm: Double, minZ: Int, maxZ: Int) {
            tileServer.prefetchRegion(layer, lat, lon, radiusKm, minZ, maxZ) { done, total, downloaded, finished ->
                emitJs(
                    "tile_prefetch",
                    JSONObject()
                        .put("done", done)
                        .put("total", total)
                        .put("downloaded", downloaded)
                        .put("finished", finished)
                )
            }
        }

        @JavascriptInterface
        fun cancelMapPrefetch() {
            tileServer.cancelPrefetch()
        }

        @JavascriptInterface
        fun loadSatPasses(lat: Double, lon: Double, refreshOnline: Boolean) {
            if (!satBusy.compareAndSet(false, true)) return
            Thread({
                try {
                    val jsonArr = runCatching { issTracker.computeSatellitesJson(lat, lon, refreshOnline) }.getOrDefault("[]")
                    emitJs("sat_passes", JSONObject().put("items", JSONArray(jsonArr)))
                } finally {
                    satBusy.set(false)
                }
            }, "H9-SatPasses").start()
        }

        @JavascriptInterface
        fun fetchSolarWeather() {
            if (!solarBusy.compareAndSet(false, true)) return
            Thread({
                try {
                    val kpJson = fetchHttpText("https://services.swpc.noaa.gov/json/planetary_k_index_1m.json")
                    val sfiJson = fetchHttpText("https://services.swpc.noaa.gov/json/f107_cm_flux.json")
                    var kp = -1.0
                    var obsTime = ""
                    var sfi = -1.0
                    runCatching {
                        if (!kpJson.isNullOrBlank()) {
                            val arr = JSONArray(kpJson)
                            if (arr.length() > 0) {
                                val last = arr.getJSONObject(arr.length() - 1)
                                kp = last.optDouble("kp_index", last.optDouble("estimated_kp", -1.0))
                                obsTime = last.optString("time_tag", "")
                            }
                        }
                    }
                    runCatching {
                        if (!sfiJson.isNullOrBlank()) {
                            val arr = JSONArray(sfiJson)
                            if (arr.length() > 0) {
                                val last = arr.getJSONObject(arr.length() - 1)
                                sfi = last.optDouble("flux", -1.0)
                            }
                        }
                    }
                    emitJs(
                        "solar_weather",
                        JSONObject()
                            .put("ok", kp >= 0.0 || sfi >= 0.0)
                            .put("kp", kp)
                            .put("sfi", sfi)
                            .put("obsTime", obsTime)
                    )
                } finally {
                    solarBusy.set(false)
                }
            }, "H9-Solar").start()
        }

        private fun fetchHttpText(urlStr: String): String? = runCatching {
            val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                connectTimeout = 5000
                readTimeout = 6000
                setRequestProperty("User-Agent", "H9Command/1.5.0")
            }
            try {
                if (conn.responseCode == 200) conn.inputStream.bufferedReader().use { it.readText() } else null
            } finally {
                conn.disconnect()
            }
        }.getOrNull()
    }
}
