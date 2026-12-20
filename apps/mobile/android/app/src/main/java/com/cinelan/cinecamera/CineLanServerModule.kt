package com.cinelan.cinecamera

import android.content.ContentValues
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File

class CineLanServerModule(
    private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

    private val server = CineLanWebSocketServer(reactContext.applicationContext).apply {
        onClientConnected = { clientId, remote ->
            emitEvent("CineLanServerClientConnected", Arguments.createMap().apply {
                putString("clientId", clientId)
                putString("remoteAddress", remote)
            })
        }
        onClientDisconnected = { clientId ->
            emitEvent("CineLanServerClientDisconnected", Arguments.createMap().apply {
                putString("clientId", clientId)
            })
        }
        onMessage = { clientId, text ->
            emitEvent("CineLanServerMessage", Arguments.createMap().apply {
                putString("clientId", clientId)
                putString("text", text)
            })
        }
        onStateChanged = { running, port, primaryIp, ips, error ->
            emitEvent("CineLanServerStateChanged", Arguments.createMap().apply {
                putBoolean("running", running)
                putInt("port", port)
                putString("primaryIp", primaryIp)
                putArray("ips", stringListToWritable(ips))
                if (error != null) putString("error", error) else putNull("error")
            })
        }
    }

    override fun getName(): String = "CineLanServerModule"

    private fun emitEvent(name: String, params: WritableMap) {
        if (!reactContext.hasActiveReactInstance()) return
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(name, params)
    }

    private fun stringListToWritable(list: List<String>): WritableArray {
        val arr = Arguments.createArray()
        for (item in list) arr.pushString(item)
        return arr
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required for RN event emitter compatibility
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Required for RN event emitter compatibility
    }

    @ReactMethod
    fun getLocalIps(promise: Promise) {
        promise.resolve(stringListToWritable(CineLanWebSocketServer.listLocalIPv4Addresses()))
    }

    @ReactMethod
    fun startServer(options: ReadableMap?, promise: Promise) {
        val port = if (options != null && options.hasKey("port")) options.getInt("port") else 9876
        val serviceName = if (options != null && options.hasKey("serviceName")) {
            options.getString("serviceName") ?: "CineLAN-Host"
        } else "CineLAN-Host"

        Thread {
            val res = server.start(port, serviceName)
            val map = Arguments.createMap().apply {
                putBoolean("ok", res["ok"] == true)
                putInt("port", (res["port"] as? Number)?.toInt() ?: 0)
                putString("primaryIp", (res["primaryIp"] as? String) ?: "")
                @Suppress("UNCHECKED_CAST")
                putArray("ips", stringListToWritable((res["ips"] as? List<String>) ?: emptyList()))
                putString("wsUrl", (res["wsUrl"] as? String) ?: "")
                val err = res["error"] as? String
                if (err != null) putString("error", err)
            }
            promise.resolve(map)
        }.start()
    }

    @ReactMethod
    fun stopServer(promise: Promise) {
        server.stop()
        promise.resolve(true)
    }

    @ReactMethod
    fun sendToClient(clientId: String, text: String, promise: Promise) {
        promise.resolve(server.sendToClient(clientId, text))
    }

    @ReactMethod
    fun broadcast(text: String, promise: Promise) {
        promise.resolve(server.broadcast(text))
    }

    @ReactMethod
    fun disconnectClient(clientId: String, promise: Promise) {
        promise.resolve(server.disconnectClient(clientId))
    }

    @ReactMethod
    fun saveTextFile(fileName: String, content: String, promise: Promise) {
        try {
            val safeName = fileName.replace("/", "_")
            val base = reactContext.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS) ?: reactContext.filesDir
            val dir = File(base, "CineLAN_EDL")
            if (!dir.exists()) dir.mkdirs()
            val file = File(dir, safeName)
            file.writeText(content, Charsets.UTF_8)
            val map = Arguments.createMap().apply {
                putBoolean("ok", true)
                putString("filePath", file.absolutePath)
                putString("fileUri", file.toURI().toString())
            }
            promise.resolve(map)
        } catch (e: Exception) {
            val map = Arguments.createMap().apply {
                putBoolean("ok", false)
                putString("error", e.message ?: "写入失败")
            }
            promise.resolve(map)
        }
    }

    @ReactMethod
    fun savePhotoBase64(base64Data: String, fileName: String, promise: Promise) {
        try {
            val cleaned = base64Data.replace(Regex("^data:image/\\w+;base64,"), "")
            val bytes = Base64.decode(cleaned, Base64.DEFAULT)
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
                put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_DCIM}/CineLAN")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
            }
            val resolver = reactContext.contentResolver
            val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            if (uri == null) {
                promise.resolve(Arguments.createMap().apply {
                    putBoolean("ok", false)
                    putBoolean("savedToPhotos", false)
                    putString("error", "无法创建相册条目")
                })
                return
            }
            resolver.openOutputStream(uri)?.use { it.write(bytes) }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            }
            promise.resolve(Arguments.createMap().apply {
                putBoolean("ok", true)
                putBoolean("savedToPhotos", true)
            })
        } catch (e: Exception) {
            promise.resolve(Arguments.createMap().apply {
                putBoolean("ok", false)
                putBoolean("savedToPhotos", false)
                putString("error", e.message ?: "保存失败")
            })
        }
    }

    override fun invalidate() {
        server.stop()
        super.invalidate()
    }
}
