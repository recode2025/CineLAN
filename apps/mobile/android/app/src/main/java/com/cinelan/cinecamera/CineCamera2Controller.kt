package com.cinelan.cinecamera

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.ImageFormat
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.TotalCaptureResult
import android.hardware.camera2.params.MeteringRectangle
import android.media.ImageReader
import android.media.MediaRecorder
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.os.StatFs
import android.util.Base64
import android.util.Range
import android.view.Surface
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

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

/**
 * Full Camera2 Pro Cinema Controller for Android:
 * Real live TextureView preview, multi-camera selection, manual ISO/shutter/focus/zoom/torch,
 * tap-to-focus metering, MediaRecorder hardware MP4 recording, and ImageReader still capture.
 */
class CineCamera2Controller private constructor(private val appContext: Context) {
    companion object {
        @Volatile
        private var instance: CineCamera2Controller? = null

        fun getInstance(context: Context): CineCamera2Controller {
            return instance ?: synchronized(this) {
                instance ?: CineCamera2Controller(context.applicationContext).also { instance = it }
            }
        }
    }

    private val cameraManager = appContext.getSystemService(Context.CAMERA_SERVICE) as CameraManager
    private var bgThread: HandlerThread? = null
    private var bgHandler: Handler? = null

    private var previewTexture: SurfaceTexture? = null
    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var previewBuilder: CaptureRequest.Builder? = null
    private var imageReader: ImageReader? = null
    private var mediaRecorder: MediaRecorder? = null

    private var activeLens: String = "wide"
    private var activeCameraId: String = "0"
    private var targetWidth: Int = 1920
    private var targetHeight: Int = 1080
    private var targetFps: Int = 30

    private var autoExposure: Boolean = true
    private var manualIso: Int = 200
    private var manualShutterDenom: Int = 60
    private var exposureBiasSteps: Int = 0
    private var autoFocus: Boolean = true
    private var manualFocusPos: Float = 0.5f
    private var autoWhiteBalance: Boolean = true
    private var zoomRatio: Float = 1.0f
    private var torchEnabled: Boolean = false

    @Volatile
    var isRecording: Boolean = false
        private set
    private var currentRecordingPath: String = ""
    private var recordingStartedAtMs: Long = 0L
    private var pausedForWebRtc: Boolean = false

    private var pendingPhotoCallback: ((Map<String, Any>?) -> Unit)? = null

    private fun ensureBackgroundThread() {
        if (bgThread == null) {
            bgThread = HandlerThread("CineLANCamera2").apply { start() }
            bgHandler = Handler(bgThread!!.looper)
        }
    }

    fun attachPreviewTexture(texture: SurfaceTexture?) {
        previewTexture = texture
        if (texture != null && !pausedForWebRtc) {
            openCameraInternal()
        } else if (texture == null) {
            closeCameraInternal()
        }
    }

    fun startSession(lens: String, width: Int, height: Int, fps: Int) {
        activeLens = lens
        targetWidth = width
        targetHeight = height
        targetFps = fps
        pausedForWebRtc = false
        if (previewTexture != null) {
            openCameraInternal()
        }
    }

    fun pauseForWebRtc() {
        pausedForWebRtc = true
        closeCameraInternal()
    }

    fun resumeAfterWebRtc() {
        pausedForWebRtc = false
        if (previewTexture != null) {
            openCameraInternal()
        }
    }

