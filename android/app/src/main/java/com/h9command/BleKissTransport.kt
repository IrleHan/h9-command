package com.h9command

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

@SuppressLint("MissingPermission")
class BleKissTransport(
    private val context: Context,
    private val onEvent: (KissCodec.H9Event) -> Unit,
    private val onScanDevice: (name: String, address: String, rssi: Int, hasKissService: Boolean) -> Unit,
    private val onState: (connected: Boolean, info: String) -> Unit,
    private val onMtuReady: (chunkSize: Int) -> Unit = {}
) {
    companion object {
        val SERVICE_UUID: UUID = UUID.fromString("00000001-ba2a-46c9-ae49-01b0961f68bb")
        val WRITE_UUID: UUID = UUID.fromString("00000002-ba2a-46c9-ae49-01b0961f68bb")
        val NOTIFY_UUID: UUID = UUID.fromString("00000003-ba2a-46c9-ae49-01b0961f68bb")
        val CCCD_UUID: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
    }

    private val btManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager
    private val adapter: BluetoothAdapter? get() = btManager.adapter
    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile private var gatt: BluetoothGatt? = null
    @Volatile private var writeChar: BluetoothGattCharacteristic? = null
    @Volatile private var notifyChar: BluetoothGattCharacteristic? = null
    @Volatile private var scanning = false
    @Volatile private var connected = false
    @Volatile private var chunkSize = 20
    private val queueLock = Any()
    private val controlQueue = ArrayDeque<ArrayDeque<ByteArray>>()
    private val audioQueue = ArrayDeque<ArrayDeque<ByteArray>>()
    private var activeFrame = ArrayDeque<ByteArray>()
    private var currentChunk: ByteArray? = null
    private var chunkRetries = 0
    private val writing = AtomicBoolean(false)
    private val servicesRequested = AtomicBoolean(false)
    private val seen = mutableSetOf<String>()
    private val framerLock = Any()
    @Volatile private var pendingConnectAddress: String? = null
    @Volatile private var connectRetried = false

    private val framer = KissCodec.KissStreamFramer { cmd, payload ->
        onEvent(KissCodec.parseFrame(cmd, payload))
    }

    private val stopScanRunnable = Runnable { stopScan() }
    private var mtuFallbackRunnable: Runnable? = null
    private var connectRetryRunnable: Runnable? = null
    private val retryWriteRunnable = Runnable { pumpWrite() }
    private val writeTimeoutRunnable = Runnable {
        synchronized(queueLock) {
            currentChunk = null
            chunkRetries = 0
        }
        if (writing.compareAndSet(true, false) && isConnected()) {
            pumpWrite()
        }
    }

    private val scanCallback = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            val dev = result.device ?: return
            val addr = dev.address ?: return
            val name = result.scanRecord?.deviceName ?: dev.name ?: "BLE Device"
            val uuids = result.scanRecord?.serviceUuids?.map { it.uuid } ?: emptyList()
            val hasService = uuids.contains(SERVICE_UUID) ||
                name.contains("TD-H9", ignoreCase = true) ||
                name.contains("H9", ignoreCase = true) ||
                name.contains("ODMASTER", ignoreCase = true)
            val added = synchronized(seen) { seen.add(addr) }
            if (hasService || added) {
                onScanDevice(name, addr, result.rssi, hasService)
            }
        }
    }

    fun startScan(): Boolean {
        val ad = adapter ?: return false
        if (!ad.isEnabled) return false
        val scanner = ad.bluetoothLeScanner ?: return false
        stopScan()
        synchronized(seen) { seen.clear() }
        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()
        return try {
            scanner.startScan(null, settings, scanCallback)
            scanning = true
            mainHandler.removeCallbacks(stopScanRunnable)
            mainHandler.postDelayed(stopScanRunnable, 10_000L)
            true
        } catch (_: SecurityException) {
            scanning = false
            onState(false, "Bluetooth permission required")
            false
        }
    }

    fun stopScan() {
        mainHandler.removeCallbacks(stopScanRunnable)
        if (!scanning) return
        scanning = false
        runCatching { adapter?.bluetoothLeScanner?.stopScan(scanCallback) }
    }

    fun isConnected(): Boolean = connected && gatt != null

    fun connect(address: String) {
        stopScan()
        disconnect()
        pendingConnectAddress = address
        connectRetried = false
        connectInternal(address)
    }

    private fun connectInternal(address: String) {
        val dev = runCatching { adapter?.getRemoteDevice(address) }.getOrNull() ?: run {
            onState(false, "Invalid BLE address")
            return
        }
        val devLabel = runCatching { dev.name }.getOrNull() ?: address
        onState(false, "Connecting BLE $devLabel...")
        synchronized(framerLock) { framer.reset() }
        chunkSize = 20
        servicesRequested.set(false)
        clearQueues()
        writing.set(false)
        try {
            gatt = dev.connectGatt(context, false, gattCallback, BluetoothDevice.TRANSPORT_LE)
            if (gatt == null) onState(false, "BLE connectGatt returned null")
        } catch (_: SecurityException) {
            onState(false, "Bluetooth connect permission required")
        }
    }

    fun negotiatedChunkSize(): Int = chunkSize.coerceIn(20, 180)

    fun sendRaw(bytes: ByteArray) {
        if (!isConnected() || writeChar == null) return
        val chunks = splitFrameChunks(bytes)
        synchronized(queueLock) {
            controlQueue.addLast(chunks)
        }
        pumpWrite()
    }

    fun sendAudioRaw(bytes: ByteArray) {
        if (!isConnected() || writeChar == null) return
        val chunks = splitFrameChunks(bytes)
        synchronized(queueLock) {
            if (audioQueue.size >= 8) audioQueue.removeFirst()
            audioQueue.addLast(chunks)
        }
        pumpWrite()
    }

    private fun splitFrameChunks(bytes: ByteArray): ArrayDeque<ByteArray> {
        val chunks = ArrayDeque<ByteArray>()
        var off = 0
        val step = negotiatedChunkSize()
        while (off < bytes.size) {
            val end = (off + step).coerceAtMost(bytes.size)
            chunks.addLast(bytes.copyOfRange(off, end))
            off = end
        }
        return chunks
    }

    private fun clearQueues() {
        synchronized(queueLock) {
            controlQueue.clear()
            audioQueue.clear()
            activeFrame.clear()
            currentChunk = null
            chunkRetries = 0
        }
    }

    private fun pumpWrite() {
        val g = gatt ?: return
        val ch = writeChar ?: return
        if (!isConnected()) return
        if (!writing.compareAndSet(false, true)) return
        val next = synchronized(queueLock) {
            if (currentChunk == null) {
                if (activeFrame.isEmpty()) {
                    activeFrame = when {
                        controlQueue.isNotEmpty() -> controlQueue.removeFirst()
                        audioQueue.isNotEmpty() -> audioQueue.removeFirst()
                        else -> ArrayDeque()
                    }
                }
                currentChunk = if (activeFrame.isNotEmpty()) activeFrame.removeFirst() else null
                chunkRetries = 0
            }
            currentChunk
        }
        if (next == null) {
            writing.set(false)
            return
        }
        mainHandler.removeCallbacks(writeTimeoutRunnable)
        mainHandler.postDelayed(writeTimeoutRunnable, 250L)
        val ok = runCatching { writeCharBytes(g, ch, next) }.getOrDefault(false)
        if (!ok) {
            mainHandler.removeCallbacks(writeTimeoutRunnable)
            val shouldRetry = synchronized(queueLock) {
                if (chunkRetries < 6) {
                    chunkRetries++
                    true
                } else {
                    currentChunk = null
                    chunkRetries = 0
                    false
                }
            }
            writing.set(false)
            if (isConnected()) {
                if (shouldRetry) mainHandler.postDelayed(retryWriteRunnable, 10L)
                else pumpWrite()
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun writeCharBytes(g: BluetoothGatt, ch: BluetoothGattCharacteristic, data: ByteArray): Boolean {
        val wType = if ((ch.properties and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0)
            BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
        else
            BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
        return if (Build.VERSION.SDK_INT >= 33) {
            g.writeCharacteristic(ch, data, wType) == BluetoothGatt.GATT_SUCCESS
        } else {
            ch.writeType = wType
            ch.value = data
            g.writeCharacteristic(ch)
        }
    }

    @Suppress("DEPRECATION")
    private fun enableNotifications(g: BluetoothGatt, ch: BluetoothGattCharacteristic): Boolean {
        g.setCharacteristicNotification(ch, true)
        val cccd = ch.getDescriptor(CCCD_UUID) ?: return false
        return if (Build.VERSION.SDK_INT >= 33) {
            g.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) == BluetoothGatt.GATT_SUCCESS
        } else {
            cccd.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
            g.writeDescriptor(cccd)
        }
    }

    private fun cancelCallbacks() {
        mainHandler.removeCallbacks(writeTimeoutRunnable)
        mainHandler.removeCallbacks(retryWriteRunnable)
        mtuFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
        mtuFallbackRunnable = null
        connectRetryRunnable?.let { mainHandler.removeCallbacks(it) }
        connectRetryRunnable = null
    }

    private fun triggerDiscoverServices(g: BluetoothGatt) {
        if (g !== gatt) return
        mtuFallbackRunnable?.let { mainHandler.removeCallbacks(it) }
        mtuFallbackRunnable = null
        if (servicesRequested.compareAndSet(false, true)) {
            val started = runCatching { g.discoverServices() }.getOrDefault(false)
            if (!started) {
                onState(false, "BLE service discovery could not start")
                disconnect()
            }
        }
    }

    private val gattCallback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            if (g !== gatt) {
                runCatching { g.close() }
                return
            }
            if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                val mtuStarted = runCatching { g.requestMtu(247) }.getOrDefault(false)
                if (!mtuStarted) {
                    triggerDiscoverServices(g)
                } else {
                    val fb = Runnable { triggerDiscoverServices(g) }
                    mtuFallbackRunnable = fb
                    mainHandler.postDelayed(fb, 1800L)
                }
            } else {
                cancelCallbacks()
                connected = false
                writeChar = null
                notifyChar = null
                clearQueues()
                writing.set(false)
                runCatching { g.close() }
                if (gatt === g) gatt = null
                val retryAddr = pendingConnectAddress
                if (status == 133 && !connectRetried && retryAddr != null) {
                    connectRetried = true
                    val rr = Runnable { connectInternal(retryAddr) }
                    connectRetryRunnable = rr
                    mainHandler.postDelayed(rr, 400L)
                } else {
                    pendingConnectAddress = null
                    onState(false, "BLE disconnected ($status)")
                }
            }
        }

        override fun onMtuChanged(g: BluetoothGatt, mtu: Int, status: Int) {
            if (g !== gatt) return
            if (status == BluetoothGatt.GATT_SUCCESS && mtu > 23) {
                chunkSize = (mtu - 3).coerceIn(20, 180)
            }
            if (isConnected()) onMtuReady(negotiatedChunkSize())
            triggerDiscoverServices(g)
        }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            if (g !== gatt) return
            if (status != BluetoothGatt.GATT_SUCCESS) {
                onState(false, "BLE service discovery failed")
                disconnect()
                return
            }
            runCatching { g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH) }
            val svc = g.getService(SERVICE_UUID)
            writeChar = svc?.getCharacteristic(WRITE_UUID)
            notifyChar = svc?.getCharacteristic(NOTIFY_UUID)
            if (svc == null || writeChar == null || notifyChar == null) {
                onState(false, "H9 KISS GATT service not found on device")
                disconnect()
                return
            }
            if (!enableNotifications(g, notifyChar!!)) {
                onState(false, "BLE notification setup failed")
                disconnect()
            }
        }

        override fun onDescriptorWrite(g: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
            if (g !== gatt) return
            if (descriptor.uuid == CCCD_UUID) {
                if (status == BluetoothGatt.GATT_SUCCESS) {
                    connected = true
                    runCatching { g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH) }
                    val devLabel = runCatching { g.device.name }.getOrNull() ?: g.device.address
                    onState(true, "BLE $devLabel")
                    onMtuReady(negotiatedChunkSize())
                    sendRaw(KissCodec.cmdPing())
                } else {
                    onState(false, "BLE notification enable failed ($status)")
                    disconnect()
                }
            }
        }

        override fun onCharacteristicWrite(g: BluetoothGatt, ch: BluetoothGattCharacteristic, status: Int) {
            if (g !== gatt) return
            mainHandler.removeCallbacks(writeTimeoutRunnable)
            val shouldRetry = synchronized(queueLock) {
                if (status != BluetoothGatt.GATT_SUCCESS && chunkRetries < 6) {
                    chunkRetries++
                    true
                } else {
                    currentChunk = null
                    chunkRetries = 0
                    false
                }
            }
            writing.set(false)
            if (shouldRetry && isConnected()) {
                mainHandler.postDelayed(retryWriteRunnable, 10L)
            } else if (isConnected()) {
                pumpWrite()
            }
        }

        @Deprecated("Deprecated in Java")
        @Suppress("DEPRECATION")
        override fun onCharacteristicChanged(g: BluetoothGatt, ch: BluetoothGattCharacteristic) {
            if (g !== gatt) return
            val v = ch.value ?: return
            synchronized(framerLock) { framer.feed(v, v.size) }
        }

        override fun onCharacteristicChanged(g: BluetoothGatt, ch: BluetoothGattCharacteristic, value: ByteArray) {
            if (g !== gatt) return
            synchronized(framerLock) { framer.feed(value, value.size) }
        }
    }

    fun disconnect() {
        stopScan()
        cancelCallbacks()
        pendingConnectAddress = null
        connectRetried = false
        connected = false
        servicesRequested.set(false)
        writeChar = null
        notifyChar = null
        clearQueues()
        writing.set(false)
        gatt?.let {
            gatt = null
            runCatching { it.disconnect() }
            runCatching { it.close() }
        }
    }
}
