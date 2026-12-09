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
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicBoolean

@SuppressLint("MissingPermission")
class BleKissTransport(
    private val context: Context,
    private val onEvent: (KissCodec.H9Event) -> Unit,
    private val onScanDevice: (name: String, address: String, rssi: Int, hasKissService: Boolean) -> Unit,
    private val onState: (connected: Boolean, info: String) -> Unit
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
    private var gatt: BluetoothGatt? = null
    private var writeChar: BluetoothGattCharacteristic? = null
    private var notifyChar: BluetoothGattCharacteristic? = null
    private var scanning = false
    private var connected = false
    private var chunkSize = 20
    private val writeQueue = ConcurrentLinkedQueue<ByteArray>()
    private val writing = AtomicBoolean(false)
    private val seen = mutableSetOf<String>()

    private val framer = KissCodec.KissStreamFramer { cmd, payload ->
        onEvent(KissCodec.parseFrame(cmd, payload))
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
            if (hasService || seen.add(addr)) {
                onScanDevice(name, addr, result.rssi, hasService)
            }
        }
    }

    fun startScan(): Boolean {
        val ad = adapter ?: return false
        if (!ad.isEnabled) return false
        val scanner = ad.bluetoothLeScanner ?: return false
        stopScan()
        seen.clear()
        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()
        scanner.startScan(null, settings, scanCallback)
        scanning = true
        mainHandler.postDelayed({ stopScan() }, 10_000L)
        return true
    }

    fun stopScan() {
        if (!scanning) return
        scanning = false
        runCatching { adapter?.bluetoothLeScanner?.stopScan(scanCallback) }
    }

    fun isConnected(): Boolean = connected && gatt != null

    fun connect(address: String) {
        stopScan()
        disconnect()
        val dev = adapter?.getRemoteDevice(address) ?: run {
            onState(false, "Invalid BLE address")
            return
        }
        onState(false, "Connecting BLE ${dev.name ?: address}...")
        framer.reset()
        chunkSize = 20
        writeQueue.clear()
        writing.set(false)
        gatt = dev.connectGatt(context, false, gattCallback, BluetoothDevice.TRANSPORT_LE)
    }

    fun sendRaw(bytes: ByteArray) {
        if (!isConnected() || writeChar == null) return
        var off = 0
        val step = chunkSize.coerceIn(20, 180)
        while (off < bytes.size) {
            val end = (off + step).coerceAtMost(bytes.size)
            writeQueue.add(bytes.copyOfRange(off, end))
            off = end
        }
        pumpWrite()
    }

    private fun pumpWrite() {
        val g = gatt ?: return
        val ch = writeChar ?: return
        if (!writing.compareAndSet(false, true)) return
        val next = writeQueue.poll()
        if (next == null) {
            writing.set(false)
            return
        }
        val ok = writeCharBytes(g, ch, next)
        if (!ok) {
            writing.set(false)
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
    private fun enableNotifications(g: BluetoothGatt, ch: BluetoothGattCharacteristic) {
        g.setCharacteristicNotification(ch, true)
        val cccd = ch.getDescriptor(CCCD_UUID) ?: return
        if (Build.VERSION.SDK_INT >= 33) {
            g.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE)
        } else {
            cccd.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
            g.writeDescriptor(cccd)
        }
    }

    private val gattCallback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                g.requestMtu(247)
                g.discoverServices()
            } else {
                connected = false
                writeChar = null
                notifyChar = null
                writeQueue.clear()
                writing.set(false)
                runCatching { g.close() }
                if (gatt === g) gatt = null
                onState(false, "BLE disconnected ($status)")
            }
        }

        override fun onMtuChanged(g: BluetoothGatt, mtu: Int, status: Int) {
            if (status == BluetoothGatt.GATT_SUCCESS && mtu > 23) {
                chunkSize = (mtu - 3).coerceIn(20, 180)
            }
        }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            if (status != BluetoothGatt.GATT_SUCCESS) {
                onState(false, "BLE service discovery failed")
                return
            }
            val svc = g.getService(SERVICE_UUID)
            writeChar = svc?.getCharacteristic(WRITE_UUID)
            notifyChar = svc?.getCharacteristic(NOTIFY_UUID)
            if (svc == null || writeChar == null || notifyChar == null) {
                onState(false, "H9 KISS GATT service not found on device")
                disconnect()
                return
            }
            enableNotifications(g, notifyChar!!)
        }

        override fun onDescriptorWrite(g: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
            if (descriptor.uuid == CCCD_UUID && status == BluetoothGatt.GATT_SUCCESS) {
                connected = true
                onState(true, "BLE ${g.device.name ?: g.device.address}")
                sendRaw(KissCodec.cmdPing())
            }
        }

        override fun onCharacteristicWrite(g: BluetoothGatt, ch: BluetoothGattCharacteristic, status: Int) {
            writing.set(false)
            if (!writeQueue.isEmpty()) pumpWrite()
        }

        @Deprecated("Deprecated in Java")
        @Suppress("DEPRECATION")
        override fun onCharacteristicChanged(g: BluetoothGatt, ch: BluetoothGattCharacteristic) {
            val v = ch.value ?: return
            framer.feed(v, v.size)
        }

        override fun onCharacteristicChanged(g: BluetoothGatt, ch: BluetoothGattCharacteristic, value: ByteArray) {
            framer.feed(value, value.size)
        }
    }

    fun disconnect() {
        stopScan()
        connected = false
        writeChar = null
        notifyChar = null
        writeQueue.clear()
        writing.set(false)
        gatt?.let {
            runCatching { it.disconnect() }
            runCatching { it.close() }
        }
        gatt = null
    }
}
