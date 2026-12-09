package com.h9command

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class UsbSerialTransport(
    private val context: Context,
    private val onEvent: (KissCodec.H9Event) -> Unit,
    private val onState: (connected: Boolean, info: String) -> Unit
) {
    companion object {
        const val H9_VID = 0x4C4A
        const val H9_PID = 0x4155
        const val ACTION_USB_PERMISSION = "com.h9command.USB_PERMISSION"
    }

    private val usbManager = context.getSystemService(Context.USB_SERVICE) as UsbManager
    private val running = AtomicBoolean(false)
    private var connection: UsbDeviceConnection? = null
    private var claimed = mutableListOf<UsbInterface>()
    private var epIn: UsbEndpoint? = null
    private var epOut: UsbEndpoint? = null
    private var readerThread: Thread? = null
    private val writer = Executors.newSingleThreadExecutor()
    private val framer = KissCodec.KissStreamFramer { cmd, payload ->
        onEvent(KissCodec.parseFrame(cmd, payload))
    }

    fun findH9Device(): UsbDevice? {
        val list = usbManager.deviceList.values
        return list.firstOrNull { it.vendorId == H9_VID && it.productId == H9_PID }
            ?: list.firstOrNull { dev ->
                (0 until dev.interfaceCount).any {
                    dev.getInterface(it).interfaceClass == UsbConstants.USB_CLASS_CDC_DATA
                }
            }
    }

    fun hasPermission(device: UsbDevice): Boolean = usbManager.hasPermission(device)

    fun requestPermission(device: UsbDevice) {
        val flags = PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val pi = PendingIntent.getBroadcast(context, 0, Intent(ACTION_USB_PERMISSION), flags)
        usbManager.requestPermission(device, pi)
    }

    fun isConnected(): Boolean = running.get() && connection != null

    fun connect(device: UsbDevice? = findH9Device()): Boolean {
        if (device == null) {
            onState(false, "No USB-C TD-H9 device detected")
            return false
        }
        if (!usbManager.hasPermission(device)) {
            requestPermission(device)
            onState(false, "Requesting USB permission...")
            return false
        }
        disconnect()

        val conn = usbManager.openDevice(device)
        if (conn == null) {
            onState(false, "Failed to open USB device")
            return false
        }

        var foundIn: UsbEndpoint? = null
        var foundOut: UsbEndpoint? = null
        var commIfIdx = 0

        for (i in 0 until device.interfaceCount) {
            val intf = device.getInterface(i)
            if (intf.interfaceClass == UsbConstants.USB_CLASS_COMM) {
                commIfIdx = intf.id
            }
            if (conn.claimInterface(intf, true)) {
                claimed.add(intf)
                for (e in 0 until intf.endpointCount) {
                    val ep = intf.getEndpoint(e)
                    if (ep.type == UsbConstants.USB_ENDPOINT_XFER_BULK) {
                        if (ep.direction == UsbConstants.USB_DIR_IN && foundIn == null) foundIn = ep
                        if (ep.direction == UsbConstants.USB_DIR_OUT && foundOut == null) foundOut = ep
                    }
                }
            }
        }

        if (foundIn == null || foundOut == null) {
            claimed.forEach { runCatching { conn.releaseInterface(it) } }
            claimed.clear()
            conn.close()
            onState(false, "USB CDC bulk endpoints not found")
            return false
        }

        // CDC SET_LINE_CODING: 115200 baud, 1 stop bit, no parity, 8 data bits
        val lineCoding = byteArrayOf(0x00, 0xC2.toByte(), 0x01, 0x00, 0x00, 0x00, 0x08)
        conn.controlTransfer(0x21, 0x20, 0, commIfIdx, lineCoding, lineCoding.size, 500)
        // CDC SET_CONTROL_LINE_STATE: DTR=1, RTS=1
        conn.controlTransfer(0x21, 0x22, 0x03, commIfIdx, null, 0, 500)

        connection = conn
        epIn = foundIn
        epOut = foundOut
        framer.reset()
        running.set(true)

        readerThread = Thread({
            val buf = ByteArray(512)
            while (running.get()) {
                val n = conn.bulkTransfer(foundIn, buf, buf.size, 120)
                if (n > 0) {
                    framer.feed(buf, n)
                } else if (n < 0 && !running.get()) {
                    break
                }
            }
        }, "H9-UsbReader").apply { start() }

        onState(true, "USB-C ${device.productName ?: "TD-H9"} (115200)")
        sendRaw(KissCodec.cmdPing())
        return true
    }

    fun sendRaw(bytes: ByteArray) {
        if (!isConnected()) return
        writer.execute {
            val conn = connection ?: return@execute
            val out = epOut ?: return@execute
            var off = 0
            while (off < bytes.size && running.get()) {
                val len = (bytes.size - off).coerceAtMost(64)
                val chunk = bytes.copyOfRange(off, off + len)
                val written = conn.bulkTransfer(out, chunk, len, 400)
                if (written <= 0) break
                off += written
            }
        }
    }

    fun disconnect() {
        running.set(false)
        readerThread?.let { t -> runCatching { t.join(250) } }
        readerThread = null
        val conn = connection
        connection = null
        epIn = null
        epOut = null
        if (conn != null) {
            claimed.forEach { runCatching { conn.releaseInterface(it) } }
            claimed.clear()
            runCatching { conn.close() }
        }
        onState(false, "Disconnected")
    }
}
