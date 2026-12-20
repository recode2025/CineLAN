package com.cinelan.cinecamera

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CameraMetadata
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.CaptureResult
import android.hardware.camera2.TotalCaptureResult
import android.hardware.camera2.params.MeteringRectangle
import android.media.ImageReader
import android.media.MediaMetadataRetriever
import android.media.MediaRecorder
import android.media.ThumbnailUtils
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.PowerManager
import android.os.StatFs
import android.provider.MediaStore
import android.util.Base64
import android.util.Range
import android.util.Size
import android.view.OrientationEventListener
import android.view.Surface
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

data class AndroidCameraCapabilities(
    val hardwareLevel: String,
    val lenses: List<String>,
    val zoomPresets: List<Double>,
    val hasFrontCamera: Boolean,
    val supportsManualSensor: Boolean,
    val supportsManualFocus: Boolean,
    val supportsManualWb: Boolean,
    val isoRange: Pair<Int, Int>,
    val shutterDenominatorRange: Pair<Int, Int>,
    val zoomRange: Pair<Float, Float>,
    val fpsOptions: List<Int>,
    val supportsFlash: Boolean
)

/**
 * Full Camera2 Pro Cinema Controller for Android:
 * - Logical multi-camera selection on back so CONTROL_ZOOM_RATIO switches physical lenses seamlessly.
 * - Physical focal-length zoom presets & live activeLens reporting via LOGICAL_MULTI_CAMERA_ACTIVE_PHYSICAL_ID.
 * - OrientationEventListener gravity tracking (works with auto-rotate OFF) for capture orientation & UI rotation.
 * - Photo mode (4:3 max JPEG) vs Video mode (sharp 16:9 high-bitrate MediaRecorder MP4).
 * - MediaStore gallery saving (DCIM/CineLAN) + local clip library + cached thumbnails.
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

    private val cameraLock = Any()
    private val cameraManager = appContext.getSystemService(Context.CAMERA_SERVICE) as CameraManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private var bgThread: HandlerThread? = null
    private var bgHandler: Handler? = null

    @Volatile private var cachedCharsId: String? = null
    @Volatile private var cachedChars: CameraCharacteristics? = null
    @Volatile private var cachedBackCapsId: String? = null
    @Volatile private var cachedBackCaps: AndroidCameraCapabilities? = null

    private var previewTexture: SurfaceTexture? = null
    private var previewViewWidth: Int = 0
    private var previewViewHeight: Int = 0
    private var previewBufferSize: Size = Size(1920, 1080)
    private var onPreviewSizeChanged: ((Size) -> Unit)? = null

    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var previewBuilder: CaptureRequest.Builder? = null
    private var imageReader: ImageReader? = null
    private var mediaRecorder: MediaRecorder? = null

    private var activePosition: String = "back" // "back" | "front"
    private var captureMode: String = "video" // "photo" | "video"
    private var activeCameraId: String = "0"
    private var targetWidth: Int = 1920
    private var targetHeight: Int = 1080
    private var targetFps: Int = 30
    private var currentCodec: String = "h264"
    private var currentColorProfile: String = "rec709"
    private var currentStabilization: String = "standard"

    private var autoExposure: Boolean = true
    private var manualIso: Int = 200
    private var manualShutterDenom: Int = 60
    private var exposureBiasEv: Float = 0f
    private var autoFocus: Boolean = true
    private var afLocked: Boolean = false
    private var manualFocusPos: Float = 0.5f
    private var autoWhiteBalance: Boolean = true
    private var whiteBalanceKelvin: Int = 5600
    private var zoomRatio: Float = 1.0f
    private var torchEnabled: Boolean = false

    // Live telemetry populated from CaptureResults
    @Volatile private var measuredIso: Int = 200
    @Volatile private var measuredShutterDenom: Int = 60
    @Volatile private var measuredFocusPos: Float = 0.5f
    @Volatile private var measuredZoom: Float = 1.0f
    @Volatile private var activePhysicalLens: String = "wide"
    @Volatile private var currentOrientation: String = "portrait"
    @Volatile private var currentOrientationDeg: Int = 0

    // Physical ID -> lens label map for logical multi-camera
    private var physicalLensMap: Map<String, String> = emptyMap()

    @Volatile var isRecording: Boolean = false
        private set
    private var currentRecordingPath: String = ""
    private var recordingStartedAtMs: Long = 0L
    private var pausedForWebRtc: Boolean = false

    private var pendingPhotoCallback: ((Map<String, Any?>?) -> Unit)? = null
    private var pendingPhotoIncludeBase64: Boolean = false

    var onOrientationChanged: ((String) -> Unit)? = null
    var onRecordingFinished: ((Map<String, Any?>) -> Unit)? = null

    private val orientationListener = object : OrientationEventListener(appContext) {
        override fun onOrientationChanged(deg: Int) {
            if (deg == ORIENTATION_UNKNOWN) return
            val (nextName, nextDeg) = when {
                deg >= 325 || deg < 35 -> "portrait" to 0
                deg in 55..125 -> "landscapeRight" to 90
                deg in 145..215 -> "portraitUpsideDown" to 180
                deg in 235..305 -> "landscapeLeft" to 270
                else -> return // hysteresis band
            }
            if (nextName != currentOrientation) {
                currentOrientation = nextName
                currentOrientationDeg = nextDeg
                mainHandler.post { onOrientationChanged?.invoke(nextName) }
            }
        }
    }

    init {
        mainHandler.post {
            try {
                if (orientationListener.canDetectOrientation()) {
                    orientationListener.enable()
                }
            } catch (_: Exception) {
                // Device lacks accelerometer / orientation sensor
            }
        }
    }

    private fun getCharacteristicsSafe(cameraId: String): CameraCharacteristics? {
        if (cachedCharsId == cameraId && cachedChars != null) return cachedChars
        return try {
            val c = cameraManager.getCameraCharacteristics(cameraId)
            cachedCharsId = cameraId
            cachedChars = c
            c
        } catch (_: Exception) {
            null
        }
    }

    private fun selectSupportedFpsRange(chars: CameraCharacteristics, wantedFps: Int): Range<Int> {
        val ranges = chars.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES)
        if (ranges == null || ranges.isEmpty()) return Range(wantedFps, wantedFps)
        // Prefer exact fixed range [fps, fps], then tightest range covering wantedFps
        ranges.firstOrNull { it.lower == wantedFps && it.upper == wantedFps }?.let { return it }
        ranges.filter { it.upper == wantedFps }.minByOrNull { it.upper - it.lower }?.let { return it }
        return ranges.minByOrNull { abs(it.upper - wantedFps) * 10 + (it.upper - it.lower) } ?: ranges[0]
    }

    private fun ensureBackgroundThread() {
        if (bgThread == null) {
            bgThread = HandlerThread("CineLANCamera2").apply { start() }
            bgHandler = Handler(bgThread!!.looper)
        }
    }

    fun attachPreviewTexture(
        texture: SurfaceTexture?,
        viewW: Int,
        viewH: Int,
        sizeChangedCb: ((Size) -> Unit)? = null
    ) {
        previewTexture = texture
        previewViewWidth = viewW
        previewViewHeight = viewH
        onPreviewSizeChanged = sizeChangedCb
        if (texture != null && !pausedForWebRtc) {
            openCameraInternal()
        } else if (texture == null) {
            closeCameraInternal()
        }
    }

    fun updatePreviewViewSize(viewW: Int, viewH: Int) {
        previewViewWidth = viewW
        previewViewHeight = viewH
    }

    fun getCurrentPreviewBufferSize(): Size = previewBufferSize
    fun getActivePosition(): String = activePosition

    fun startSession(
        position: String,
        mode: String,
        width: Int,
        height: Int,
        fps: Int,
        colorProfile: String,
        callback: (Boolean, String?) -> Unit
    ) {
        activePosition = if (position == "front") "front" else "back"
        captureMode = if (mode == "photo") "photo" else "video"
        targetWidth = width
        targetHeight = height
        targetFps = fps
        currentColorProfile = colorProfile
        pausedForWebRtc = false
        if (previewTexture != null) {
            openCameraInternal(callback)
        } else {
            callback(true, null)
        }
    }

    fun setCaptureMode(mode: String): Boolean {
        val norm = if (mode == "photo") "photo" else "video"
        if (norm == captureMode) return true
        if (isRecording) return false
        captureMode = norm
        if (!pausedForWebRtc && cameraDevice != null && previewTexture != null) {
            createPreviewSession(null)
        }
        return true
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

    private fun resolveBestCameraId(position: String): String {
        return try {
            val idList = cameraManager.cameraIdList
            if (idList.isEmpty()) return "0"
            val wantFacing = if (position == "front") {
                CameraCharacteristics.LENS_FACING_FRONT
            } else {
                CameraCharacteristics.LENS_FACING_BACK
            }
            val candidates = idList.filter { id ->
                try {
                    cameraManager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING) == wantFacing
                } catch (_: Exception) {
                    false
                }
            }
            if (candidates.isEmpty()) return idList.first()
            if (position == "back") {
                // Prefer LOGICAL_MULTI_CAMERA so CONTROL_ZOOM_RATIO switches physical lenses seamlessly
                val logical = candidates.firstOrNull { id ->
                    val caps = try {
                        cameraManager.getCameraCharacteristics(id)
                            .get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES)
                    } catch (_: Exception) {
                        null
                    } ?: IntArray(0)
                    caps.contains(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_LOGICAL_MULTI_CAMERA)
                }
                if (logical != null) return logical
            }
            candidates.first()
        } catch (_: Exception) {
            "0"
        }
    }

    private fun buildPhysicalLensMap(cameraId: String): Map<String, String> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return emptyMap()
        return try {
            val chars = cameraManager.getCameraCharacteristics(cameraId)
            val physIds = chars.physicalCameraIds
            if (physIds.isEmpty()) return emptyMap()
            val focalLengths = physIds.mapNotNull { pid ->
                val pc = cameraManager.getCameraCharacteristics(pid)
                val fl = pc.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS)?.firstOrNull()
                if (fl != null && fl > 0f) pid to fl else null
            }.sortedBy { it.second }
            if (focalLengths.isEmpty()) return emptyMap()
            val minF = focalLengths.first().second
            val maxF = focalLengths.last().second
            focalLengths.associate { (pid, f) ->
                val label = when {
                    focalLengths.size >= 3 && abs(f - minF) < 0.1f -> "ultra-wide"
                    focalLengths.size >= 2 && abs(f - maxF) < 0.1f && maxF / minF >= 1.8f -> "telephoto"
                    focalLengths.size == 2 && abs(f - minF) < 0.1f && maxF / minF >= 1.5f -> "ultra-wide"
                    else -> "wide"
                }
                pid to label
            }
        } catch (_: Exception) {
            emptyMap()
        }
    }

    private fun computeZoomPresetsForBack(cameraId: String): Pair<List<Double>, Pair<Float, Float>> {
        val chars = cameraManager.getCameraCharacteristics(cameraId)
        val zr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            chars.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE)
        } else null
        val lower = zr?.lower ?: 1.0f
        val upper = min(zr?.upper ?: (chars.get(CameraCharacteristics.SCALER_AVAILABLE_MAX_DIGITAL_ZOOM) ?: 4.0f), 15.0f)

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return listOf(1.0, 2.0) to (1.0f to upper)
        }

        val presets = mutableListOf<Double>()
        if (lower < 0.9f) {
            presets.add((round(lower * 10.0) / 10.0).coerceAtLeast(0.5))
        }
        presets.add(1.0)
        if (upper >= 2.0f) presets.add(2.0)

        // Add optical telephoto ratios derived from physical focal lengths relative to wide
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val physIds = chars.physicalCameraIds
            val focals = physIds.mapNotNull { pid ->
                try {
                    cameraManager.getCameraCharacteristics(pid)
                        .get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS)?.firstOrNull()
                } catch (_: Exception) { null }
            }.sorted()
            if (focals.size >= 2) {
                val wideFocal = if (lower < 0.9f && focals.size >= 2) focals[1] else focals[0]
                for (f in focals) {
                    if (wideFocal > 0f && f / wideFocal >= 1.7f) {
                        val ratio = round((f / wideFocal) * 2.0) / 2.0
                        if (ratio <= upper) presets.add(ratio)
                    }
                }
            }
        }

        val unique = mutableListOf<Double>()
        for (p in presets.sorted()) {
            if (unique.isEmpty() || abs(unique.last() - p) > 0.15) {
                unique.add(p)
            }
        }
        return unique to (lower to upper)
    }

    @SuppressLint("MissingPermission")
    private fun openCameraInternal(callback: ((Boolean, String?) -> Unit)? = null) {
        val granted = ContextCompat.checkSelfPermission(
            appContext,
            Manifest.permission.CAMERA
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            callback?.let { mainHandler.post { it(false, "未授予相机权限") } }
            return
        }
        synchronized(cameraLock) {
            ensureBackgroundThread()
            closeCameraInternalLocked()
            try {
                activeCameraId = resolveBestCameraId(activePosition)
                cachedCharsId = null
                cachedChars = null
                physicalLensMap = if (activePosition == "back") buildPhysicalLensMap(activeCameraId) else emptyMap()
                activePhysicalLens = if (activePosition == "front") "front" else "wide"

                cameraManager.openCamera(
                    activeCameraId,
                    object : CameraDevice.StateCallback() {
                        override fun onOpened(camera: CameraDevice) {
                            synchronized(cameraLock) {
                                cameraDevice = camera
                            }
                            createPreviewSession(null)
                            callback?.let { mainHandler.post { it(true, null) } }
                        }

                        override fun onDisconnected(camera: CameraDevice) {
                            synchronized(cameraLock) {
                                try { camera.close() } catch (_: Exception) {}
                                if (cameraDevice === camera) cameraDevice = null
                            }
                        }

                        override fun onError(camera: CameraDevice, error: Int) {
                            synchronized(cameraLock) {
                                try { camera.close() } catch (_: Exception) {}
                                if (cameraDevice === camera) cameraDevice = null
                            }
                            callback?.let { mainHandler.post { it(false, "Camera2 error code $error") } }
                        }
                    },
                    bgHandler
                )
            } catch (err: Exception) {
                callback?.let { mainHandler.post { it(false, err.message ?: "无法打开相机") } }
            }
        }
    }

    private fun closeCameraInternal() {
        synchronized(cameraLock) {
            closeCameraInternalLocked()
        }
    }

    private fun closeCameraInternalLocked() {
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

    private fun chooseBestSize(choices: Array<Size>, targetW: Int, targetH: Int, prefer4x3: Boolean): Size {
        if (choices.isEmpty()) return Size(targetW, targetH)
        val wantedRatio = if (prefer4x3) (4.0 / 3.0) else (16.0 / 9.0)
        val matching = choices.filter {
            val r = it.width.toDouble() / it.height.toDouble()
            abs(r - wantedRatio) < 0.08
        }
        val pool = if (matching.isNotEmpty()) matching else choices.toList()
        return if (prefer4x3) {
            pool.maxByOrNull { it.width.toLong() * it.height.toLong() } ?: pool.first()
        } else {
            pool.minByOrNull { abs(it.width - targetW) + abs(it.height - targetH) } ?: pool.first()
        }
    }

    private fun createPreviewSession(
        recordingSurface: Surface?,
        onConfiguredCallback: ((Boolean, String?) -> Unit)? = null
    ) {
        val camera = cameraDevice ?: run {
            onConfiguredCallback?.invoke(false, "相机未就绪")
            return
        }
        val texture = previewTexture ?: run {
            onConfiguredCallback?.invoke(false, "预览表面未就绪")
            return
        }
        try {
            val chars = getCharacteristicsSafe(activeCameraId) ?: run {
                onConfiguredCallback?.invoke(false, "无法读取相机参数")
                return
            }
            val map = chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
            val prefer4x3 = (captureMode == "photo" && recordingSurface == null)

            val previewSizes = map?.getOutputSizes(SurfaceTexture::class.java) ?: emptyArray()
            val chosenPreview = chooseBestSize(previewSizes, targetWidth, targetHeight, prefer4x3)
            previewBufferSize = chosenPreview
            texture.setDefaultBufferSize(chosenPreview.width, chosenPreview.height)
            mainHandler.post { onPreviewSizeChanged?.invoke(chosenPreview) }
            val previewSurface = Surface(texture)

            val jpegSizes = map?.getOutputSizes(ImageFormat.JPEG) ?: emptyArray()
            val chosenPhoto = chooseBestSize(jpegSizes, targetWidth, targetHeight, true)

            imageReader?.close()
            imageReader = ImageReader.newInstance(chosenPhoto.width, chosenPhoto.height, ImageFormat.JPEG, 2).apply {
                setOnImageAvailableListener({ reader ->
                    val image = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
                    try {
                        val buffer = image.planes[0].buffer
                        val bytes = ByteArray(buffer.remaining())
                        buffer.get(bytes)
                        val fileName = "PHOTO_${SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())}.jpg"
                        val file = File(clipsDir(), fileName)
                        file.writeBytes(bytes)
                        val saved = savePhotoToMediaStore(file, fileName)

                        var b64 = ""
                        if (pendingPhotoIncludeBase64) {
                            val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                            if (bmp != null) {
                                val scaled = scaleBitmapMaxEdge(bmp, 2048)
                                val baos = ByteArrayOutputStream()
                                scaled.compress(Bitmap.CompressFormat.JPEG, 88, baos)
                                b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                            }
                        }

                        val result = mapOf<String, Any?>(
                            "width" to image.width,
                            "height" to image.height,
                            "fileName" to fileName,
                            "filePath" to file.absolutePath,
                            "savedToPhotos" to saved,
                            "base64Jpeg" to b64
                        )
                        val cb = pendingPhotoCallback
                        pendingPhotoCallback = null
                        mainHandler.post { cb?.invoke(result) }
                    } finally {
                        image.close()
                    }
                }, bgHandler)
            }

            val template = if (recordingSurface != null) CameraDevice.TEMPLATE_RECORD else CameraDevice.TEMPLATE_PREVIEW
            val builder = camera.createCaptureRequest(template)
            builder.addTarget(previewSurface)
            if (recordingSurface != null) builder.addTarget(recordingSurface)
            previewBuilder = builder
            applyBuilderParams(builder)

            val outputs = mutableListOf(previewSurface, imageReader!!.surface)
            if (recordingSurface != null) outputs.add(recordingSurface)

            @Suppress("DEPRECATION")
            camera.createCaptureSession(
                outputs,
                object : CameraCaptureSession.StateCallback() {
                    override fun onConfigured(session: CameraCaptureSession) {
                        captureSession = session
                        try {
                            session.setRepeatingRequest(builder.build(), repeatingCallback, bgHandler)
                            onConfiguredCallback?.invoke(true, null)
                        } catch (e: Exception) {
                            onConfiguredCallback?.invoke(false, e.message)
                        }
                    }

                    override fun onConfigureFailed(session: CameraCaptureSession) {
                        onConfiguredCallback?.invoke(false, "Camera2 会话配置失败")
                    }
                },
                bgHandler
            )
        } catch (e: Exception) {
            onConfiguredCallback?.invoke(false, e.message)
        }
    }

    private val repeatingCallback = object : CameraCaptureSession.CaptureCallback() {
        override fun onCaptureCompleted(
            session: CameraCaptureSession,
            request: CaptureRequest,
            result: TotalCaptureResult
        ) {
            result.get(CaptureResult.SENSOR_SENSITIVITY)?.let { measuredIso = it }
            result.get(CaptureResult.SENSOR_EXPOSURE_TIME)?.let { ns ->
                if (ns > 0) measuredShutterDenom = max(1, (1_000_000_000L / ns).toInt())
            }
            result.get(CaptureResult.LENS_FOCUS_DISTANCE)?.let { diopters ->
                val minD = getCharacteristicsSafe(activeCameraId)
                    ?.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) ?: 10f
                if (minD > 0f) measuredFocusPos = (1f - (diopters / minD)).coerceIn(0f, 1f)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                result.get(CaptureResult.CONTROL_ZOOM_RATIO)?.let { measuredZoom = it }
            }
            if (activePosition == "front") {
                activePhysicalLens = "front"
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val physId = result.get(CaptureResult.LOGICAL_MULTI_CAMERA_ACTIVE_PHYSICAL_ID)
                if (physId != null && physicalLensMap.containsKey(physId)) {
                    activePhysicalLens = physicalLensMap[physId] ?: "wide"
                } else {
                    activePhysicalLens = when {
                        measuredZoom < 0.85f -> "ultra-wide"
                        measuredZoom >= 2.5f -> "telephoto"
                        else -> "wide"
                    }
                }
            } else {
                activePhysicalLens = when {
                    measuredZoom < 0.85f -> "ultra-wide"
                    measuredZoom >= 2.5f -> "telephoto"
                    else -> "wide"
                }
            }
        }
    }

    private fun applyBuilderParams(builder: CaptureRequest.Builder) {
        val chars = getCharacteristicsSafe(activeCameraId) ?: return
        val caps = probeBackPrimaryCamera()
        val fpsRange = selectSupportedFpsRange(chars, targetFps.coerceIn(24, 60))
        builder.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, fpsRange)

        if (autoExposure || !caps.supportsManualSensor) {
            builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
            val compStep = chars.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_STEP)?.toFloat() ?: 0.333f
            val compRange = chars.get(CameraCharacteristics.CONTROL_AE_COMPENSATION_RANGE)
            val rawSteps = if (compStep > 0f) round(exposureBiasEv / compStep).toInt() else 0
            val steps = if (compRange != null) rawSteps.coerceIn(compRange.lower, compRange.upper) else rawSteps
            builder.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, steps)
            builder.set(CaptureRequest.CONTROL_AE_LOCK, afLocked)
        } else {
            val clampedIso = manualIso.coerceIn(caps.isoRange.first, caps.isoRange.second)
            val exposureNs = (1_000_000_000L / manualShutterDenom.coerceAtLeast(24))
            builder.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_OFF)
            builder.set(CaptureRequest.SENSOR_SENSITIVITY, clampedIso)
            builder.set(CaptureRequest.SENSOR_EXPOSURE_TIME, exposureNs)
        }

        if (afLocked) {
            builder.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_AUTO)
        } else if (autoFocus || !caps.supportsManualFocus) {
            builder.set(
                CaptureRequest.CONTROL_AF_MODE,
                if (captureMode == "photo") CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE
                else CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO
            )
        } else {
            val minDist = chars.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) ?: 10f
            builder.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_OFF)
            builder.set(CaptureRequest.LENS_FOCUS_DISTANCE, (1f - manualFocusPos.coerceIn(0f, 1f)) * minDist)
        }

        if (autoWhiteBalance) {
            builder.set(CaptureRequest.CONTROL_AWB_MODE, CaptureRequest.CONTROL_AWB_MODE_AUTO)
        } else {
            val awbMode = when {
                whiteBalanceKelvin <= 3000 -> CaptureRequest.CONTROL_AWB_MODE_INCANDESCENT
                whiteBalanceKelvin <= 4200 -> CaptureRequest.CONTROL_AWB_MODE_FLUORESCENT
                whiteBalanceKelvin <= 5800 -> CaptureRequest.CONTROL_AWB_MODE_DAYLIGHT
                whiteBalanceKelvin <= 6600 -> CaptureRequest.CONTROL_AWB_MODE_CLOUDY_DAYLIGHT
                else -> CaptureRequest.CONTROL_AWB_MODE_SHADE
            }
            builder.set(CaptureRequest.CONTROL_AWB_MODE, awbMode)
        }

        builder.set(
            CaptureRequest.FLASH_MODE,
            if (torchEnabled) CaptureRequest.FLASH_MODE_TORCH else CaptureRequest.FLASH_MODE_OFF
        )

        builder.set(
            CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE,
            if (currentStabilization == "off") CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_OFF
            else CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_ON
        )

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val zr = chars.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE)
            val lo = zr?.lower ?: 1.0f
            val hi = min(zr?.upper ?: 8.0f, 15.0f)
            val clamped = zoomRatio.coerceIn(lo, hi)
            builder.set(CaptureRequest.CONTROL_ZOOM_RATIO, clamped)
        } else {
            val sensorRect = chars.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE)
            if (sensorRect != null && zoomRatio > 1.0f) {
                val cropW = (sensorRect.width() / zoomRatio).toInt()
                val cropH = (sensorRect.height() / zoomRatio).toInt()
                val left = (sensorRect.width() - cropW) / 2
                val top = (sensorRect.height() - cropH) / 2
                builder.set(CaptureRequest.SCALER_CROP_REGION, Rect(left, top, left + cropW, top + cropH))
            }
        }
    }

    private fun updateRepeatingRequest() {
        val session = captureSession ?: return
        val builder = previewBuilder ?: return
        try {
            applyBuilderParams(builder)
            session.setRepeatingRequest(builder.build(), repeatingCallback, bgHandler)
        } catch (_: Exception) {
        }
    }

    fun applySettings(
        position: String? = null,
        lens: String? = null,
        autoExp: Boolean? = null,
        iso: Int? = null,
        shutterDenom: Int? = null,
        ev: Float? = null,
        autoFoc: Boolean? = null,
        focusDist: Float? = null,
        autoWb: Boolean? = null,
        wbKelvin: Int? = null,
        zoom: Float? = null,
        torch: Boolean? = null,
        fps: Int? = null,
        width: Int? = null,
        height: Int? = null,
        stabilization: String? = null,
        codec: String? = null,
        colorProfile: String? = null
    ) {
        var needsReopen = false
        if (position != null) {
            val norm = if (position == "front") "front" else "back"
            if (norm != activePosition) {
                activePosition = norm
                zoomRatio = 1.0f
                needsReopen = true
            }
        }
        if (lens != null) {
            if (lens == "front") {
                if (activePosition != "front") {
                    activePosition = "front"
                    zoomRatio = 1.0f
                    needsReopen = true
                }
            } else {
                if (activePosition != "back") {
                    activePosition = "back"
                    needsReopen = true
                }
                val caps = probeBackPrimaryCamera()
                zoomRatio = when (lens) {
                    "ultra-wide" -> caps.zoomPresets.firstOrNull { it < 0.9 }?.toFloat() ?: caps.zoomRange.first
                    "telephoto" -> caps.zoomPresets.lastOrNull { it >= 2.5 }?.toFloat() ?: caps.zoomPresets.last().toFloat()
                    else -> 1.0f
                }
            }
        }
        if (width != null && height != null && (width != targetWidth || height != targetHeight)) {
            targetWidth = width
            targetHeight = height
            needsReopen = true
        }
        if (fps != null) targetFps = fps
        if (stabilization != null) currentStabilization = stabilization
        if (codec != null) currentCodec = codec
        if (colorProfile != null) currentColorProfile = colorProfile
        if (autoExp != null) autoExposure = autoExp
        if (iso != null) {
            manualIso = iso
            if (autoExp == null) autoExposure = false
        }
        if (shutterDenom != null) {
            manualShutterDenom = shutterDenom
            if (autoExp == null) autoExposure = false
        }
        if (ev != null) exposureBiasEv = ev
        if (autoFoc != null) {
            autoFocus = autoFoc
            afLocked = false
        }
        if (focusDist != null) {
            manualFocusPos = focusDist
            afLocked = false
            if (autoFoc == null) autoFocus = false
        }
        if (autoWb != null) autoWhiteBalance = autoWb
        if (wbKelvin != null) whiteBalanceKelvin = wbKelvin
        if (zoom != null) zoomRatio = zoom
        if (torch != null) torchEnabled = torch

        if (needsReopen && !isRecording && !pausedForWebRtc && previewTexture != null) {
            openCameraInternal()
        } else {
            updateRepeatingRequest()
        }
    }

    fun setZoom(displayFactor: Float): Float {
        val chars = try { cameraManager.getCameraCharacteristics(activeCameraId) } catch (_: Exception) { return zoomRatio }
        val zr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            chars.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE)
        } else null
        val lo = zr?.lower ?: 1.0f
        val hi = min(zr?.upper ?: 8.0f, 15.0f)
        zoomRatio = displayFactor.coerceIn(lo, hi)
        updateRepeatingRequest()
        return zoomRatio
    }

    fun focusAtPoint(x: Float, y: Float, lock: Boolean): Boolean {
        val builder = previewBuilder ?: return false
        val session = captureSession ?: return false
        return try {
            val chars = cameraManager.getCameraCharacteristics(activeCameraId)
            val sensorRect = chars.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE) ?: return false
            val sensorOrientation = chars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
            val nx = x.coerceIn(0f, 1f)
            val ny = y.coerceIn(0f, 1f)
            // Convert portrait UI coords to sensor coords accounting for sensor orientation & mirroring
            val (sx, sy) = when (sensorOrientation) {
                90 -> ny to (1f - nx)
                270 -> (1f - ny) to nx
                180 -> (1f - nx) to (1f - ny)
                else -> nx to ny
            }
            val finalSy = if (activePosition == "front") 1f - sy else sy
            val cx = (sx * sensorRect.width()).toInt()
            val cy = (finalSy * sensorRect.height()).toInt()
            val half = max(60, min(sensorRect.width(), sensorRect.height()) / 12)
            val rect = MeteringRectangle(
                (cx - half).coerceAtLeast(0),
                (cy - half).coerceAtLeast(0),
                (half * 2).coerceAtMost(sensorRect.width()),
                (half * 2).coerceAtMost(sensorRect.height()),
                MeteringRectangle.METERING_WEIGHT_MAX - 1
            )
            afLocked = lock
            autoFocus = true
            builder.set(CaptureRequest.CONTROL_AF_REGIONS, arrayOf(rect))
            builder.set(CaptureRequest.CONTROL_AE_REGIONS, arrayOf(rect))
            builder.set(CaptureRequest.CONTROL_AE_LOCK, lock)
            builder.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_AUTO)
            builder.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_START)
            session.capture(builder.build(), repeatingCallback, bgHandler)
            builder.set(CaptureRequest.CONTROL_AF_TRIGGER, CameraMetadata.CONTROL_AF_TRIGGER_IDLE)
            session.setRepeatingRequest(builder.build(), repeatingCallback, bgHandler)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun computeJpegOrientation(): Int {
        return try {
            val chars = cameraManager.getCameraCharacteristics(activeCameraId)
            val sensorOrientation = chars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
            if (activePosition == "front") {
                (sensorOrientation - currentOrientationDeg + 360) % 360
            } else {
                (sensorOrientation + currentOrientationDeg) % 360
            }
        } catch (_: Exception) {
            90
        }
    }

    fun captureStillPhoto(includeBase64: Boolean, callback: (Map<String, Any?>?) -> Unit) {
        val camera = cameraDevice
        val session = captureSession
        val reader = imageReader
        if (camera == null || session == null || reader == null) {
            callback(null)
            return
        }
        pendingPhotoIncludeBase64 = includeBase64
        pendingPhotoCallback = callback
        try {
            val captureBuilder = camera.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE)
            captureBuilder.addTarget(reader.surface)
            applyBuilderParams(captureBuilder)
            captureBuilder.set(CaptureRequest.JPEG_QUALITY, 95.toByte())
            captureBuilder.set(CaptureRequest.JPEG_ORIENTATION, computeJpegOrientation())
            session.capture(captureBuilder.build(), object : CameraCaptureSession.CaptureCallback() {}, bgHandler)
        } catch (_: Exception) {
            pendingPhotoCallback = null
            callback(null)
        }
    }

    private fun targetVideoBitrate(): Int {
        val is4K = targetWidth >= 3840 || targetHeight >= 2160
        return if (is4K) {
            if (targetFps >= 50) 65_000_000 else 50_000_000
        } else {
            if (targetFps >= 50) 30_000_000 else 20_000_000
        }
    }

    fun startLocalRecording(outputFileName: String): Map<String, Any?> {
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
            recorder.setVideoEncodingBitRate(targetVideoBitrate())
            recorder.setVideoFrameRate(targetFps.coerceIn(24, 60))
            recorder.setVideoSize(targetWidth, targetHeight)
            recorder.setVideoEncoder(
                if (currentCodec == "hevc") MediaRecorder.VideoEncoder.HEVC
                else MediaRecorder.VideoEncoder.H264
            )
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            recorder.setAudioEncodingBitRate(192_000)
            recorder.setAudioSamplingRate(48_000)
            recorder.setOrientationHint(computeJpegOrientation())
            recorder.prepare()
            mediaRecorder = recorder
            createPreviewSession(recorder.surface) { ok, err ->
                if (!ok) {
                    try { recorder.reset(); recorder.release() } catch (_: Exception) {}
                    mediaRecorder = null
                    isRecording = false
                    mainHandler.post {
                        onRecordingFinished?.invoke(
                            mapOf(
                                "filePath" to currentRecordingPath,
                                "fileName" to file.name,
                                "durationMs" to 0.0,
                                "sizeBytes" to 0.0,
                                "savedToPhotos" to false,
                                "error" to (err ?: "录制会话配置失败")
                            )
                        )
                    }
                    return@createPreviewSession
                }
                try {
                    recorder.start()
                    recordingStartedAtMs = System.currentTimeMillis()
                    isRecording = true
                } catch (e: Exception) {
                    try { recorder.reset(); recorder.release() } catch (_: Exception) {}
                    mediaRecorder = null
                    isRecording = false
                    mainHandler.post {
                        onRecordingFinished?.invoke(
                            mapOf(
                                "filePath" to currentRecordingPath,
                                "fileName" to file.name,
                                "durationMs" to 0.0,
                                "sizeBytes" to 0.0,
                                "savedToPhotos" to false,
                                "error" to (e.message ?: "启动录制失败")
                            )
                        )
                    }
                }
            }
            mapOf("ok" to true, "filePath" to currentRecordingPath)
        } catch (err: Exception) {
            isRecording = false
            mapOf("ok" to false, "filePath" to currentRecordingPath, "error" to (err.message ?: "Recorder error"))
        }
    }

    fun stopLocalRecording(): Map<String, Any?> {
        val durationMs = (System.currentTimeMillis() - recordingStartedAtMs).coerceAtLeast(0L)
        var recErr: String? = null
        try {
            if (isRecording) {
                mediaRecorder?.stop()
            }
        } catch (e: Exception) {
            recErr = e.message
        } finally {
            try { mediaRecorder?.reset() } catch (_: Exception) {}
            try { mediaRecorder?.release() } catch (_: Exception) {}
            mediaRecorder = null
            isRecording = false
            if (!pausedForWebRtc) {
                createPreviewSession(null)
            }
        }
        val f = File(currentRecordingPath)
        val saved = if (recErr == null && f.exists()) saveVideoToMediaStore(f, f.name) else false
        val payload = mapOf<String, Any?>(
            "filePath" to currentRecordingPath,
            "fileName" to f.name,
            "durationMs" to durationMs.toDouble(),
            "sizeBytes" to (if (f.exists()) f.length().toDouble() else 0.0),
            "savedToPhotos" to saved,
            "error" to recErr
        )
        mainHandler.post { onRecordingFinished?.invoke(payload) }
        return payload
    }

    private fun savePhotoToMediaStore(src: File, displayName: String): Boolean {
        return try {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, displayName)
                put(MediaStore.MediaColumns.MIME_TYPE, "image/jpeg")
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    put(MediaStore.MediaColumns.RELATIVE_PATH, "DCIM/CineLAN")
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
            }
            val resolver = appContext.contentResolver
            val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return false
            resolver.openOutputStream(uri)?.use { out ->
                src.inputStream().use { it.copyTo(out) }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                values.clear()
                values.put(MediaStore.MediaColumns.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun saveVideoToMediaStore(src: File, displayName: String): Boolean {
        return try {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, displayName)
                put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4")
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    put(MediaStore.MediaColumns.RELATIVE_PATH, "DCIM/CineLAN")
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
            }
            val resolver = appContext.contentResolver
            val uri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values) ?: return false
            resolver.openOutputStream(uri)?.use { out ->
                src.inputStream().use { it.copyTo(out) }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                values.clear()
                values.put(MediaStore.MediaColumns.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun clipsDir(): File = File(appContext.filesDir, "cinelan_clips").apply { mkdirs() }
    private fun thumbsDir(): File = File(appContext.cacheDir, "cinelan_thumbs").apply { mkdirs() }

    fun getRecordedClips(): List<Map<String, Any>> {
        return clipsDir().listFiles()
            ?.sortedByDescending { it.lastModified() }
            ?.map { f ->
                val isPhoto = f.extension.lowercase() in setOf("jpg", "jpeg", "png")
                var durationSec = 0.0
                if (!isPhoto) {
                    try {
                        val mmr = MediaMetadataRetriever()
                        mmr.setDataSource(f.absolutePath)
                        val durMs = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                        durationSec = round((durMs / 1000.0) * 10.0) / 10.0
                        mmr.release()
                    } catch (_: Exception) {
                    }
                }
                mapOf(
                    "fileName" to f.name,
                    "filePath" to f.absolutePath,
                    "type" to if (isPhoto) "photo" else "video",
                    "sizeBytes" to f.length().toDouble(),
                    "durationSec" to durationSec,
                    "createdAtMs" to f.lastModified().toDouble()
                )
            } ?: emptyList()
    }

    fun getClipThumbnail(filePath: String): String? {
        val f = File(filePath)
        if (!f.exists()) return null
        val thumbFile = File(thumbsDir(), "${f.name}.thumb.jpg")
        if (thumbFile.exists()) return "file://${thumbFile.absolutePath}"
        return try {
            val isPhoto = f.extension.lowercase() in setOf("jpg", "jpeg", "png")
            val rawBmp: Bitmap? = if (isPhoto) {
                BitmapFactory.decodeFile(f.absolutePath)
            } else {
                @Suppress("DEPRECATION")
                ThumbnailUtils.createVideoThumbnail(f.absolutePath, MediaStore.Images.Thumbnails.MINI_KIND)
            }
            val bmp = rawBmp ?: return null
            val scaled = scaleBitmapMaxEdge(bmp, 240)
            FileOutputStream(thumbFile).use { out ->
                scaled.compress(Bitmap.CompressFormat.JPEG, 78, out)
            }
            "file://${thumbFile.absolutePath}"
        } catch (_: Exception) {
            null
        }
    }

    private fun scaleBitmapMaxEdge(src: Bitmap, maxEdge: Int): Bitmap {
        val longEdge = max(src.width, src.height)
        if (longEdge <= maxEdge) return src
        val ratio = maxEdge.toFloat() / longEdge.toFloat()
        return Bitmap.createScaledBitmap(
            src,
            (src.width * ratio).toInt().coerceAtLeast(1),
            (src.height * ratio).toInt().coerceAtLeast(1),
            true
        )
    }

    fun deleteRecordedClip(filePath: String): Boolean {
        val f = File(filePath)
        File(thumbsDir(), "${f.name}.thumb.jpg").delete()
        return f.absolutePath.startsWith(clipsDir().absolutePath) && f.delete()
    }

    fun getLiveTelemetry(): Map<String, Any> {
        val bm = appContext.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
        val batteryPct = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.coerceIn(0, 100) ?: 100
        val stat = StatFs(appContext.filesDir.absolutePath)
        val freeGB = round((stat.availableBytes.toDouble() / (1024.0 * 1024.0 * 1024.0)) * 10.0) / 10.0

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

        val audioDb = if (isRecording) {
            val amp = try { mediaRecorder?.maxAmplitude ?: 0 } catch (_: Exception) { 0 }
            if (amp > 0) (20.0 * log10(amp / 32768.0)).coerceIn(-60.0, 0.0) else -60.0
        } else {
            -60.0
        }

        val recMs = if (isRecording) (System.currentTimeMillis() - recordingStartedAtMs).coerceAtLeast(0L) else 0L

        return mapOf(
            "sessionRunning" to (cameraDevice != null),
            "isRecording" to isRecording,
            "recordingDurationMs" to recMs.toDouble(),
            "iso" to measuredIso,
            "shutterDenominator" to measuredShutterDenom,
            "lensPosition" to measuredFocusPos.toDouble(),
            "zoom" to measuredZoom.toDouble(),
            "exposureBias" to exposureBiasEv.toDouble(),
            "whiteBalanceKelvin" to whiteBalanceKelvin,
            "audioLevelDb" to audioDb,
            "batteryPercent" to batteryPct,
            "freeStorageGB" to freeGB,
            "thermalState" to thermal,
            "lens" to activePhysicalLens,
            "activeLens" to activePhysicalLens,
            "position" to activePosition,
            "captureMode" to captureMode,
            "orientation" to currentOrientation,
            "afLocked" to afLocked,
            "width" to targetWidth,
            "height" to targetHeight,
            "fps" to targetFps,
            "colorProfile" to currentColorProfile
        )
    }

    fun probeBackPrimaryCamera(): AndroidCameraCapabilities {
        val backId = resolveBestCameraId("back")
        if (cachedBackCapsId == backId && cachedBackCaps != null) {
            return cachedBackCaps!!
        }
        val chars = getCharacteristicsSafe(backId) ?: return AndroidCameraCapabilities(
            hardwareLevel = "limited",
            lenses = listOf("wide"),
            zoomPresets = listOf(1.0),
            hasFrontCamera = false,
            supportsManualSensor = false,
            supportsManualFocus = false,
            supportsManualWb = false,
            isoRange = Pair(100, 3200),
            shutterDenominatorRange = Pair(24, 4000),
            zoomRange = Pair(1.0f, 4.0f),
            fpsOptions = listOf(30),
            supportsFlash = false
        )
        val hasFront = try {
            cameraManager.cameraIdList.any { id ->
                try {
                    cameraManager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING) ==
                        CameraCharacteristics.LENS_FACING_FRONT
                } catch (_: Exception) { false }
            }
        } catch (_: Exception) { false }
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
        val supportsWb = hwLevel == "full" || hwLevel == "level3"
        val isoRangeObj = chars.get(CameraCharacteristics.SENSOR_INFO_SENSITIVITY_RANGE)
        val isoRange = Pair(isoRangeObj?.lower ?: 100, isoRangeObj?.upper ?: 3200)
        val minFocus = chars.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE) ?: 0f
        val supportsFocus = minFocus > 0f
        val (zoomPresets, zoomRange) = computeZoomPresetsForBack(backId)

        val lenses = mutableListOf<String>()
        if (zoomPresets.any { it < 0.9 }) lenses.add("ultra-wide")
        lenses.add("wide")
        if (zoomPresets.any { it >= 2.5 }) lenses.add("telephoto")
        if (hasFront) lenses.add("front")

        val flash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
        val fpsRanges = chars.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES) ?: emptyArray()
        val maxAeFps = fpsRanges.maxOfOrNull { it.upper } ?: 30
        val fpsList = mutableListOf(24, 30)
        if (maxAeFps >= 60) fpsList.add(60)
        if (maxAeFps >= 120) fpsList.add(120)

        val result = AndroidCameraCapabilities(
            hardwareLevel = hwLevel,
            lenses = lenses,
            zoomPresets = zoomPresets,
            hasFrontCamera = hasFront,
            supportsManualSensor = supportsManual,
            supportsManualFocus = supportsFocus,
            supportsManualWb = supportsWb,
            isoRange = isoRange,
            shutterDenominatorRange = Pair(24, 4000),
            zoomRange = zoomRange,
            fpsOptions = fpsList,
            supportsFlash = flash
        )
        cachedBackCapsId = backId
        cachedBackCaps = result
        return result
    }

    /** Compute center-crop aspect-fill matrix for a portrait TextureView so video is never stretched. */
    fun computeCenterCropTransform(viewW: Int, viewH: Int, bufferSize: Size): Matrix {
        val m = Matrix()
        if (viewW <= 0 || viewH <= 0 || bufferSize.width <= 0 || bufferSize.height <= 0) return m
        // Buffer is landscape (width > height); portrait TextureView displays it rotated 90 deg
        val effW = bufferSize.height.toFloat()
        val effH = bufferSize.width.toFloat()
        val viewRatio = viewW.toFloat() / viewH.toFloat()
        val bufferRatio = effW / effH
        var scaleX = 1f
        var scaleY = 1f
        if (bufferRatio > viewRatio) {
            scaleX = bufferRatio / viewRatio
        } else {
            scaleY = viewRatio / bufferRatio
        }
        m.setScale(scaleX, scaleY, viewW / 2f, viewH / 2f)
        return m
    }
}
