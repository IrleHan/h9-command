package com.h9command

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ContentValues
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
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.speech.tts.TextToSpeech
import android.util.Base64
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.PI
import kotlin.math.sin

class MainActivity : Activity() {
    companion object {
        private const val PREFS_NAME = "h9_command_prefs"
        private const val KEY_APP_STATE = "app_state_json"
        private const val KEY_ISS_TLE = "iss_cached_tle"
        private const val KEY_TX_REGION2 = "tx_region2"
        private const val KEY_VOL_PTT = "vol_ptt"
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
    private lateinit var digitalTx: DigitalTxEngine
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
    @Volatile private var txRegion2 = false
    @Volatile private var volPttEnabled = false
    @Volatile private var volPttDown = false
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
    private val toneBurstBusy = AtomicBoolean(false)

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

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        txRegion2 = prefs.getBoolean(KEY_TX_REGION2, false)
        volPttEnabled = prefs.getBoolean(KEY_VOL_PTT, false)
        tileServer = TileCacheServer(this).apply { start() }
        simulator = SimulatorEngine(::handleH9Event).apply { txRegion2 = this@MainActivity.txRegion2 }
        voiceAudio = VoiceAudioEngine { rxPct, txPct ->
            emitJs("audio_vu", JSONObject().put("rx", rxPct).put("tx", txPct))
        }
        digitalTx = DigitalTxEngine(
            sendKissFrame = ::sendCommandBytes,
            sendAudioFrame = ::sendAudioFrameBool,
            pauseVoiceRx = { if (phoneAudioOn) voiceAudio.pauseRx() },
            resumeVoiceRx = { if (phoneAudioOn) voiceAudio.resumeRx() },
            onStatusEvent = { st, kind, progress, elapsedSec, totalSec, msg ->
                if (st == "idle" || st == "error" || st == "stopped") {
                    pttHeld = false
                    updateKeepScreenOn()
                }
                emitJs(
                    "digital_tx",
                    JSONObject()
                        .put("state", st)
                        .put("kind", kind)
                        .put("progress", progress)
                        .put("elapsedSec", elapsedSec)
                        .put("totalSec", totalSec)
                        .put("message", msg)
                )
            }
        )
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
                    bleTransport.sendRaw(KissCodec.buildSetRegion(txRegion2))
                    RadioSessionService.start(this, info)
                } else if (activeTransport == "BLE") {
                    activeTransport = "OFFLINE"
                    pttHeld = false
                    volPttDown = false
                    digitalTx.stop()
                    voiceAudio.stopTx()
                    stopPhoneAudio()
                    RadioSessionService.stop(this)
                }
                statusText = info
                updateKeepScreenOn()
                emitTransportState()
            },
            onMtuReady = { chunk ->
                digitalTx.configureAudio(audioSq, audioRxGain, audioTxVol, chunk)
                if (activeTransport == "BLE") {
                    sendCommandBytes(KissCodec.cmdAudioCfg(phoneAudioOn, audioSq, audioMask, audioRxGain, audioTxVol, chunk))
                }
            }
        )

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#080B10"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = true
            @Suppress("DEPRECATION")
            settings.allowFileAccessFromFileURLs = false
            @Suppress("DEPRECATION")
            settings.allowUniversalAccessFromFileURLs = false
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

    private fun sendAudioFrameBool(bytes: ByteArray): Boolean {
        if (activeTransport == "OFFLINE") return false
        sendAudioBytes(bytes)
        return true
    }

    private fun updateKeepScreenOn() {
        val digActive = ::digitalTx.isInitialized &&
            (digitalTx.state == DigitalTxEngine.State.TX || digitalTx.state == DigitalTxEngine.State.PAUSED)
        val keep = activeTransport == "BLE" || phoneAudioOn || pttHeld || digActive
        mainHandler.post {
            if (isDestroyed || isFinishing) return@post
            if (keep) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    private fun stopPhoneAudio() {
        phoneAudioOn = false
        if (::voiceAudio.isInitialized) voiceAudio.shutdown()
        updateKeepScreenOn()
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
                        .put("battCv", ev.battCv)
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
                if (::digitalTx.isInitialized) digitalTx.updateTxRingPct(ev.txRingPct)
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
                        .put("txRingPct", ev.txRingPct)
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

    override fun onPause() {
        super.onPause()
        volPttDown = false
        if (::digitalTx.isInitialized && digitalTx.state != DigitalTxEngine.State.IDLE) {
            digitalTx.stop()
        }
        if (pttHeld) {
            pttHeld = false
            voiceAudio.stopTx()
            runCatching { sendCommandBytes(KissCodec.cmdVoicePtt(false, lastFreq10)) }
            if (phoneAudioOn) voiceAudio.resumeRx()
            updateKeepScreenOn()
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (volPttEnabled && keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
            if (event.repeatCount == 0 && !volPttDown && activeTransport != "OFFLINE") {
                val digBusy = ::digitalTx.isInitialized &&
                    (digitalTx.state == DigitalTxEngine.State.TX || digitalTx.state == DigitalTxEngine.State.PAUSED)
                if (!digBusy && KissCodec.isTxBandAllowed(lastFreq10, txRegion2)) {
                    volPttDown = true
                    pttHeld = true
                    updateKeepScreenOn()
                    if (phoneAudioOn) voiceAudio.pauseRx()
                    sendCommandBytes(KissCodec.cmdVoicePtt(true, lastFreq10))
                    if (phoneAudioOn) {
                        voiceAudio.startTx { frame -> sendAudioBytes(KissCodec.cmdAudioTx(frame)) }
                    }
                    emitJs("vol_ptt", JSONObject().put("down", true))
                } else {
                    emitJs("vol_ptt", JSONObject().put("down", false).put("blocked", true))
                }
            }
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN && (volPttDown || volPttEnabled)) {
            if (volPttDown) {
                volPttDown = false
                pttHeld = false
                voiceAudio.stopTx()
                sendCommandBytes(KissCodec.cmdVoicePtt(false, lastFreq10))
                if (phoneAudioOn) voiceAudio.resumeRx()
                updateKeepScreenOn()
                emitJs("vol_ptt", JSONObject().put("down", false))
            }
            if (volPttEnabled) return true
        }
        return super.onKeyUp(keyCode, event)
    }

    override fun onDestroy() {
        webReady = false
        volPttDown = false
        if (::digitalTx.isInitialized) digitalTx.stop()
        RadioSessionService.stop(this)
        runCatching { pendingMediaReq?.deny() }
        pendingMediaReq = null
        runCatching { fileUploadCb?.onReceiveValue(null) }
        fileUploadCb = null
        mainHandler.removeCallbacksAndMessages(null)
        if (pttHeld) {
            pttHeld = false
            voiceAudio.stopTx()
            runCatching {
                sendCommandBytes(KissCodec.cmdVoicePtt(false, lastFreq10))
                Thread.sleep(40L)
            }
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
                .put("versionName", "1.8.0")
                .put("txRegion2", txRegion2)
                .put("volPtt", volPttEnabled)
                .put("savedState", savedJson)
                .toString()
        }

        @JavascriptInterface
        fun setSystemBars(bgHex: String, lightIcons: Boolean) {
            mainHandler.post {
                if (isDestroyed || isFinishing) return@post
                val col = runCatching { Color.parseColor(bgHex) }.getOrElse { Color.parseColor("#080B10") }
                window.statusBarColor = col
                window.navigationBarColor = col
                if (Build.VERSION.SDK_INT >= 30) {
                    val ic = window.insetsController
                    val mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                        WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
                    ic?.setSystemBarsAppearance(if (lightIcons) mask else 0, mask)
                } else {
                    @Suppress("DEPRECATION")
                    var flags = window.decorView.systemUiVisibility
                    @Suppress("DEPRECATION")
                    flags = if (lightIcons) {
                        flags or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    } else {
                        flags and View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR.inv()
                    }
                    @Suppress("DEPRECATION")
                    window.decorView.systemUiVisibility = flags
                }
            }
        }

        @JavascriptInterface
        fun setTxRegion(region2: Boolean) {
            txRegion2 = region2
            simulator.txRegion2 = region2
            getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_TX_REGION2, region2)
                .apply()
            if (activeTransport != "OFFLINE") {
                sendCommandBytes(KissCodec.buildSetRegion(region2))
            }
        }

        @JavascriptInterface
        fun isTxBandAllowed(freq10: Long): Boolean = KissCodec.isTxBandAllowed(freq10, txRegion2)

        @JavascriptInterface
        fun openExternalUrl(url: String): Boolean {
            val uri = runCatching { Uri.parse(url.trim()) }.getOrNull() ?: return false
            val scheme = uri.scheme?.lowercase(Locale.US) ?: return false
            if (scheme != "http" && scheme != "https") return false
            return runCatching {
                startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                true
            }.getOrDefault(false)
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
            volPttDown = false
            digitalTx.stop()
            RadioSessionService.stop(this@MainActivity)
            if (pttHeld) {
                pttHeld = false
                voiceAudio.stopTx()
                runCatching {
                    sendCommandBytes(KissCodec.cmdVoicePtt(false, lastFreq10))
                    Thread.sleep(40L)
                }
            }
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
                updateKeepScreenOn()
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
            if (on && !KissCodec.isTxBandAllowed(f, txRegion2)) return false
            if (on && activeTransport == "OFFLINE") return false
            pttHeld = on
            updateKeepScreenOn()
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
        fun haptic(kind: Int) {
            mainHandler.post {
                if (!::webView.isInitialized || isDestroyed || isFinishing) return@post
                val code = if (kind == 1) HapticFeedbackConstants.LONG_PRESS else HapticFeedbackConstants.KEYBOARD_TAP
                webView.performHapticFeedback(code)
            }
        }

        @JavascriptInterface
        fun sendToneBurst(freq10: Long, toneHz: Int, durationMs: Int): Boolean {
            val f = if (freq10 > 0L) freq10 else lastFreq10
            if (activeTransport == "OFFLINE" || !KissCodec.isTxBandAllowed(f, txRegion2)) return false
            if (!toneBurstBusy.compareAndSet(false, true)) return false
            val hz = toneHz.coerceIn(300, 3000)
            val dur = durationMs.coerceIn(100, 1500)
            Thread({
                val wasAudioOn = phoneAudioOn
                val chunk = if (activeTransport == "BLE") bleTransport.negotiatedChunkSize() else 180
                try {
                    if (!wasAudioOn) {
                        sendCommandBytes(KissCodec.cmdAudioCfg(true, audioSq, 0, audioRxGain, audioTxVol, chunk))
                        Thread.sleep(60L)
                    } else {
                        voiceAudio.pauseRx()
                    }
                    pttHeld = true
                    updateKeepScreenOn()
                    sendCommandBytes(KissCodec.cmdVoicePtt(true, f))
                    Thread.sleep(80L)
                    val frames = (dur + 19) / 20
                    val pcm = ShortArray(ImaAdpcm.FRAME_SAMPLES)
                    var phase = 0.0
                    val inc = 2.0 * PI * hz / ImaAdpcm.SAMPLE_RATE
                    var seq = 0
                    var stepIdx = 0
                    val startNs = System.nanoTime()
                    for (fr in 0 until frames) {
                        if (activeTransport == "OFFLINE") break
                        for (i in pcm.indices) {
                            pcm[i] = (sin(phase) * 14000.0).toInt().toShort()
                            phase += inc
                            if (phase >= 2.0 * PI) phase -= 2.0 * PI
                        }
                        val (encoded, nextIdx) = ImaAdpcm.encodeFrame(pcm, seq, stepIdx)
                        seq = (seq + 1) and 0xFF
                        stepIdx = nextIdx
                        sendAudioBytes(KissCodec.cmdAudioTx(encoded))
                        val targetNs = startNs + (fr + 1L) * 20_000_000L
                        val remMs = (targetNs - System.nanoTime()) / 1_000_000L
                        if (remMs > 0L) Thread.sleep(remMs)
                    }
                    sendCommandBytes(KissCodec.cmdVoicePtt(false, f))
                } catch (_: InterruptedException) {
                    runCatching { sendCommandBytes(KissCodec.cmdVoicePtt(false, f)) }
                } finally {
                    pttHeld = false
                    updateKeepScreenOn()
                    if (!wasAudioOn) {
                        runCatching { Thread.sleep(60L) }
                        if (activeTransport != "OFFLINE") {
                            sendCommandBytes(KissCodec.cmdAudioCfg(false, audioSq, 0, audioRxGain, audioTxVol, chunk))
                        }
                    } else if (phoneAudioOn) {
                        voiceAudio.resumeRx()
                    }
                    toneBurstBusy.set(false)
                }
            }, "H9-ToneBurst").start()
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
                    !KissCodec.isTxBandAllowed(freq10, txRegion2) -> rfErr =
                        if (txRegion2) "TX blocked outside 144-148 / 430-440 MHz"
                        else "TX blocked outside 144-146 / 430-440 MHz"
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
        fun stopDigitalTx() {
            digitalTx.stop()
            pttHeld = false
            updateKeepScreenOn()
        }

        @JavascriptInterface
        fun pauseDigitalTx() {
            digitalTx.pause()
        }

        @JavascriptInterface
        fun resumeDigitalTx() {
            digitalTx.resume()
        }

        @JavascriptInterface
        fun startSstvRfTx(
            freq10: Long,
            txToneRaw: Int,
            narrow: Boolean,
            power: Int,
            mode: String,
            width: Int,
            height: Int,
            rgbBase64: String
        ): Boolean {
            if (activeTransport == "OFFLINE") return false
            val f = if (freq10 > 0L) freq10 else lastFreq10
            val rgb = runCatching { Base64.decode(rgbBase64, Base64.DEFAULT) }.getOrNull() ?: return false
            val chunk = if (activeTransport == "BLE") bleTransport.negotiatedChunkSize() else 180
            digitalTx.configureAudio(audioSq, audioRxGain, audioTxVol, chunk)
            val region = if (txRegion2) 2 else 1
            val ok = digitalTx.startSstv(f, txToneRaw, narrow, power, mode, width, height, rgb, region)
            if (ok) {
                pttHeld = true
                updateKeepScreenOn()
            }
            return ok
        }

        @JavascriptInterface
        fun startMorseRfTx(
            freq10: Long,
            txToneRaw: Int,
            narrow: Boolean,
            power: Int,
            text: String,
            wpm: Int,
            toneHz: Int
        ): Boolean {
            if (activeTransport == "OFFLINE") return false
            val f = if (freq10 > 0L) freq10 else lastFreq10
            val chunk = if (activeTransport == "BLE") bleTransport.negotiatedChunkSize() else 180
            digitalTx.configureAudio(audioSq, audioRxGain, audioTxVol, chunk)
            val region = if (txRegion2) 2 else 1
            val ok = digitalTx.startMorse(f, txToneRaw, narrow, power, text, wpm, toneHz, region)
            if (ok) {
                pttHeld = true
                updateKeepScreenOn()
            }
            return ok
        }

        @JavascriptInterface
        fun setVolPtt(enabled: Boolean) {
            volPttEnabled = enabled
            if (!enabled) volPttDown = false
            getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_VOL_PTT, enabled)
                .apply()
        }

        @JavascriptInterface
        fun saveMediaFile(fileName: String, mimeType: String, base64Data: String): Boolean {
            val bytes = runCatching { Base64.decode(base64Data, Base64.DEFAULT) }.getOrNull() ?: return false
            val safeName = fileName.replace(Regex("[^A-Za-z0-9._-]"), "_").ifBlank { "h9_export.bin" }
            val safeMime = mimeType.ifBlank { "application/octet-stream" }
            return runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                        put(MediaStore.Downloads.MIME_TYPE, safeMime)
                        put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/H9Command")
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return false
                    contentResolver.openOutputStream(uri)?.use { it.write(bytes) } ?: return false
                    values.clear()
                    values.put(MediaStore.Downloads.IS_PENDING, 0)
                    contentResolver.update(uri, values, null, null)
                    true
                } else {
                    val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: filesDir
                    if (!dir.exists()) dir.mkdirs()
                    File(dir, safeName).writeBytes(bytes)
                    true
                }
            }.getOrDefault(false)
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
                setRequestProperty("User-Agent", "H9Command/1.6.1")
            }
            try {
                if (conn.responseCode == 200) conn.inputStream.bufferedReader().use { it.readText() } else null
            } finally {
                conn.disconnect()
            }
        }.getOrNull()
    }
}
