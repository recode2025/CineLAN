package com.cinelan.cinecamera

import android.Manifest
import android.content.pm.PackageManager
import android.view.WindowManager
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule

class CineCameraModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val controller = CineCamera2Controller.getInstance(reactContext)

    init {
        controller.onOrientationChanged = { orientation ->
            emitEvent("CineCameraOrientationChanged", Arguments.createMap().apply {
                putString("orientation", orientation)
            })
        }
        controller.onRecordingFinished = { info ->
            emitEvent("CineCameraRecordingFinished", mapToWritable(info))
        }
    }

    private fun emitEvent(name: String, params: WritableMap) {
        if (reactContext.hasActiveReactInstance()) {
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(name, params)
        }
    }

    private fun mapToWritable(map: Map<String, Any?>): WritableMap {
        val out = Arguments.createMap()
        for ((k, v) in map) {
            when (v) {
                null -> out.putNull(k)
                is Boolean -> out.putBoolean(k, v)
                is Int -> out.putInt(k, v)
                is Long -> out.putDouble(k, v.toDouble())
                is Float -> out.putDouble(k, v.toDouble())
                is Double -> out.putDouble(k, v)
                is String -> out.putString(k, v)
                else -> out.putString(k, v.toString())
            }
        }
        return out
    }

    override fun getName(): String = "CineCameraModule"

    @ReactMethod
    fun addListener(eventName: String) {}

    @ReactMethod
    fun removeListeners(count: Int) {}

    @ReactMethod
    fun setKeepAwake(enabled: Boolean, promise: Promise) {
        val activity = reactContext.currentActivity
        if (activity != null) {
            activity.runOnUiThread {
                if (enabled) {
                    activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
                promise.resolve(true)
            }
        } else {
            promise.resolve(true)
        }
    }

    @ReactMethod
    fun requestPermissions(promise: Promise) {
        val cam = ContextCompat.checkSelfPermission(reactContext, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        val mic = ContextCompat.checkSelfPermission(reactContext, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        promise.resolve(Arguments.createMap().apply {
            putString("camera", if (cam) "granted" else "denied")
            putString("microphone", if (mic) "granted" else "denied")
            putString("photos", "granted")
        })
    }

    private fun optString(map: ReadableMap, key: String): String? =
        if (map.hasKey(key) && !map.isNull(key)) map.getString(key) else null

    private fun optInt(map: ReadableMap, key: String): Int? =
        if (map.hasKey(key) && !map.isNull(key)) map.getInt(key) else null

    private fun optDouble(map: ReadableMap, key: String): Double? =
        if (map.hasKey(key) && !map.isNull(key)) map.getDouble(key) else null

    private fun optBoolean(map: ReadableMap, key: String): Boolean? =
        if (map.hasKey(key) && !map.isNull(key)) map.getBoolean(key) else null

    @ReactMethod
    fun startSession(options: ReadableMap, promise: Promise) {
        val position = optString(options, "position")
            ?: if (optString(options, "lens") == "front") "front" else "back"
        val mode = optString(options, "mode") ?: "video"
        val width = optInt(options, "width") ?: 1920
        val height = optInt(options, "height") ?: 1080
        val fps = optInt(options, "fps") ?: 30
        val colorProfile = optString(options, "colorProfile") ?: "rec709"
        controller.startSession(position, mode, width, height, fps, colorProfile) { ok, err ->
            promise.resolve(Arguments.createMap().apply {
                putBoolean("ok", ok)
                if (err != null) putString("error", err) else putNull("error")
            })
        }
    }

    @ReactMethod
    fun setCaptureMode(mode: String, promise: Promise) {
        promise.resolve(controller.setCaptureMode(mode))
    }

    @ReactMethod
    fun pauseSessionForWebRtc(promise: Promise) {
        controller.pauseForWebRtc()
        promise.resolve(true)
    }

    @ReactMethod
    fun resumeSessionAfterWebRtc(promise: Promise) {
        controller.resumeAfterWebRtc()
        promise.resolve(true)
    }

    @ReactMethod
    fun probeCapabilities(promise: Promise) {
        try {
            val caps = controller.probeBackPrimaryCamera()
            val map = Arguments.createMap().apply {
                putString("hardwareLevel", caps.hardwareLevel)
                putArray("lenses", Arguments.createArray().apply {
                    caps.lenses.forEach { pushString(it) }
                })
                putArray("zoomPresets", Arguments.createArray().apply {
                    caps.zoomPresets.forEach { pushDouble(it) }
                })
                putBoolean("hasFrontCamera", caps.hasFrontCamera)
                putArray("isoRange", Arguments.createArray().apply {
                    pushInt(caps.isoRange.first)
                    pushInt(caps.isoRange.second)
                })
                putArray("shutterRange", Arguments.createArray().apply {
                    pushInt(caps.shutterDenominatorRange.first)
                    pushInt(caps.shutterDenominatorRange.second)
                })
                putArray("zoomRange", Arguments.createArray().apply {
                    pushDouble(caps.zoomRange.first.toDouble())
                    pushDouble(caps.zoomRange.second.toDouble())
                })
                putArray("fpsOptions", Arguments.createArray().apply {
                    caps.fpsOptions.forEach { pushInt(it) }
                })
                putArray("resolutions", Arguments.createArray().apply {
                    pushMap(Arguments.createMap().apply { putInt("width", 1280); putInt("height", 720); putString("label", "720p HD") })
                    pushMap(Arguments.createMap().apply { putInt("width", 1920); putInt("height", 1080); putString("label", "1080p FHD") })
                    pushMap(Arguments.createMap().apply { putInt("width", 3840); putInt("height", 2160); putString("label", "4K UHD") })
                })
                putBoolean("supportsManualExposure", caps.supportsManualSensor)
                putBoolean("supportsManualFocus", caps.supportsManualFocus)
                putBoolean("supportsManualWhiteBalance", caps.supportsManualWb)
                putBoolean("supportsTorch", caps.supportsFlash)
                putBoolean("supportsAppleLog", false)
                putBoolean("supportsProRes", false)
                putBoolean("supportsZslPhoto", true)
            }
            promise.resolve(map)
        } catch (err: Exception) {
            promise.reject("CAMERA2_PROBE_ERR", err.message, err)
        }
    }

    @ReactMethod
    fun applySettings(settings: ReadableMap, promise: Promise) {
        val resMap = if (settings.hasKey("resolution") && !settings.isNull("resolution")) settings.getMap("resolution") else null
        controller.applySettings(
            position = optString(settings, "position"),
            lens = optString(settings, "lens"),
            autoExp = optBoolean(settings, "autoExposure"),
            iso = optInt(settings, "iso"),
            shutterDenom = optInt(settings, "shutterDenominator"),
            ev = optDouble(settings, "exposureBias")?.toFloat(),
            autoFoc = optBoolean(settings, "autoFocus"),
            focusDist = optDouble(settings, "focusDistance")?.toFloat(),
            autoWb = optBoolean(settings, "autoWhiteBalance"),
            wbKelvin = optInt(settings, "whiteBalanceKelvin"),
            zoom = optDouble(settings, "zoom")?.toFloat(),
            torch = optBoolean(settings, "torch"),
            fps = optInt(settings, "fps"),
            width = resMap?.let { optInt(it, "width") },
            height = resMap?.let { optInt(it, "height") },
            stabilization = optString(settings, "stabilization"),
            codec = optString(settings, "codec"),
            colorProfile = optString(settings, "colorProfile")
        )
        promise.resolve(true)
    }

    @ReactMethod
    fun focusAtPoint(x: Double, y: Double, lock: Boolean, promise: Promise) {
        promise.resolve(controller.focusAtPoint(x.toFloat(), y.toFloat(), lock))
    }

    @ReactMethod
    fun setZoom(factor: Double, animated: Boolean, promise: Promise) {
        promise.resolve(controller.setZoom(factor.toFloat()).toDouble())
    }

    @ReactMethod
    fun setQrScanning(enabled: Boolean, promise: Promise) {
        promise.resolve(false)
    }

    @ReactMethod
    fun applyBeauty(settings: ReadableMap, promise: Promise) {
        promise.resolve(true)
    }

    @ReactMethod
    fun captureZslPhoto(applyBeauty: Boolean, includeBase64: Boolean, promise: Promise) {
        controller.captureStillPhoto(includeBase64) { result ->
            if (result == null) promise.resolve(null) else promise.resolve(mapToWritable(result))
        }
    }

    @ReactMethod
    fun startLocalIsoRecording(outputFileName: String, promise: Promise) {
        promise.resolve(mapToWritable(controller.startLocalRecording(outputFileName)))
    }

    @ReactMethod
    fun stopLocalIsoRecording(promise: Promise) {
        promise.resolve(mapToWritable(controller.stopLocalRecording()))
    }

    @ReactMethod
    fun getLiveTelemetry(promise: Promise) {
        promise.resolve(mapToWritable(controller.getLiveTelemetry()))
    }

    @ReactMethod
    fun getRecordedClips(promise: Promise) {
        val arr = Arguments.createArray()
        for (clip in controller.getRecordedClips()) {
            arr.pushMap(mapToWritable(clip))
        }
        promise.resolve(arr)
    }

    @ReactMethod
    fun getClipThumbnail(filePath: String, promise: Promise) {
        val uri = controller.getClipThumbnail(filePath)
        if (uri != null) promise.resolve(uri) else promise.resolve(null)
    }

    @ReactMethod
    fun deleteRecordedClip(filePath: String, promise: Promise) {
        promise.resolve(controller.deleteRecordedClip(filePath))
    }

    @ReactMethod
    fun getDeviceThermalState(promise: Promise) {
        val state = controller.getLiveTelemetry()["thermalState"] as? String ?: "nominal"
        promise.resolve(state)
    }
}
