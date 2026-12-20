package com.cinelan.cinecamera

import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.os.Build

/**
 * Multi-vendor Android Camera2 API Capability Profiler & Pro Manual Controller.
 * Gracefully adapts across LEGACY / LIMITED / FULL / LEVEL_3 Android phones (Xiaomi, Huawei,
 * OPPO, vivo, Samsung, Pixel), using logical multi-camera CONTROL_ZOOM_RATIO when vendors
 * hide physical ultra-wide / telephoto IDs.
 */
data class AndroidCameraCapabilities(
    val hardwareLevel: String,
    val supportsManualSensor: Boolean,
    val supportsManualFocus: Boolean,
    val isoRange: Pair<Int, Int>,
    val shutterDenominatorRange: Pair<Int, Int>,
    val zoomRange: Pair<Float, Float>,
    val fpsOptions: List<Int>,
    val supportsFlash: Boolean
)

class CineCamera2Controller(context: Context) {
    private val cameraManager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager

    fun probeBackPrimaryCamera(): AndroidCameraCapabilities {
        val backId = cameraManager.cameraIdList.firstOrNull { id ->
            val chars = cameraManager.getCameraCharacteristics(id)
            chars.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK
        } ?: cameraManager.cameraIdList.first()

        val chars = cameraManager.getCameraCharacteristics(backId)
        val hwLevelInt = chars.get(CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL)
            ?: CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_LIMITED

        val hwLevel = when (hwLevelInt) {
            CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_3 -> "level3"
            CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_FULL -> "full"
            CameraCharacteristics.INFO_SUPPORTED_HARDWARE_LEVEL_LIMITED -> "limited"
            else -> "legacy"
        }

        val caps = chars.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES) ?: IntArray(0)
        val supportsManual = caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_MANUAL_SENSOR)

        val isoRangeObj = chars.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE)
        val isoRange = Pair(isoRangeObj?.lower ?: 100, isoRangeObj?.upper ?: 3200)

        val minFocus = chars.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) ?: 0f
        val supportsFocus = minFocus > 0f

        val zoomRange = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val zr = chars.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE)
            Pair(zr?.lower ?: 1.0f, zr?.upper ?: 8.0f)
        } else {
            val maxDigital = chars.get(CameraCharacteristics.SCALER_AVAILABLE_MAX_DIGITAL_ZOOM) ?: 4.0f
            Pair(1.0f, maxDigital)
        }

        val flash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true

        val fpsRanges = chars.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES) ?: emptyArray()
        val maxAeFps = fpsRanges.maxOfOrNull { it.upper } ?: 30
        val fpsList = mutableListOf(24, 30)
        if (maxAeFps >= 60) fpsList.add(60)
        if (maxAeFps >= 120) fpsList.add(120)

        return AndroidCameraCapabilities(
            hardwareLevel = hwLevel,
            supportsManualSensor = supportsManual,
            supportsManualFocus = supportsFocus,
            isoRange = isoRange,
            shutterDenominatorRange = Pair(24, 4000),
            zoomRange = zoomRange,
            fpsOptions = fpsList,
            supportsFlash = flash
        )
    }

    fun applyManualExposure(
        builder: CaptureRequest.Builder,
        iso: Int,
        shutterDenominator: Int,
        caps: AndroidCameraCapabilities
    ) {
        if (!caps.supportsManualSensor) return
        val clampedIso = iso.coerceIn(caps.isoRange.first, caps.isoRange.second)
        val exposureNs = (1_000_000_000L / shutterDenominator.coerceAtLeast(24))
        builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_OFF)
        builder.set(CaptureRequest.SENSOR_SENSITIVITY, clampedIso)
        builder.set(CaptureRequest.SENSOR_EXPOSURE_TIME, exposureNs)
    }

    fun applyZoomRatio(builder: CaptureRequest.Builder, zoom: Float, caps: AndroidCameraCapabilities) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val clamped = zoom.coerceIn(caps.zoomRange.first, caps.zoomRange.second)
            builder.set(CaptureRequest.CONTROL_ZOOM_RATIO, clamped)
        }
    }
}
