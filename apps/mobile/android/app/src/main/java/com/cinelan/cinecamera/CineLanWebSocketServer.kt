package com.cinelan.cinecamera

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.util.Base64
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.OutputStream
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Pure-LAN embedded RFC 6455 WebSocket signaling server using JDK `ServerSocket` + Android `NsdManager`.
 * Zero external Gradle dependencies; works over Wi-Fi and Android hotspot (`wlan0`, `swlan0`, `ap0`).
 */
class CineLanWebSocketServer(private val context: Context) {

    var onClientConnected: ((clientId: String, remoteAddress: String) -> Unit)? = null
    var onClientDisconnected: ((clientId: String) -> Unit)? = null
    var onMessage: ((clientId: String, text: String) -> Unit)? = null
    var onStateChanged: ((running: Boolean, port: Int, primaryIp: String, ips: List<String>, error: String?) -> Unit)? = null

    private val executor = Executors.newCachedThreadPool()
    private val running = AtomicBoolean(false)
    private var serverSocket: ServerSocket? = null
    private var currentPort: Int = 9876
    private val clients = ConcurrentHashMap<String, ClientConnection>()
    private var nsdManager: NsdManager? = null
    private var registrationListener: NsdManager.RegistrationListener? = null

    private class ClientConnection(
        val id: String,
        val socket: Socket,
        val out: OutputStream,
    ) {
        private val writeLock = Any()

        fun sendFrame(opcode: Int, payload: ByteArray): Boolean {
            return try {
                synchronized(writeLock) {
                    val header = ByteArrayOutputStream(10)
                    header.write(0x80 or (opcode and 0x0F))
                    val len = payload.size
                    when {
                        len <= 125 -> header.write(len)
                        len <= 65535 -> {
                            header.write(126)
                            header.write((len shr 8) and 0xFF)
                            header.write(len and 0xFF)
                        }
                        else -> {
                            header.write(127)
                            val lenLong = len.toLong()
                            for (i in 7 downTo 0) {
                                header.write(((lenLong shr (i * 8)) and 0xFFL).toInt())
                            }
                        }
                    }
                    out.write(header.toByteArray())
                    if (payload.isNotEmpty()) out.write(payload)
                    out.flush()
                }
                true
            } catch (_: Exception) {
                false
            }
        }

        fun close() {
            try {
                socket.close()
            } catch (_: Exception) {
                // ignore
            }
        }
    }

    fun start(preferredPort: Int = 9876, serviceName: String = "CineLAN-Host"): Map<String, Any?> {
        stopInternal(emitState = false)
        var bound: ServerSocket? = null
        var boundPort = preferredPort
        var lastError: String? = null

        for (p in preferredPort..(preferredPort + 6)) {
            try {
                val ss = ServerSocket()
                ss.reuseAddress = true
                ss.bind(InetSocketAddress("0.0.0.0", p), 16)
                bound = ss
                boundPort = p
                break
            } catch (e: Exception) {
                lastError = e.message ?: "端口 $p 被占用"
            }
        }

        if (bound == null) {
            val msg = lastError ?: "无法绑定本地 WebSocket 端口"
            onStateChanged?.invoke(false, 0, "", emptyList(), msg)
            return mapOf(
                "ok" to false,
                "port" to 0,
                "primaryIp" to "",
                "ips" to emptyList<String>(),
                "wsUrl" to "",
                "error" to msg,
            )
        }

        serverSocket = bound
        currentPort = boundPort
        running.set(true)
        registerNsdService(serviceName, boundPort)

        val ips = listLocalIPv4Addresses()
        val primaryIp = ips.firstOrNull() ?: "127.0.0.1"
        val wsUrl = "ws://$primaryIp:$boundPort/ws"

        executor.execute { acceptLoop(bound) }
        onStateChanged?.invoke(true, boundPort, primaryIp, ips, null)

        return mapOf(
            "ok" to true,
            "port" to boundPort,
            "primaryIp" to primaryIp,
            "ips" to ips,
            "wsUrl" to wsUrl,
        )
    }

    fun stop() {
        stopInternal(emitState = true)
    }

