package com.cinelan.cinecamera

import android.Manifest
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap

class CineCameraModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val controller = CineCamera2Controller.getInstance(reactContext)

    override fun getName(): String = "CineCameraModule"

    @ReactMethod
    fun addListener(eventName: String) {}

    @ReactMethod
    fun removeListeners(count: Int) {}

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

    @ReactMethod
    fun startSession(options: ReadableMap, promise: Promise) {
        val lens = if (options.hasKey("lens")) options.getString("lens") ?: "wide" else "wide"
        val width = if (options.hasKey("width")) options.getInt("width") else 1920
        val height = if (options.hasKey("height")) options.getInt("height") else 1080
        val fps = if (options.hasKey("fps")) options.getInt("fps") else 30
        controller.startSession(lens, width, height, fps)
        promise.resolve(Arguments.createMap().apply {
            putBoolean("ok", true)
            putNull("error")
        })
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
                    pushString("ultra-wide")
                    pushString("wide")
                    pushString("telephoto")
                    pushString("front")
                })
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
                putBoolean("supportsManualWhiteBalance", caps.hardwareLevel == "full" || caps.hardwareLevel == "level3")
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
            lens = if (settings.hasKey("lens")) settings.getString("lens") else null,
            autoExp = if (settings.hasKey("autoExposure")) settings.getBoolean("autoExposure") else null,
            iso = if (settings.hasKey("iso")) settings.getInt("iso") else null,
            shutterDenom = if (settings.hasKey("shutterDenominator")) settings.getInt("shutterDenominator") else null,
            ev = if (settings.hasKey("exposureBias")) settings.getDouble("exposureBias").toFloat() else null,
            autoFoc = if (settings.hasKey("autoFocus")) settings.getBoolean("autoFocus") else null,
            focusDist = if (settings.hasKey("focusDistance")) settings.getDouble("focusDistance").toFloat() else null,
            autoWb = if (settings.hasKey("autoWhiteBalance")) settings.getBoolean("autoWhiteBalance") else null,
            zoom = if (settings.hasKey("zoom")) settings.getDouble("zoom").toFloat() else null,
            torch = if (settings.hasKey("torch")) settings.getBoolean("torch") else null,
            fps = if (settings.hasKey("fps")) settings.getInt("fps") else null,
            width = resMap?.getInt("width"),
            height = resMap?.getInt("height")
        )
        promise.resolve(true)
    }

    @ReactMethod
    fun focusAtPoint(x: Double, y: Double, promise: Promise) {
        promise.resolve(controller.focusAtPoint(x.toFloat(), y.toFloat()))
    }

    @ReactMethod
    fun setZoom(factor: Double, promise: Promise) {
        controller.applySettings(zoom = factor.toFloat())
        promise.resolve(factor)
    }

    @ReactMethod
    fun setQrScanning(enabled: Boolean, promise: Promise) {
        promise.resolve(true)
    }

    @ReactMethod
    fun applyBeauty(settings: ReadableMap, promise: Promise) {
        promise.resolve(true)
    }

    @ReactMethod
    fun captureZslPhoto(applyBeauty: Boolean, promise: Promise) {
        controller.captureStillPhoto { result ->
            if (result == null) {
                promise.resolve(null)
            } else {
                promise.resolve(Arguments.makeNativeMap(result))
            }
        }
    }

    @ReactMethod
    fun startLocalIsoRecording(outputFileName: String, promise: Promise) {
        promise.resolve(Arguments.makeNativeMap(controller.startLocalRecording(outputFileName)))
    }

    @ReactMethod
    fun stopLocalIsoRecording(promise: Promise) {
        promise.resolve(Arguments.makeNativeMap(controller.stopLocalRecording()))
    }

    @ReactMethod
    fun getLiveTelemetry(promise: Promise) {
        promise.resolve(Arguments.makeNativeMap(controller.getLiveTelemetry()))
    }

    @ReactMethod
    fun getRecordedClips(promise: Promise) {
        val arr = Arguments.createArray()
        for (clip in controller.getRecordedClips()) {
            arr.pushMap(Arguments.makeNativeMap(clip))
        }
        promise.resolve(arr)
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