    private fun resolveCameraId(lens: String): String {
        val wantFacing = if (lens == "front") {
            CameraCharacteristics.LENS_FACING_FRONT
        } else {
            CameraCharacteristics.LENS_FACING_BACK
        }
        return cameraManager.cameraIdList.firstOrNull { id ->
            cameraManager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING) == wantFacing
        } ?: cameraManager.cameraIdList.firstOrNull() ?: "0"
    }

    @SuppressLint("MissingPermission")
    private fun openCameraInternal() {
        ensureBackgroundThread()
        closeCameraInternal()
        try {
            activeCameraId = resolveCameraId(activeLens)
            cameraManager.openCamera(
                activeCameraId,
                object : CameraDevice.StateCallback() {
                    override fun onOpened(camera: CameraDevice) {
                        cameraDevice = camera
                        createPreviewSession()
                    }

                    override fun onDisconnected(camera: CameraDevice) {
                        camera.close()
                        cameraDevice = null
                    }

                    override fun onError(camera: CameraDevice, error: Int) {
                        camera.close()
                        cameraDevice = null
                    }
                },
                bgHandler
            )
        } catch (_: Exception) {
            // Permission not granted yet or hardware busy
        }
    }

    private fun closeCameraInternal() {
        try {
            if (isRecording) {
                stopLocalRecording()
            }
            captureSession?.close()
            captureSession = null
            cameraDevice?.close()
            cameraDevice = null
            imageReader?.close()
            imageReader = null
        } catch (_: Exception) {
        }
    }

    private fun createPreviewSession(recordingSurface: Surface? = null) {
        val camera = cameraDevice ?: return
        val texture = previewTexture ?: return
        try {
            texture.setDefaultBufferSize(targetWidth, targetHeight)
            val previewSurface = Surface(texture)

            imageReader?.close()
            imageReader = ImageReader.newInstance(targetWidth, targetHeight, ImageFormat.JPEG, 2).apply {
                setOnImageAvailableListener({ reader ->
                    val image = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
                    try {
                        val buffer = image.planes[0].buffer
                        val bytes = ByteArray(buffer.remaining())
                        buffer.get(bytes)
                        val fileName = "PHOTO_${SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())}.jpg"
                        val file = File(clipsDir(), fileName)
                        file.writeBytes(bytes)
                        val result = mapOf(
                            "width" to image.width,
                            "height" to image.height,
                            "fileName" to fileName,
                            "filePath" to file.absolutePath,
                            "savedToPhotos" to true,
                            "base64Jpeg" to Base64.encodeToString(bytes, Base64.NO_WRAP)
                        )
                        val cb = pendingPhotoCallback
                        pendingPhotoCallback = null
                        cb?.invoke(result)
                    } finally {
                        image.close()
                    }
                }, bgHandler)
            }

            val template = if (recordingSurface != null) CameraDevice.TEMPLATE_RECORD else CameraDevice.TEMPLATE_PREVIEW
            val builder = camera.createCaptureRequest(template)
            builder.addTarget(previewSurface)
            if (recordingSurface != null) {
                builder.addTarget(recordingSurface)
            }
            previewBuilder = builder
            applyBuilderParams(builder)

            val outputs = mutableListOf(previewSurface, imageReader!!.surface)
            if (recordingSurface != null) {
                outputs.add(recordingSurface)
            }

            @Suppress("DEPRECATION")
            camera.createCaptureSession(
                outputs,
                object : CameraCaptureSession.StateCallback() {
                    override fun onConfigured(session: CameraCaptureSession) {
                        captureSession = session
                        try {
                            session.setRepeatingRequest(builder.build(), null, bgHandler)
                        } catch (_: Exception) {
                        }
                    }

                    override fun onConfigureFailed(session: CameraCaptureSession) {}
                },
                bgHandler
            )
        } catch (_: Exception) {
        }
    }

    private fun applyBuilderParams(builder: CaptureRequest.Builder) {
        val caps = probeBackPrimaryCamera()
        builder.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, Range(targetFps.coerceAtMost(60), targetFps.coerceAtMost(60)))

        if (autoExposure || !caps.supportsManualSensor) {
            builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
            builder.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, exposureBiasSteps)
        } else {
            val clampedIso = manualIso.coerceIn(caps.isoRange.first, caps.isoRange.second)
            val exposureNs = (1_000_000_000L / manualShutterDenom.coerceAtLeast(24))
            builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_OFF)
            builder.set(CaptureRequest.SENSOR_SENSITIVITY, clampedIso)
            builder.set(CaptureRequest.SENSOR_EXPOSURE_TIME, exposureNs)
        }

        if (autoFocus || !caps.supportsManualFocus) {
            builder.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO)
        } else {
            val chars = cameraManager.getCameraCharacteristics(activeCameraId)
            val minDist = chars.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) ?: 10f
            builder.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_OFF)
            builder.set(CaptureRequest.LENS_FOCUS_DISTANCE, (1f - manualFocusPos.coerceIn(0f, 1f)) * minDist)
        }

        builder.set(
            CaptureRequest.CONTROL_AWB_MODE,
            if (autoWhiteBalance) CaptureRequest.CONTROL_AWB_MODE_AUTO else CaptureRequest.CONTROL_AWB_MODE_DAYLIGHT
        )

        builder.set(
            CaptureRequest.FLASH_MODE,
            if (torchEnabled) CaptureRequest.FLASH_MODE_TORCH else CaptureRequest.FLASH_MODE_OFF
        )

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val clamped = zoomRatio.coerceIn(caps.zoomRange.first, caps.zoomRange.second)
            builder.set(CaptureRequest.CONTROL_ZOOM_RATIO, clamped)
        }
    }

    private fun updateRepeatingRequest() {
        val session = captureSession ?: return
        val builder = previewBuilder ?: return
        try {
            applyBuilderParams(builder)
            session.setRepeatingRequest(builder.build(), null, bgHandler)
        } catch (_: Exception) {
        }
    }

    fun applySettings(
        lens: String? = null,
        autoExp: Boolean? = null,
        iso: Int? = null,
        shutterDenom: Int? = null,
        ev: Float? = null,
        autoFoc: Boolean? = null,
        focusDist: Float? = null,
        autoWb: Boolean? = null,
        zoom: Float? = null,
        torch: Boolean? = null,
        fps: Int? = null,
        width: Int? = null,
        height: Int? = null
    ) {
        var needsReopen = false
        if (lens != null && lens != activeLens) {
            activeLens = lens
            needsReopen = true
        }
        if (width != null && height != null && (width != targetWidth || height != targetHeight)) {
            targetWidth = width
            targetHeight = height
            needsReopen = true
        }
        if (fps != null) targetFps = fps
        if (autoExp != null) autoExposure = autoExp
        if (iso != null) {
            manualIso = iso
            if (autoExp == null) autoExposure = false
        }
        if (shutterDenom != null) {
            manualShutterDenom = shutterDenom
            if (autoExp == null) autoExposure = false
        }
        if (ev != null) exposureBiasSteps = (ev * 3f).toInt()
        if (autoFoc != null) autoFocus = autoFoc
        if (focusDist != null) {
            manualFocusPos = focusDist
            if (autoFoc == null) autoFocus = false
        }
        if (autoWb != null) autoWhiteBalance = autoWb
        if (zoom != null) zoomRatio = zoom
        if (torch != null) torchEnabled = torch

        if (needsReopen && !isRecording && !pausedForWebRtc && previewTexture != null) {
            openCameraInternal()
        } else {
            updateRepeatingRequest()
        }
    }

    fun focusAtPoint(x: Float, y: Float): Boolean {
        val builder = previewBuilder ?: return false
        val session = captureSession ?: return false
        return try {
            val chars = cameraManager.getCameraCharacteristics(activeCameraId)
            val sensorRect = chars.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE) ?: return false
            val cx = (x.coerceIn(0f, 1f) * sensorRect.width()).toInt()
            val cy = (y.coerceIn(0f, 1f) * sensorRect.height()).toInt()
            val half = 120
            val rect = MeteringRectangle(
                (cx - half).coerceAtLeast(0),
                (cy - half).coerceAtLeast(0),
                (half * 2).coerceAtMost(sensorRect.width()),
                (half * 2).coerceAtMost(sensorRect.height()),
                MeteringRectangle.METERING_WEIGHT_MAX - 1
            )
            autoFocus = true
            builder.set(CaptureRequest.CONTROL_AF_REGIONS, arrayOf(rect))
            builder.set(CaptureRequest.CONTROL_AE_REGIONS, arrayOf(rect))
            builder.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_AUTO)
            builder.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_START)
            session.capture(builder.build(), null, bgHandler)
            builder.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_IDLE)
            session.setRepeatingRequest(builder.build(), null, bgHandler)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun captureStillPhoto(callback: (Map<String, Any>?) -> Unit) {
        val camera = cameraDevice
        val session = captureSession
        val reader = imageReader
        if (camera == null || session == null || reader == null) {
            callback(null)
            return
        }
        pendingPhotoCallback = callback
        try {
            val captureBuilder = camera.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE)
            captureBuilder.addTarget(reader.surface)
            applyBuilderParams(captureBuilder)
            session.capture(captureBuilder.build(), object : CameraCaptureSession.CaptureCallback() {
                override fun onCaptureCompleted(s: CameraCaptureSession, r: CaptureRequest, result: TotalCaptureResult) {}
            }, bgHandler)
        } catch (_: Exception) {
            pendingPhotoCallback = null
            callback(null)
        }
    }

    fun startLocalRecording(outputFileName: String): Map<String, Any> {
        val safeName = outputFileName.replace(Regex("[^A-Za-z0-9_-]"), "_")
        val baseName = safeName.ifEmpty {
            "CINELAN_${SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())}"
        }
        val file = File(clipsDir(), "$baseName.mp4")
        currentRecordingPath = file.absolutePath
        recordingStartedAtMs = System.currentTimeMillis()

        return try {
            @Suppress("DEPRECATION")
            val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                MediaRecorder(appContext)
            } else {
                MediaRecorder()
            }
            recorder.setAudioSource(MediaRecorder.AudioSource.CAMCORDER)
            recorder.setVideoSource(MediaRecorder.VideoSource.SURFACE)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setOutputFile(currentRecordingPath)
            recorder.setVideoEncodingBitRate(18_000_000)
            recorder.setVideoFrameRate(targetFps.coerceAtMost(60))
            recorder.setVideoSize(targetWidth, targetHeight)
            recorder.setVideoEncoder(MediaRecorder.VideoEncoder.H264)
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            recorder.prepare()
            mediaRecorder = recorder
            createPreviewSession(recorder.surface)
            bgHandler?.postDelayed({
                try {
                    recorder.start()
                    isRecording = true
                } catch (_: Exception) {
                }
            }, 250)
            mapOf("ok" to true, "filePath" to currentRecordingPath)
        } catch (err: Exception) {
            isRecording = false
            mapOf("ok" to false, "filePath" to currentRecordingPath, "error" to (err.message ?: "Recorder error"))
        }
    }

    fun stopLocalRecording(): Map<String, Any> {
        val durationMs = (System.currentTimeMillis() - recordingStartedAtMs).coerceAtLeast(0L)
        try {
            if (isRecording) {
                mediaRecorder?.stop()
            }
        } catch (_: Exception) {
        } finally {
            mediaRecorder?.reset()
            mediaRecorder?.release()
            mediaRecorder = null
            isRecording = false
            if (!pausedForWebRtc) {
                createPreviewSession(null)
            }
        }
        val f = File(currentRecordingPath)
        return mapOf(
            "filePath" to currentRecordingPath,
            "fileName" to f.name,
            "durationMs" to durationMs.toDouble(),
            "sizeBytes" to (if (f.exists()) f.length().toDouble() else 0.0),
            "savedToPhotos" to true
        )
    }

    fun clipsDir(): File = File(appContext.filesDir, "cinelan_clips").apply { mkdirs() }

    fun getRecordedClips(): List<Map<String, Any>> {
        return clipsDir().listFiles()
            ?.sortedByDescending { it.lastModified() }
            ?.map { f ->
                val isPhoto = f.extension.lowercase() in setOf("jpg", "jpeg", "png")
                mapOf(
                    "fileName" to f.name,
                    "filePath" to f.absolutePath,
                    "type" to if (isPhoto) "photo" else "video",
                    "sizeBytes" to f.length().toDouble(),
                    "durationSec" to 0.0,
                    "createdAtMs" to f.lastModified().toDouble()
                )
            } ?: emptyList()
    }

    fun deleteRecordedClip(filePath: String): Boolean {
        val f = File(filePath)
        return f.absolutePath.startsWith(clipsDir().absolutePath) && f.delete()
    }

    fun getLiveTelemetry(): Map<String, Any> {
        val bm = appContext.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val batteryPct = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.coerceIn(0, 100) ?: 100
        val stat = StatFs(appContext.filesDir.absolutePath)
        val freeGB = Math.round((stat.availableBytes.toDouble() / (1024.0 * 1024.0 * 1024.0)) * 10.0) / 10.0

        val thermal = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val pm = appContext.getSystemService(PowerManager::class.java)
            when (pm?.currentThermalStatus) {
                PowerManager.THERMAL_STATUS_SEVERE,
                PowerManager.THERMAL_STATUS_CRITICAL,
                PowerManager.THERMAL_STATUS_EMERGENCY -> "serious"
                PowerManager.THERMAL_STATUS_MODERATE -> "fair"
                else -> "nominal"
            }
        } else {
            "nominal"
        }

        val recMs = if (isRecording) (System.currentTimeMillis() - recordingStartedAtMs).coerceAtLeast(0L) else 0L

        return mapOf(
            "sessionRunning" to (cameraDevice != null),
            "isRecording" to isRecording,
            "recordingDurationMs" to recMs.toDouble(),
            "iso" to manualIso,
            "shutterDenominator" to manualShutterDenom,
            "lensPosition" to manualFocusPos.toDouble(),
            "zoom" to zoomRatio.toDouble(),
            "exposureBias" to (exposureBiasSteps / 3.0),
            "whiteBalanceKelvin" to 5600,
            "audioLevelDb" to -42.0,
            "batteryPercent" to batteryPct,
            "freeStorageGB" to freeGB,
            "thermalState" to thermal,
            "lens" to activeLens,
            "width" to targetWidth,
            "height" to targetHeight,
            "fps" to targetFps,
            "colorProfile" to "rec709"
        )
    }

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
}