    private fun stopInternal(emitState: Boolean) {
        running.set(false)
        unregisterNsdService()
        try {
            serverSocket?.close()
        } catch (_: Exception) {
            // ignore
        }
        serverSocket = null

        val ids = clients.keys.toList()
        for ((_, conn) in clients) {
            conn.close()
        }
        clients.clear()
        for (cid in ids) {
            onClientDisconnected?.invoke(cid)
        }
        if (emitState) {
            onStateChanged?.invoke(false, 0, "", emptyList(), null)
        }
    }

    private fun acceptLoop(ss: ServerSocket) {
        while (running.get() && !ss.isClosed) {
            val socket = try {
                ss.accept()
            } catch (_: Exception) {
                break
            }
            socket.tcpNoDelay = true
            executor.execute { handleClient(socket) }
        }
    }

    private fun handleClient(socket: Socket) {
        val clientId = "c-${UUID.randomUUID().toString().take(8)}"
        try {
            val input = DataInputStream(BufferedInputStream(socket.getInputStream()))
            val out = socket.getOutputStream()

            val headers = readHttpHeaders(input) ?: run {
                socket.close()
                return
            }
            val wsKey = headers["sec-websocket-key"] ?: run {
                out.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n".toByteArray())
                out.flush()
                socket.close()
                return
            }

            val acceptDigest = MessageDigest.getInstance("SHA-1")
                .digest((wsKey.trim() + WS_GUID).toByteArray(StandardCharsets.US_ASCII))
            val acceptValue = Base64.encodeToString(acceptDigest, Base64.NO_WRAP)

            val response = buildString {
                append("HTTP/1.1 101 Switching Protocols\r\n")
                append("Upgrade: websocket\r\n")
                append("Connection: Upgrade\r\n")
                append("Sec-WebSocket-Accept: $acceptValue\r\n\r\n")
            }
            out.write(response.toByteArray(StandardCharsets.US_ASCII))
            out.flush()

            val conn = ClientConnection(clientId, socket, out)
            clients[clientId] = conn
            val remote = socket.remoteSocketAddress?.toString() ?: ""
            onClientConnected?.invoke(clientId, remote)

            val fragBuffer = ByteArrayOutputStream()
            var fragOpcode = -1

            while (running.get() && !socket.isClosed) {
                val b0 = input.read()
                if (b0 == -1) break
                val b1 = input.read()
                if (b1 == -1) break

                val fin = (b0 and 0x80) != 0
                val opcode = b0 and 0x0F
                val masked = (b1 and 0x80) != 0
                var payloadLen = (b1 and 0x7F).toLong()

                if (payloadLen == 126L) {
                    payloadLen = input.readUnsignedShort().toLong()
                } else if (payloadLen == 127L) {
                    payloadLen = input.readLong()
                }

                if (payloadLen < 0 || payloadLen > MAX_MESSAGE_BYTES) break

                val maskKey = if (masked) {
                    ByteArray(4).also { input.readFully(it) }
                } else null

                val payload = ByteArray(payloadLen.toInt())
                if (payload.isNotEmpty()) {
                    input.readFully(payload)
                    if (maskKey != null) {
                        for (i in payload.indices) {
                            payload[i] = (payload[i].toInt() xor maskKey[i and 3].toInt()).toByte()
                        }
                    }
                }

                when (opcode) {
                    0x08 -> { // Close
                        conn.sendFrame(0x08, ByteArray(0))
                        break
                    }
                    0x09 -> { // Ping -> Pong
                        conn.sendFrame(0x0A, payload)
                    }
                    0x0A -> { // Pong
                        // ignore
                    }
                    0x00 -> { // Continuation
                        if (fragOpcode == 0x01 || fragOpcode == 0x02) {
                            fragBuffer.write(payload)
                            if (fin) {
                                val text = fragBuffer.toString("UTF-8")
                                fragBuffer.reset()
                                fragOpcode = -1
                                if (text.isNotEmpty()) onMessage?.invoke(clientId, text)
                            }
                        }
                    }
                    0x01, 0x02 -> { // Text or Binary
                        if (fin) {
                            val text = String(payload, StandardCharsets.UTF_8)
                            if (text.isNotEmpty()) onMessage?.invoke(clientId, text)
                        } else {
                            fragOpcode = opcode
                            fragBuffer.reset()
                            fragBuffer.write(payload)
                        }
                    }
                }
            }
        } catch (_: Exception) {
            // client closed or network error
        } finally {
            val removed = clients.remove(clientId)
            removed?.close()
            if (removed != null) {
                onClientDisconnected?.invoke(clientId)
            } else {
                try { socket.close() } catch (_: Exception) {}
            }
        }
    }

    private fun readHttpHeaders(input: DataInputStream): Map<String, String>? {
        val raw = ByteArrayOutputStream(512)
        var state = 0
        while (raw.size() < 16384) {
            val ch = input.read()
            if (ch == -1) return null
            raw.write(ch)
            state = when {
                state == 0 && ch == '\r'.code -> 1
                state == 1 && ch == '\n'.code -> 2
                state == 2 && ch == '\r'.code -> 3
                state == 3 && ch == '\n'.code -> break
                ch == '\r'.code -> 1
                else -> 0
            }
        }
        val lines = raw.toString("ISO-8859-1").split("\r\n")
        val map = mutableMapOf<String, String>()
        for (i in 1 until lines.size) {
            val line = lines[i]
            val idx = line.indexOf(':')
            if (idx > 0) {
                map[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
            }
        }
        return map
    }

    fun sendToClient(clientId: String, text: String): Boolean {
        val conn = clients[clientId] ?: return false
        val ok = conn.sendFrame(0x01, text.toByteArray(StandardCharsets.UTF_8))
        if (!ok) {
            disconnectClient(clientId)
        }
        return ok
    }

    fun broadcast(text: String): Int {
        val bytes = text.toByteArray(StandardCharsets.UTF_8)
        var sent = 0
        val failed = mutableListOf<String>()
        for ((id, conn) in clients) {
            if (conn.sendFrame(0x01, bytes)) sent++ else failed.add(id)
        }
        for (id in failed) disconnectClient(id)
        return sent
    }

    fun disconnectClient(clientId: String): Boolean {
        val removed = clients.remove(clientId) ?: return false
        removed.close()
        onClientDisconnected?.invoke(clientId)
        return true
    }

    private fun registerNsdService(name: String, port: Int) {
        try {
            val mgr = context.getSystemService(Context.NSD_SERVICE) as? NsdManager ?: return
            nsdManager = mgr
            val info = NsdServiceInfo().apply {
                serviceName = name
                serviceType = "_cinelan._tcp."
                setPort(port)
            }
            val listener = object : NsdManager.RegistrationListener {
                override fun onServiceRegistered(serviceInfo: NsdServiceInfo) {}
                override fun onRegistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
                override fun onServiceUnregistered(serviceInfo: NsdServiceInfo) {}
                override fun onUnregistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
            }
            registrationListener = listener
            mgr.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (_: Exception) {
            // optional discovery helper
        }
    }

    private fun unregisterNsdService() {
        val listener = registrationListener ?: return
        registrationListener = null
        try {
            nsdManager?.unregisterService(listener)
        } catch (_: Exception) {
            // ignore
        }
    }

    companion object {
        private const val WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        private const val MAX_MESSAGE_BYTES = 16L * 1024L * 1024L

        fun listLocalIPv4Addresses(): List<String> {
            val preferred = mutableListOf<String>()
            val fallback = mutableListOf<String>()
            try {
                val interfaces = NetworkInterface.getNetworkInterfaces() ?: return emptyList()
                while (interfaces.hasMoreElements()) {
                    val nif = interfaces.nextElement()
                    if (!nif.isUp || nif.isLoopback) continue
                    val name = nif.name.lowercase()
                    if (name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("tun") || name.startsWith("ppp")) {
                        continue
                    }
                    val addrs = nif.inetAddresses
                    while (addrs.hasMoreElements()) {
                        val addr = addrs.nextElement()
                        if (addr is Inet4Address && !addr.isLoopbackAddress) {
                            val ip = addr.hostAddress ?: continue
                            if (ip.startsWith("169.254.") || ip.startsWith("127.")) continue
                            if (name.startsWith("wlan") || name.startsWith("swlan") || name.startsWith("ap") || name.startsWith("rndis") || name.startsWith("eth")) {
                                if (!preferred.contains(ip)) preferred.add(ip)
                            } else if (!fallback.contains(ip) && !preferred.contains(ip)) {
                                fallback.add(ip)
                            }
                        }
                    }
                }
            } catch (_: Exception) {
                // ignore
            }
            return preferred + fallback
        }
    }
}
