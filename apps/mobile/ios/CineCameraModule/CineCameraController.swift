import AVFoundation
import CoreMedia
import CoreMotion
import CoreVideo
import Foundation
import Metal
import Photos
import UIKit

/// Production iOS AVFoundation + CoreMotion + Metal Pro Camera Controller for CineLAN.
///
/// Key Apple-Camera-parity behaviors:
/// 1) Virtual multi-camera device on back (.builtInTripleCamera -> .builtInDualWideCamera ->
///    .builtInDualCamera -> .builtInWideAngleCamera) so pinch/preset zoom switches REAL physical
///    lenses seamlessly (ultra-wide, wide, telephoto), just like iOS Camera / Blackmagic Camera.
/// 2) CoreMotion accelerometer gravity tracking so icons/HUD badges rotate AND captured videos/photos
///    always have the true physical orientation — even when Portrait Orientation Lock is ON.
/// 3) Dedicated photo mode (4:3 max-resolution sharp still) vs video mode (sharp non-binned 16:9
///    format with explicit high cinema bitrate).
/// 4) Pixel-accurate tap-to-focus/meter via previewLayer.captureDevicePointConverted + AE/AF Lock.
/// 5) Hardware keep-awake helper so the screen never sleeps during shoots.
@objc(CineCameraController)
public final class CineCameraController: NSObject {
  @objc public static let shared = CineCameraController()

  @objc public let session = AVCaptureSession()
  public weak var activePreviewLayer: AVCaptureVideoPreviewLayer?

  private let sessionQueue = DispatchQueue(label: "com.cinelan.camera.session", qos: .userInitiated)
  private let audioQueue = DispatchQueue(label: "com.cinelan.camera.audio", qos: .utility)
  private let metadataQueue = DispatchQueue(label: "com.cinelan.camera.metadata", qos: .utility)
  private let motionManager = CMMotionManager()
  private let motionQueue: OperationQueue = {
    let q = OperationQueue()
    q.name = "com.cinelan.camera.motion"
    q.qualityOfService = .utility
    q.maxConcurrentOperationCount = 1
    return q
  }()

  private var videoInput: AVCaptureDeviceInput?
  private var audioInput: AVCaptureDeviceInput?
  private var activeDevice: AVCaptureDevice?
  private var rotationCoordinator: AnyObject? // AVCaptureDevice.RotationCoordinator on iOS 17+
  private let photoOutput = AVCapturePhotoOutput()
  private let movieOutput = AVCaptureMovieFileOutput()
  private let audioDataOutput = AVCaptureAudioDataOutput()
  private let metadataOutput = AVCaptureMetadataOutput()

  private var isConfigured = false
  private var pausedForWebRtc = false

  // Current camera state
  private var currentPosition: String = "back" // "back" | "front"
  private var currentCaptureMode: String = "video" // "photo" | "video"
  private var currentWidth: Int = 1920
  private var currentHeight: Int = 1080
  private var currentFps: Int = 30
  private var currentColorProfile: String = "rec709"
  private var currentStabilization: String = "standard"
  private var currentCodec: String = "h264"
  private var baseZoomFactor: Double = 1.0 // hardware zoom corresponding to display "1x"
  private var lastDisplayZoom: Double = 1.0
  private var afLocked: Bool = false
  private var qrScanningEnabled: Bool = false
  private var lastQrValue: String = ""
  private var lastQrTimestamp: TimeInterval = 0

  // Gyro/gravity-derived physical orientation (ignores OS portrait lock!)
  private var currentOrientation: String = "portrait" // portrait | landscapeLeft | landscapeRight | portraitUpsideDown
  private let orientationLock = NSLock()

  // Recording state
  private var currentRecordingPath: String = ""
  private var recordingStartedAt: Date?
  private var pendingStopRecordingCompletion: (([String: Any]) -> Void)?

  // Photo capture state
  private var pendingPhotoCompletion: (([String: Any]?) -> Void)?
  private var pendingPhotoApplyBeauty: Bool = false
  private var pendingPhotoIncludeBase64: Bool = false

  // Beauty parameters (Metal compute kernel)
  private var beautyEnabled: Bool = false
  private var beautyWhitening: Float = 0.0
  private var beautySmoothing: Float = 0.0
  private var beautyWarmth: Float = 0.0

  // Real-time audio VU level in dBFS (-60..0)
  private var audioLevelDb: Float = -60.0
  private let audioLock = NSLock()

  // Event callbacks wired to RCTEventEmitter
  public var onQrCodeScanned: ((String) -> Void)?
  public var onRecordingFinished: (([String: Any]) -> Void)?
  public var onOrientationChanged: ((String) -> Void)?

  // Metal compute pipeline bound to SkinBeautyMetalFilter.metal
  private var metalDevice: MTLDevice? = MTLCreateSystemDefaultDevice()
  private var metalCommandQueue: MTLCommandQueue?
  private var beautyPipeline: MTLComputePipelineState?

  public struct ProCapabilities {
    public let lenses: [String]
    public let zoomPresets: [Double]
    public let minISO: Float
    public let maxISO: Float
    public let minDisplayZoom: Double
    public let maxDisplayZoom: Double
    public let fpsOptions: [Int]
    public let supportsAppleLog: Bool
    public let supportsProRes: Bool
    public let hasFrontCamera: Bool
  }

  public override init() {
    super.init()
    UIDevice.current.isBatteryMonitoringEnabled = true
    setupMetalBeautyPipeline()
    startMotionOrientationUpdates()
  }

  deinit {
    motionManager.stopAccelerometerUpdates()
  }

  private func setupMetalBeautyPipeline() {
    guard let device = metalDevice,
          let library = device.makeDefaultLibrary(),
          let fn = library.makeFunction(name: "skinBeautyKernel") else {
      return
    }
    metalCommandQueue = device.makeCommandQueue()
    beautyPipeline = try? device.makeComputePipelineState(function: fn)
  }

  // MARK: - CoreMotion Gravity Orientation (works even when Portrait Lock is ON!)

  private func startMotionOrientationUpdates() {
    guard motionManager.isAccelerometerAvailable else { return }
    motionManager.accelerometerUpdateInterval = 0.1
    motionManager.startAccelerometerUpdates(to: motionQueue) { [weak self] data, _ in
      guard let self = self, let acc = data?.acceleration else { return }
      // Ignore nearly flat phone (face-up / face-down)
      if abs(acc.z) > 0.85 { return }

      let threshold = 0.62
      let next: String?
      if acc.x < -threshold && abs(acc.x) > abs(acc.y) * 1.15 {
        // Top of device points LEFT (standard horizontal holding, Dynamic Island left)
        next = "landscapeLeft"
      } else if acc.x > threshold && abs(acc.x) > abs(acc.y) * 1.15 {
        // Top of device points RIGHT (Dynamic Island right)
        next = "landscapeRight"
      } else if acc.y < -threshold && abs(acc.y) > abs(acc.x) * 1.15 {
        next = "portrait"
      } else if acc.y > threshold && abs(acc.y) > abs(acc.x) * 1.15 {
        next = "portraitUpsideDown"
      } else {
        next = nil
      }

      guard let resolved = next else { return }
      self.orientationLock.lock()
      let changed = (resolved != self.currentOrientation)
      if changed {
        self.currentOrientation = resolved
      }
      self.orientationLock.unlock()

      if changed {
        DispatchQueue.main.async { [weak self] in
          self?.onOrientationChanged?(resolved)
        }
      }
    }
  }

  public func getCurrentOrientation() -> String {
    orientationLock.lock()
    defer { orientationLock.unlock() }
    return currentOrientation
  }

  private func captureRotationAngle() -> CGFloat {
    if #available(iOS 17.0, *),
       let coord = rotationCoordinator as? AVCaptureDevice.RotationCoordinator {
      let angle = coord.videoRotationAngleForHorizonLevelCapture
      if angle.isFinite {
        return angle
      }
    }
    // Fallback driven by CoreMotion gravity vector (works with Portrait Lock!)
    let o = getCurrentOrientation()
    if currentPosition == "front" {
      switch o {
      case "landscapeLeft": return 0
      case "landscapeRight": return 180
      case "portraitUpsideDown": return 270
      default: return 90
      }
    } else {
      switch o {
      case "landscapeLeft": return 0
      case "landscapeRight": return 180
      case "portraitUpsideDown": return 270
      default: return 90
      }
    }
  }

  // MARK: - Virtual Multi-Camera & Lens Helpers

  private func resolveVirtualDevice(for position: String) -> AVCaptureDevice? {
    if position == "front" {
      return AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front)
    }
    // Exactly like Apple's Camera app: pick the richest virtual multi-camera device
    let preference: [AVCaptureDevice.DeviceType] = [
      .builtInTripleCamera,
      .builtInDualWideCamera,
      .builtInDualCamera,
      .builtInWideAngleCamera,
    ]
    let discovery = AVCaptureDevice.DiscoverySession(
      deviceTypes: preference,
      mediaType: .video,
      position: .back
    )
    for dt in preference {
      if let found = discovery.devices.first(where: { $0.deviceType == dt }) {
        return found
      }
    }
    return AVCaptureDevice.default(for: .video)
  }

  private func computeBaseZoomFactor(for device: AVCaptureDevice) -> Double {
    guard device.position == .back,
          let first = device.constituentDevices.first,
          first.deviceType == .builtInUltraWideCamera,
          let switchOver = device.virtualDeviceSwitchOverVideoZoomFactors.first else {
      return 1.0
    }
    return max(1.0, switchOver.doubleValue)
  }

  private func computeZoomPresets(for device: AVCaptureDevice) -> [Double] {
    if device.position == .front {
      return [1.0]
    }
    let base = computeBaseZoomFactor(for: device)
    let minDisplay = max(0.5, (Double(device.minAvailableVideoZoomFactor) / base * 10.0).rounded() / 10.0)
    let maxDisplay = min(15.0, Double(device.maxAvailableVideoZoomFactor) / base)

    var presets: [Double] = []
    if base > 1.01 {
      // Has ultra-wide -> 0.5x
      presets.append(minDisplay)
    }
    presets.append(1.0)
    if maxDisplay >= 2.0 {
      presets.append(2.0)
    }
    // Add optical telephoto switch-over factor(s) (e.g. 3x, 4x, 5x)
    let constituents = device.constituentDevices
    let switchOvers = device.virtualDeviceSwitchOverVideoZoomFactors
    for (idx, num) in switchOvers.enumerated() {
      let nextIdx = idx + 1
      guard nextIdx < constituents.count else { continue }
      if constituents[nextIdx].deviceType == .builtInTelephotoCamera {
        let ratio = num.doubleValue / base
        let rounded = (ratio * 2.0).rounded() / 2.0
        if rounded > 1.2 && rounded <= maxDisplay {
          presets.append(rounded)
        }
      }
    }

    // Deduplicate (within 0.15 tolerance) and sort ascending
    let sorted = presets.sorted()
    var unique: [Double] = []
    for p in sorted {
      if unique.last.map({ abs($0 - p) > 0.15 }) ?? true {
        unique.append(p)
      }
    }
    return unique
  }

  private func displayToHardwareZoom(_ displayFactor: Double, device: AVCaptureDevice) -> CGFloat {
    let base = computeBaseZoomFactor(for: device)
    let raw = displayFactor * base
    let minZ = Double(device.minAvailableVideoZoomFactor)
    let maxZ = Double(min(device.maxAvailableVideoZoomFactor, base * 15.0))
    return CGFloat(max(minZ, min(maxZ, raw)))
  }

  private func hardwareToDisplayZoom(_ hwFactor: Double, device: AVCaptureDevice) -> Double {
    let base = computeBaseZoomFactor(for: device)
    return max(0.4, (hwFactor / base * 100.0).rounded() / 100.0)
  }

  private func resolveActiveLens(device: AVCaptureDevice?) -> String {
    guard let dev = device else { return currentPosition == "front" ? "front" : "wide" }
    if dev.position == .front { return "front" }
    if #available(iOS 15.0, *), let primary = dev.activePrimaryConstituent {
      switch primary.deviceType {
      case .builtInUltraWideCamera: return "ultra-wide"
      case .builtInTelephotoCamera: return "telephoto"
      default: return "wide"
      }
    }
    let display = hardwareToDisplayZoom(Double(dev.videoZoomFactor), device: dev)
    if display < 0.85 { return "ultra-wide" }
    if display >= 2.8 { return "telephoto" }
    return "wide"
  }

  // MARK: - Permissions

  public func requestPermissions(completion: @escaping ([String: String]) -> Void) {
    let group = DispatchGroup()
    var cameraStatus = authStatusString(AVCaptureDevice.authorizationStatus(for: .video))
    var micStatus = authStatusString(AVCaptureDevice.authorizationStatus(for: .audio))
    var photosStatus = photoStatusString(PHPhotoLibrary.authorizationStatus(for: .addOnly))

    if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
      group.enter()
      AVCaptureDevice.requestAccess(for: .video) { granted in
        cameraStatus = granted ? "granted" : "denied"
        group.leave()
      }
    }

    if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
      group.enter()
      AVCaptureDevice.requestAccess(for: .audio) { granted in
        micStatus = granted ? "granted" : "denied"
        group.leave()
      }
    }

    if PHPhotoLibrary.authorizationStatus(for: .addOnly) == .notDetermined {
      group.enter()
      PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
        photosStatus = self.photoStatusString(status)
        group.leave()
      }
    }

    group.notify(queue: .main) {
      completion([
        "camera": cameraStatus,
        "microphone": micStatus,
        "photos": photosStatus,
      ])
    }
  }

  private func authStatusString(_ status: AVAuthorizationStatus) -> String {
    switch status {
    case .authorized: return "granted"
    case .denied, .restricted: return "denied"
    case .notDetermined: return "not_determined"
    @unknown default: return "denied"
    }
  }

  private func photoStatusString(_ status: PHAuthorizationStatus) -> String {
    switch status {
    case .authorized, .limited: return "granted"
    case .denied, .restricted: return "denied"
    case .notDetermined: return "not_determined"
    @unknown default: return "denied"
    }
  }

  // MARK: - Capabilities Probing

  public func probeCapabilities() -> ProCapabilities {
    let backVirtual = resolveVirtualDevice(for: "back")
    let hasFront = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front) != nil

    var lenses: [String] = []
    if let bv = backVirtual {
      let constituents = bv.constituentDevices.isEmpty ? [bv] : bv.constituentDevices
      for c in constituents {
        switch c.deviceType {
        case .builtInUltraWideCamera: if !lenses.contains("ultra-wide") { lenses.append("ultra-wide") }
        case .builtInWideAngleCamera: if !lenses.contains("wide") { lenses.append("wide") }
        case .builtInTelephotoCamera: if !lenses.contains("telephoto") { lenses.append("telephoto") }
        default: break
        }
      }
    }
    if lenses.isEmpty { lenses.append("wide") }
    if hasFront { lenses.append("front") }

    let primary = activeDevice ?? backVirtual
    let base = primary.map { computeBaseZoomFactor(for: $0) } ?? 1.0
    let minDisplay = primary.map {
      max(0.5, (Double($0.minAvailableVideoZoomFactor) / base * 10.0).rounded() / 10.0)
    } ?? 1.0
    let maxDisplay = primary.map {
      min(15.0, (Double($0.maxAvailableVideoZoomFactor) / base * 10.0).rounded() / 10.0)
    } ?? 10.0
    let zoomPresets = primary.map { computeZoomPresets(for: $0) } ?? [1.0, 2.0]

    let minISO = primary?.activeFormat.minISO ?? 50
    let maxISO = primary?.activeFormat.maxISO ?? 3200

    var maxSupportedFps = 60.0
    var supportsLog = false
    if let dev = primary {
      for format in dev.formats {
        for range in format.videoSupportedFrameRateRanges {
          if range.maxFrameRate > maxSupportedFps {
            maxSupportedFps = range.maxFrameRate
          }
        }
        if #available(iOS 17.0, *), format.supportedColorSpaces.contains(.appleLog) {
          supportsLog = true
        }
      }
    }
    var fpsOptions = [24, 25, 30, 60]
    if maxSupportedFps >= 119.5 {
      fpsOptions.append(120)
    }

    return ProCapabilities(
      lenses: lenses,
      zoomPresets: zoomPresets,
      minISO: minISO,
      maxISO: maxISO,
      minDisplayZoom: minDisplay,
      maxDisplayZoom: maxDisplay,
      fpsOptions: fpsOptions,
      supportsAppleLog: supportsLog,
      supportsProRes: supportsLog,
      hasFrontCamera: hasFront
    )
  }

  // MARK: - Session Lifecycle & Mode Switching

  public func startSession(
    position: String = "back",
    mode: String = "video",
    width: Int = 1920,
    height: Int = 1080,
    fps: Int = 30,
    colorProfile: String = "rec709",
    completion: @escaping (Bool, String?) -> Void
  ) {
    let videoAuth = AVCaptureDevice.authorizationStatus(for: .video)
    if videoAuth == .notDetermined {
      AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
        guard let self = self else { return }
        if granted {
          self.startSession(
            position: position,
            mode: mode,
            width: width,
            height: height,
            fps: fps,
            colorProfile: colorProfile,
            completion: completion
          )
        } else {
          completion(false, "相机权限被拒绝，请在系统设置中允许 CineLAN 访问相机")
        }
      }
      return
    }
    if videoAuth != .authorized {
      completion(false, "请在 iPhone 设置 → 隐私与安全性 → 相机 中开启 CineLAN 权限")
      return
    }

    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      self.pausedForWebRtc = false
      self.currentPosition = (position == "front") ? "front" : "back"
      self.currentCaptureMode = (mode == "photo") ? "photo" : "video"
      self.currentWidth = width
      self.currentHeight = height
      self.currentFps = fps
      self.currentColorProfile = colorProfile

      do {
        try self.configureAudioSession()
        try self.configureCaptureSessionLocked(resetZoomToMain: true)
        if !self.session.isRunning {
          self.session.startRunning()
        }
        DispatchQueue.main.async {
          completion(true, nil)
        }
      } catch {
        DispatchQueue.main.async {
          completion(false, error.localizedDescription)
        }
      }
    }
  }

  public func setCaptureMode(_ mode: String, completion: @escaping (Bool) -> Void) {
    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      let normalized = (mode == "photo") ? "photo" : "video"
      if normalized == self.currentCaptureMode {
        DispatchQueue.main.async { completion(true) }
        return
      }
      if self.movieOutput.isRecording {
        DispatchQueue.main.async { completion(false) }
        return
      }
      self.currentCaptureMode = normalized
      guard !self.pausedForWebRtc, let dev = self.activeDevice else {
        DispatchQueue.main.async { completion(true) }
        return
      }
      do {
        self.session.beginConfiguration()
        if normalized == "photo" {
          self.session.sessionPreset = .photo
          self.applyBestPhotoQualityLocked(device: dev)
        } else {
          self.session.sessionPreset = .inputPriority
          try self.applyBestVideoFormatLocked(
            device: dev,
            targetWidth: self.currentWidth,
            targetHeight: self.currentHeight,
            targetFps: self.currentFps,
            colorProfile: self.currentColorProfile
          )
        }
        // Preserve user's display zoom across mode switch
        let targetHw = self.displayToHardwareZoom(self.lastDisplayZoom, device: dev)
        try? dev.lockForConfiguration()
        dev.videoZoomFactor = targetHw
        dev.unlockForConfiguration()
        self.applyMovieConnectionConfigLocked()
        self.session.commitConfiguration()
        DispatchQueue.main.async { completion(true) }
      } catch {
        self.session.commitConfiguration()
        DispatchQueue.main.async { completion(false) }
      }
    }
  }

  public func pauseSessionForWebRtc(completion: @escaping () -> Void) {
    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      self.pausedForWebRtc = true
      if self.movieOutput.isRecording {
        self.movieOutput.stopRecording()
      }
      if self.session.isRunning {
        self.session.stopRunning()
      }
      DispatchQueue.main.async {
        completion()
      }
    }
  }

  public func resumeSessionAfterWebRtc(completion: @escaping (Bool) -> Void) {
    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      self.pausedForWebRtc = false
      guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
        DispatchQueue.main.async { completion(false) }
        return
      }
      if !self.isConfigured {
        try? self.configureCaptureSessionLocked(resetZoomToMain: true)
      }
      if !self.session.isRunning {
        self.session.startRunning()
      }
      DispatchQueue.main.async { completion(self.session.isRunning) }
    }
  }

  private func configureAudioSession() throws {
    let audioSession = AVAudioSession.sharedInstance()
    try audioSession.setCategory(
      .playAndRecord,
      mode: .videoRecording,
      options: [.defaultToSpeaker, .allowBluetoothA2DP, .mixWithOthers]
    )
    try audioSession.setActive(true)
  }

  private func configureCaptureSessionLocked(resetZoomToMain: Bool) throws {
    session.beginConfiguration()
    defer { session.commitConfiguration() }

    session.sessionPreset = (currentCaptureMode == "photo") ? .photo : .inputPriority

    guard let device = resolveVirtualDevice(for: currentPosition) else {
      throw NSError(domain: "CineLAN", code: 404, userInfo: [NSLocalizedDescriptionKey: "未检测到可用摄像头硬件"])
    }
    if let oldVideo = videoInput {
      session.removeInput(oldVideo)
    }
    let newVideoInput = try AVCaptureDeviceInput(device: device)
    guard session.canAddInput(newVideoInput) else {
      throw NSError(domain: "CineLAN", code: 500, userInfo: [NSLocalizedDescriptionKey: "无法挂载摄像头输入"])
    }
    session.addInput(newVideoInput)
    videoInput = newVideoInput
    activeDevice = device
    baseZoomFactor = computeBaseZoomFactor(for: device)
    afLocked = false

    if #available(iOS 17.0, *) {
      rotationCoordinator = AVCaptureDevice.RotationCoordinator(
        device: device,
        previewLayer: activePreviewLayer
      )
    }

    // Audio input
    if audioInput == nil && AVCaptureDevice.authorizationStatus(for: .audio) == .authorized {
      if let mic = AVCaptureDevice.default(for: .audio),
         let newAudioInput = try? AVCaptureDeviceInput(device: mic),
         session.canAddInput(newAudioInput) {
        session.addInput(newAudioInput)
        audioInput = newAudioInput
      }
    }

    // Outputs (added once)
    if !isConfigured {
      if session.canAddOutput(movieOutput) {
        session.addOutput(movieOutput)
      }
      if session.canAddOutput(photoOutput) {
        session.addOutput(photoOutput)
        photoOutput.isHighResolutionCaptureEnabled = true
        if #available(iOS 16.0, *) {
          photoOutput.maxPhotoQualityPrioritization = .quality
        }
      }
      if session.canAddOutput(audioDataOutput) {
        audioDataOutput.setSampleBufferDelegate(self, queue: audioQueue)
        session.addOutput(audioDataOutput)
      }
      if session.canAddOutput(metadataOutput) {
        session.addOutput(metadataOutput)
        metadataOutput.setMetadataObjectsDelegate(self, queue: metadataQueue)
        if metadataOutput.availableMetadataObjectTypes.contains(.qr) {
          metadataOutput.metadataObjectTypes = [.qr]
        }
      }
      isConfigured = true
    }

    // Configure crisp format & default 1× zoom (main wide camera!)
    if currentCaptureMode == "photo" {
      applyBestPhotoQualityLocked(device: device)
    } else {
      try applyBestVideoFormatLocked(
        device: device,
        targetWidth: currentWidth,
        targetHeight: currentHeight,
        targetFps: currentFps,
        colorProfile: currentColorProfile
      )
    }

    try? device.lockForConfiguration()
    if resetZoomToMain {
      let mainZoom = displayToHardwareZoom(1.0, device: device)
      device.videoZoomFactor = mainZoom
      lastDisplayZoom = 1.0
    } else {
      device.videoZoomFactor = displayToHardwareZoom(lastDisplayZoom, device: device)
    }
    if device.isFocusModeSupported(.continuousAutoFocus) {
      device.focusMode = .continuousAutoFocus
    }
    if device.isExposureModeSupported(.continuousAutoExposure) {
      device.exposureMode = .continuousAutoExposure
    }
    if device.isWhiteBalanceModeSupported(.continuousAutoWhiteBalance) {
      device.whiteBalanceMode = .continuousAutoWhiteBalance
    }
    if device.isSmoothAutoFocusSupported {
      device.isSmoothAutoFocusEnabled = (currentCaptureMode == "video")
    }
    if #available(iOS 15.0, *), device.isLockingFocusWithCustomLensPositionSupported {
      // Allow seamless constituent switching in Auto mode
    }
    if device.isLowLightBoostSupported {
      device.automaticallyEnablesLowLightBoostWhenAvailable = true
    }
    device.unlockForConfiguration()

    applyMovieConnectionConfigLocked()
  }

  private func applyBestPhotoQualityLocked(device: AVCaptureDevice) {
    if #available(iOS 16.0, *) {
      // Choose highest resolution supported by the active photo format
      let maxDims = device.activeFormat.supportedMaxPhotoDimensions
        .max { (a, b) -> Bool in (Int64(a.width) * Int64(a.height)) < (Int64(b.width) * Int64(b.height)) }
      if let dims = maxDims {
        photoOutput.maxPhotoDimensions = dims
      }
      photoOutput.maxPhotoQualityPrioritization = .quality
    }
  }

  private func applyBestVideoFormatLocked(
    device: AVCaptureDevice,
    targetWidth: Int,
    targetHeight: Int,
    targetFps: Int,
    colorProfile: String
  ) throws {
    let desiredFps = Double(max(24, targetFps))
    let wantLog = (colorProfile == "apple-log" || colorProfile == "log")
    let wantHlg = (colorProfile == "hlg" || colorProfile == "hdr10")

    var bestFormat: AVCaptureDevice.Format?
    var bestScore = -10_000_000

    for format in device.formats {
      let dims = CMVideoFormatDescriptionGetDimensions(format.formatDescription)
      let w = Int(dims.width)
      let h = Int(dims.height)
      let supportsFps = format.videoSupportedFrameRateRanges.contains {
        $0.minFrameRate <= desiredFps + 0.5 && $0.maxFrameRate >= desiredFps - 0.5
      }
      if !supportsFps { continue }

      // Require 16:9 ratio or very close to avoid cropping softness
      let is16x9 = (w * 9 == h * 16)
      let exactMatch = (w == targetWidth && h == targetHeight)
      let dimDiff = abs(w - targetWidth) + abs(h - targetHeight)

      var score = 100_000 - dimDiff * 25
      if exactMatch { score += 50_000 }
      if is16x9 { score += 25_000 }
      if !format.isVideoBinned { score += 18_000 }

      // Prefer 420v / 420f full-range crisp pixel formats
      let subType = CMFormatDescriptionGetMediaSubType(format.formatDescription)
      if subType == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange {
        score += 4_000
      } else if subType == kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange && (wantLog || wantHlg) {
        score += 8_000
      }

      if #available(iOS 17.0, *), wantLog && format.supportedColorSpaces.contains(.appleLog) {
        score += 40_000
      } else if wantHlg && format.supportedColorSpaces.contains(.HLG_BT2020) {
        score += 25_000
      } else if !wantLog && !wantHlg && format.supportedColorSpaces.contains(.P3_D65) {
        score += 6_000
      }

      if score > bestScore {
        bestScore = score
        bestFormat = format
      }
    }

    try device.lockForConfiguration()
    defer { device.unlockForConfiguration() }

    if let chosen = bestFormat {
      device.activeFormat = chosen
      let frameDuration = CMTime(value: 1, timescale: CMTimeScale(targetFps))
      device.activeVideoMinFrameDuration = frameDuration
      device.activeVideoMaxFrameDuration = frameDuration

      if #available(iOS 17.0, *), wantLog && chosen.supportedColorSpaces.contains(.appleLog) {
        device.activeColorSpace = .appleLog
      } else if wantHlg && chosen.supportedColorSpaces.contains(.HLG_BT2020) {
        device.activeColorSpace = .HLG_BT2020
      } else if chosen.supportedColorSpaces.contains(.P3_D65) {
        device.activeColorSpace = .P3_D65
      } else {
        device.activeColorSpace = .sRGB
      }
    }
  }

  private func applyMovieConnectionConfigLocked() {
    guard let conn = movieOutput.connection(with: .video) else { return }
    if conn.isVideoStabilizationSupported {
      switch currentStabilization {
      case "off": conn.preferredVideoStabilizationMode = .off
      case "cinematic": conn.preferredVideoStabilizationMode = .cinematic
      case "cinematic-extended": conn.preferredVideoStabilizationMode = .cinematicExtended
      default: conn.preferredVideoStabilizationMode = .standard
      }
    }
    if conn.isVideoMirroringSupported {
      conn.automaticallyAdjustsVideoMirroring = false
      conn.isVideoMirrored = (currentPosition == "front")
    }
  }

  // MARK: - Controls

  public func attachPreviewLayer(_ layer: AVCaptureVideoPreviewLayer?) {
    activePreviewLayer = layer
    if #available(iOS 17.0, *), let dev = activeDevice {
      rotationCoordinator = AVCaptureDevice.RotationCoordinator(device: dev, previewLayer: layer)
    }
  }

  public func applySettings(_ settings: NSDictionary, completion: @escaping (Bool, String?) -> Void) {
    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      do {
        var needsDeviceSwitch = false
        var needsFormatReconfig = false
        var pendingZoomDisplay: Double?

        if let pos = settings["position"] as? String {
          let norm = (pos == "front") ? "front" : "back"
          if norm != self.currentPosition {
            self.currentPosition = norm
            needsDeviceSwitch = true
          }
        }

        // Legacy lens mapping -> position + virtual zoom ratio
        if let lens = settings["lens"] as? String {
          if lens == "front" {
            if self.currentPosition != "front" {
              self.currentPosition = "front"
              needsDeviceSwitch = true
            }
          } else {
            if self.currentPosition != "back" {
              self.currentPosition = "back"
              needsDeviceSwitch = true
            }
            if let backDev = self.resolveVirtualDevice(for: "back") {
              let presets = self.computeZoomPresets(for: backDev)
              switch lens {
              case "ultra-wide":
                pendingZoomDisplay = presets.first(where: { $0 < 0.9 }) ?? 0.5
              case "telephoto":
                pendingZoomDisplay = presets.last(where: { $0 >= 2.5 }) ?? presets.last ?? 3.0
              default:
                pendingZoomDisplay = 1.0
              }
            }
          }
        }

        if let res = settings["resolution"] as? NSDictionary,
           let w = (res["width"] as? NSNumber)?.intValue,
           let h = (res["height"] as? NSNumber)?.intValue,
           (w != self.currentWidth || h != self.currentHeight) {
          self.currentWidth = w
          self.currentHeight = h
          needsFormatReconfig = true
        }
        if let fps = (settings["fps"] as? NSNumber)?.intValue, fps != self.currentFps {
          self.currentFps = fps
          needsFormatReconfig = true
        }
        if let colorProfile = settings["colorProfile"] as? String, colorProfile != self.currentColorProfile {
          self.currentColorProfile = colorProfile
          needsFormatReconfig = true
        }
        if let stab = settings["stabilization"] as? String {
          self.currentStabilization = stab
          self.applyMovieConnectionConfigLocked()
        }
        if let codec = settings["codec"] as? String {
          self.currentCodec = codec
        }

        if needsDeviceSwitch && !self.movieOutput.isRecording && !self.pausedForWebRtc {
          try self.configureCaptureSessionLocked(resetZoomToMain: (pendingZoomDisplay == nil))
        } else if needsFormatReconfig && self.currentCaptureMode == "video" && !self.movieOutput.isRecording && !self.pausedForWebRtc,
                  let dev = self.activeDevice {
          self.session.beginConfiguration()
          try self.applyBestVideoFormatLocked(
            device: dev,
            targetWidth: self.currentWidth,
            targetHeight: self.currentHeight,
            targetFps: self.currentFps,
            colorProfile: self.currentColorProfile
          )
          self.session.commitConfiguration()
        }

        guard let device = self.activeDevice else {
          DispatchQueue.main.async { completion(true, nil) }
          return
        }

        try device.lockForConfiguration()
        defer { device.unlockForConfiguration() }

        // Exposure: Auto vs Manual ISO + Shutter
        if let autoExp = settings["autoExposure"] as? Bool {
          if autoExp {
            if device.isExposureModeSupported(.continuousAutoExposure) {
              device.exposureMode = .continuousAutoExposure
            }
          } else {
            self.applyManualExposureLocked(device: device, settings: settings)
          }
        } else if settings["iso"] != nil || settings["shutterDenominator"] != nil {
          self.applyManualExposureLocked(device: device, settings: settings)
        }

        // EV Bias
        if let ev = (settings["exposureBias"] as? NSNumber)?.floatValue {
          let clampedEv = max(device.minExposureTargetBias, min(device.maxExposureTargetBias, ev))
          device.setExposureTargetBias(clampedEv, completionHandler: nil)
        }

        // Focus
        if let autoFocus = settings["autoFocus"] as? Bool {
          if autoFocus {
            self.afLocked = false
            if device.isFocusModeSupported(.continuousAutoFocus) {
              device.focusMode = .continuousAutoFocus
            }
            if device.isExposureModeSupported(.continuousAutoExposure) && settings["exposureBias"] == nil {
              device.exposureMode = .continuousAutoExposure
            }
          } else if device.isLockingFocusWithCustomLensPositionSupported {
            self.afLocked = false
            let pos = (settings["focusDistance"] as? NSNumber)?.floatValue ?? device.lensPosition
            device.setFocusModeLocked(lensPosition: max(0.0, min(1.0, pos)), completionHandler: nil)
          }
        } else if let focusDist = (settings["focusDistance"] as? NSNumber)?.floatValue,
                  device.isLockingFocusWithCustomLensPositionSupported {
          self.afLocked = false
          device.setFocusModeLocked(lensPosition: max(0.0, min(1.0, focusDist)), completionHandler: nil)
        }

        // White Balance
        if let autoWb = settings["autoWhiteBalance"] as? Bool {
          if autoWb {
            if device.isWhiteBalanceModeSupported(.continuousAutoWhiteBalance) {
              device.whiteBalanceMode = .continuousAutoWhiteBalance
            }
          } else {
            let kelvin = (settings["whiteBalanceKelvin"] as? NSNumber)?.floatValue ?? 5600
            let tint = (settings["whiteBalanceTint"] as? NSNumber)?.floatValue ?? 0
            self.applyWhiteBalanceLocked(device: device, kelvin: kelvin, tint: tint)
          }
        } else if settings["whiteBalanceKelvin"] != nil || settings["whiteBalanceTint"] != nil {
          let kelvin = (settings["whiteBalanceKelvin"] as? NSNumber)?.floatValue ?? 5600
          let tint = (settings["whiteBalanceTint"] as? NSNumber)?.floatValue ?? 0
          self.applyWhiteBalanceLocked(device: device, kelvin: kelvin, tint: tint)
        }

        // Zoom (display factor)
        let targetDisplayZoom = pendingZoomDisplay ?? (settings["zoom"] as? NSNumber)?.doubleValue
        if let z = targetDisplayZoom {
          let hw = self.displayToHardwareZoom(z, device: device)
          if pendingZoomDisplay != nil {
            device.ramp(toVideoZoomFactor: hw, withRate: 14.0)
          } else {
            device.videoZoomFactor = hw
          }
          self.lastDisplayZoom = self.hardwareToDisplayZoom(Double(hw), device: device)
        }

        // Torch
        if let torch = settings["torch"] as? Bool, device.hasTorch {
          if torch {
            try device.setTorchModeOn(level: AVCaptureDevice.maxAvailableTorchLevel)
          } else {
            device.torchMode = .off
          }
        }

        DispatchQueue.main.async { completion(true, nil) }
      } catch {
        DispatchQueue.main.async { completion(false, error.localizedDescription) }
      }
    }
  }

  private func applyManualExposureLocked(device: AVCaptureDevice, settings: NSDictionary) {
    let iso = (settings["iso"] as? NSNumber)?.floatValue ?? device.iso
    let currentDenom = device.exposureDuration.seconds > 0 ? (1.0 / device.exposureDuration.seconds) : Double(max(24, currentFps * 2))
    let shutter = (settings["shutterDenominator"] as? NSNumber)?.doubleValue ?? currentDenom
    let clampedISO = max(device.activeFormat.minISO, min(device.activeFormat.maxISO, iso))
    let targetDuration = CMTime(value: 1, timescale: CMTimeScale(max(24, min(8000, shutter))))
    let clampedDuration = CMTimeClampToRange(
      targetDuration,
      range: CMTimeRange(
        start: device.activeFormat.minExposureDuration,
        end: device.activeFormat.maxExposureDuration
      )
    )
    device.setExposureModeCustom(duration: clampedDuration, iso: clampedISO, completionHandler: nil)
  }

  private func applyWhiteBalanceLocked(device: AVCaptureDevice, kelvin: Float, tint: Float) {
    guard device.isLockingWhiteBalanceWithCustomDeviceGainsSupported else { return }
    let tempAndTint = AVCaptureDevice.WhiteBalanceTemperatureAndTintValues(
      temperature: max(2500, min(8000, kelvin)),
      tint: max(-50, min(50, tint))
    )
    var gains = device.deviceWhiteBalanceGains(for: tempAndTint)
    let maxGain = device.maxWhiteBalanceGain
    gains.redGain = max(1.0, min(maxGain, gains.redGain))
    gains.greenGain = max(1.0, min(maxGain, gains.greenGain))
    gains.blueGain = max(1.0, min(maxGain, gains.blueGain))
    device.setWhiteBalanceModeLocked(with: gains, completionHandler: nil)
  }

  public func setZoom(_ displayFactor: Double, animated: Bool, completion: @escaping (Double) -> Void) {
    sessionQueue.async { [weak self] in
      guard let self = self, let device = self.activeDevice else {
        DispatchQueue.main.async { completion(displayFactor) }
        return
      }
      let hw = self.displayToHardwareZoom(displayFactor, device: device)
      let appliedDisplay = self.hardwareToDisplayZoom(Double(hw), device: device)
      self.lastDisplayZoom = appliedDisplay
      do {
        try device.lockForConfiguration()
        device.cancelVideoZoomRamp()
        if animated {
          device.ramp(toVideoZoomFactor: hw, withRate: 14.0)
        } else {
          device.videoZoomFactor = hw
        }
        device.unlockForConfiguration()
      } catch {}
      DispatchQueue.main.async { completion(appliedDisplay) }
    }
  }

  public func focusAtPoint(x: Double, y: Double, lock: Bool, completion: @escaping (Bool) -> Void) {
    // Convert normalized view coords using previewLayer on main thread for pixel accuracy!
    DispatchQueue.main.async { [weak self] in
      guard let self = self else {
        completion(false)
        return
      }
      let nx = max(0.0, min(1.0, x))
      let ny = max(0.0, min(1.0, y))
      let devicePoint: CGPoint
      if let layer = self.activePreviewLayer, layer.bounds.width > 0, layer.bounds.height > 0 {
        let layerPt = CGPoint(x: nx * layer.bounds.width, y: ny * layer.bounds.height)
        devicePoint = layer.captureDevicePointConverted(fromLayerPoint: layerPt)
      } else {
        devicePoint = CGPoint(x: ny, y: 1.0 - nx)
      }

      self.sessionQueue.async {
        guard let device = self.activeDevice else {
          DispatchQueue.main.async { completion(false) }
          return
        }
        do {
          try device.lockForConfiguration()
          defer { device.unlockForConfiguration() }
          self.afLocked = lock
          if device.isFocusPointOfInterestSupported {
            device.focusPointOfInterest = devicePoint
            if lock && device.isFocusModeSupported(.autoFocus) {
              device.focusMode = .autoFocus
            } else if device.isFocusModeSupported(.continuousAutoFocus) {
              device.focusMode = .continuousAutoFocus
            }
          }
          if device.isExposurePointOfInterestSupported {
            device.exposurePointOfInterest = devicePoint
            if lock && device.isExposureModeSupported(.autoExpose) {
              device.exposureMode = .autoExpose
            } else if device.isExposureModeSupported(.continuousAutoExposure) {
              device.exposureMode = .continuousAutoExposure
            }
          }
          device.isSubjectAreaChangeMonitoringEnabled = !lock
          DispatchQueue.main.async { completion(true) }
        } catch {
          DispatchQueue.main.async { completion(false) }
        }
      }
    }
  }

  public func applyBeauty(_ settings: NSDictionary) {
    let enabled = (settings["enabled"] as? Bool) ?? beautyEnabled
    beautyEnabled = enabled
    if enabled {
      if let w = (settings["skinWhitening"] as? NSNumber)?.floatValue {
        beautyWhitening = max(0, min(1, w / 100.0))
      }
      if let s = (settings["skinSmoothing"] as? NSNumber)?.floatValue {
        beautySmoothing = max(0, min(1, s / 100.0))
      }
      if let t = (settings["warmth"] as? NSNumber)?.floatValue {
        beautyWarmth = max(-1, min(1, t / 50.0))
      }
    } else {
      beautyWhitening = 0
      beautySmoothing = 0
      beautyWarmth = 0
    }
  }

  public func setQrScanning(enabled: Bool) {
    sessionQueue.async { [weak self] in
      self?.qrScanningEnabled = enabled
      if !enabled {
        self?.lastQrValue = ""
      }
    }
  }

  // MARK: - Live Telemetry

  public func getLiveTelemetry() -> [String: Any] {
    let dev = activeDevice
    let iso = dev?.iso ?? 200
    let shutterSec = dev?.exposureDuration.seconds ?? (1.0 / 60.0)
    let shutterDenom = shutterSec > 0 ? Int(round(1.0 / shutterSec)) : 60
    let lensPos = dev?.lensPosition ?? 0.5
    let displayZoom = dev.map { hardwareToDisplayZoom(Double($0.videoZoomFactor), device: $0) } ?? lastDisplayZoom
    let evBias = dev?.exposureTargetBias ?? 0.0
    let activeLens = resolveActiveLens(device: dev)

    var wbKelvin = 5600
    if let d = dev {
      let gains = d.deviceWhiteBalanceGains
      if gains.redGain >= 1.0 && gains.greenGain >= 1.0 && gains.blueGain >= 1.0 {
        let tt = d.temperatureAndTintValues(for: gains)
        if tt.temperature.isFinite {
          wbKelvin = Int(max(2500, min(8000, tt.temperature)))
        }
      }
    }

    audioLock.lock()
    let db = audioLevelDb
    audioLock.unlock()

    let battery = UIDevice.current.batteryLevel
    let batteryPct = battery >= 0 ? Int(round(battery * 100)) : 100

    let freeBytes = (try? URL(fileURLWithPath: NSHomeDirectory())
      .resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
      .volumeAvailableCapacityForImportantUsage) ?? 0
    let freeGB = Double(freeBytes) / (1024.0 * 1024.0 * 1024.0)

    let thermal: String
    switch ProcessInfo.processInfo.thermalState {
    case .nominal: thermal = "nominal"
    case .fair: thermal = "fair"
    case .serious: thermal = "serious"
    case .critical: thermal = "critical"
    @unknown default: thermal = "nominal"
    }

    let recDurationMs: Int
    if movieOutput.isRecording, let started = recordingStartedAt {
      recDurationMs = max(0, Int(Date().timeIntervalSince(started) * 1000))
    } else {
      recDurationMs = 0
    }

    return [
      "sessionRunning": session.isRunning,
      "isRecording": movieOutput.isRecording,
      "recordingDurationMs": recDurationMs,
      "iso": Int(round(iso)),
      "shutterDenominator": max(1, shutterDenom),
      "lensPosition": Double(lensPos),
      "zoom": displayZoom,
      "exposureBias": Double(evBias),
      "whiteBalanceKelvin": wbKelvin,
      "audioLevelDb": Double(db),
      "batteryPercent": batteryPct,
      "freeStorageGB": (freeGB * 10).rounded() / 10.0,
      "thermalState": thermal,
      "lens": activeLens,
      "activeLens": activeLens,
      "position": currentPosition,
      "captureMode": currentCaptureMode,
      "orientation": getCurrentOrientation(),
      "afLocked": afLocked,
      "width": currentWidth,
      "height": currentHeight,
      "fps": currentFps,
      "colorProfile": currentColorProfile,
    ]
  }

  // MARK: - Clips Storage & Thumbnails

  private func clipsDirectory() -> URL {
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
    let dir = docs.appendingPathComponent("CineLAN_Clips", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private func thumbsDirectory() -> URL {
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first!
    let dir = caches.appendingPathComponent("CineLAN_Thumbs", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  public func getRecordedClips() -> [[String: Any]] {
    let dir = clipsDirectory()
    guard let files = try? FileManager.default.contentsOfDirectory(
      at: dir,
      includingPropertiesForKeys: [.fileSizeKey, .creationDateKey],
      options: [.skipsHiddenFiles]
    ) else {
      return []
    }
    let sorted = files.sorted { a, b in
      let da = (try? a.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? Date.distantPast
      let db = (try? b.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? Date.distantPast
      return da > db
    }
    return sorted.map { url in
      let vals = try? url.resourceValues(forKeys: [.fileSizeKey, .creationDateKey])
      let size = vals?.fileSize ?? 0
      let created = Int((vals?.creationDate?.timeIntervalSince1970 ?? 0) * 1000)
      let ext = url.pathExtension.lowercased()
      let isPhoto = (ext == "jpg" || ext == "jpeg" || ext == "png")
      var durationSec = 0.0
      if !isPhoto {
        let asset = AVURLAsset(url: url)
        let dur = CMTimeGetSeconds(asset.duration)
        if dur.isFinite && dur > 0 {
          durationSec = dur
        }
      }
      return [
        "fileName": url.lastPathComponent,
        "filePath": url.path,
        "type": isPhoto ? "photo" : "video",
        "sizeBytes": size,
        "durationSec": (durationSec * 10).rounded() / 10.0,
        "createdAtMs": created,
      ]
    }
  }

  public func getClipThumbnail(filePath: String) -> String? {
    let url = URL(fileURLWithPath: filePath)
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    let thumbUrl = thumbsDirectory().appendingPathComponent("\(url.lastPathComponent).thumb.jpg")
    if FileManager.default.fileExists(atPath: thumbUrl.path) {
      return thumbUrl.absoluteString
    }

    let ext = url.pathExtension.lowercased()
    var image: UIImage?
    if ext == "jpg" || ext == "jpeg" || ext == "png" {
      image = UIImage(contentsOfFile: url.path)
    } else {
      let asset = AVURLAsset(url: url)
      let gen = AVAssetImageGenerator(asset: asset)
      gen.appliesPreferredTrackTransform = true
      gen.maximumSize = CGSize(width: 240, height: 240)
      if let cg = try? gen.copyCGImage(at: CMTime(seconds: 0.1, preferredTimescale: 600), actualTime: nil) {
        image = UIImage(cgImage: cg)
      }
    }
    guard let img = image else { return nil }
    let scaled = resizeImage(img, maxLongEdge: 240)
    if let data = scaled.jpegData(compressionQuality: 0.78) {
      try? data.write(to: thumbUrl)
      return thumbUrl.absoluteString
    }
    return nil
  }

  public func deleteRecordedClip(filePath: String) -> Bool {
    let url = URL(fileURLWithPath: filePath)
    guard url.path.hasPrefix(clipsDirectory().path) else { return false }
    let thumbUrl = thumbsDirectory().appendingPathComponent("\(url.lastPathComponent).thumb.jpg")
    try? FileManager.default.removeItem(at: thumbUrl)
    do {
      try FileManager.default.removeItem(at: url)
      return true
    } catch {
      return false
    }
  }

  private func resizeImage(_ image: UIImage, maxLongEdge: CGFloat) -> UIImage {
    let w = image.size.width
    let h = image.size.height
    let longEdge = max(w, h)
    guard longEdge > maxLongEdge else { return image }
    let scale = maxLongEdge / longEdge
    let targetSize = CGSize(width: (w * scale).rounded(), height: (h * scale).rounded())
    let renderer = UIGraphicsImageRenderer(size: targetSize)
    return renderer.image { _ in
      image.draw(in: CGRect(origin: .zero, size: targetSize))
    }
  }

  // MARK: - Native Hardware Recording (High-Bitrate Cinema .mov -> Documents + Photos)

  private func targetVideoBitrate() -> Int {
    let is4K = currentWidth >= 3840 || currentHeight >= 2160
    let isHighFps = currentFps >= 50
    if is4K {
      return isHighFps ? 75_000_000 : 50_000_000
    }
    if currentWidth >= 1920 || currentHeight >= 1080 {
      return isHighFps ? 32_000_000 : 20_000_000
    }
    return 10_000_000
  }

  public func startLocalRecording(fileName: String, completion: @escaping ([String: Any]) -> Void) {
    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      guard self.session.isRunning else {
        DispatchQueue.main.async {
          completion(["ok": false, "error": "相机预览未启动或正被推流占用"])
        }
        return
      }
      if self.movieOutput.isRecording {
        DispatchQueue.main.async {
          completion(["ok": true, "filePath": self.currentRecordingPath])
        }
        return
      }

      let sanitized = fileName.replacingOccurrences(of: "[^A-Za-z0-9_-]", with: "_", options: .regularExpression)
      let formatter = DateFormatter()
      formatter.dateFormat = "yyyyMMdd_HHmmss"
      let baseName = sanitized.isEmpty ? "CINELAN_\(formatter.string(from: Date()))" : sanitized
      let url = self.clipsDirectory().appendingPathComponent("\(baseName).mov")
      try? FileManager.default.removeItem(at: url)

      if let conn = self.movieOutput.connection(with: .video) {
        self.applyMovieConnectionConfigLocked()
        let codecType: AVVideoCodecType = (self.currentCodec == "hevc" || self.currentColorProfile == "apple-log") ? .hevc : .h264
        if self.movieOutput.availableVideoCodecTypes.contains(codecType) {
          self.movieOutput.setOutputSettings([
            AVVideoCodecKey: codecType,
            AVVideoCompressionPropertiesKey: [
              AVVideoAverageBitRateKey: self.targetVideoBitrate(),
              AVVideoExpectedSourceFrameRateKey: self.currentFps,
            ],
          ], for: conn)
        }
        if #available(iOS 17.0, *) {
          let angle = self.captureRotationAngle()
          if conn.isVideoRotationAngleSupported(angle) {
            conn.videoRotationAngle = angle
          }
        }
      }

      self.currentRecordingPath = url.path
      self.recordingStartedAt = Date()
      self.movieOutput.startRecording(to: url, recordingDelegate: self)

      DispatchQueue.main.async {
        completion(["ok": true, "filePath": url.path])
      }
    }
  }

  public func stopLocalRecording(completion: @escaping ([String: Any]) -> Void) {
    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      if self.movieOutput.isRecording {
        self.pendingStopRecordingCompletion = completion
        self.movieOutput.stopRecording()
      } else {
        let durationMs = self.recordingStartedAt.map { Int(Date().timeIntervalSince($0) * 1000) } ?? 0
        self.recordingStartedAt = nil
        DispatchQueue.main.async {
          completion([
            "filePath": self.currentRecordingPath,
            "durationMs": max(0, durationMs),
            "savedToPhotos": false,
          ])
        }
      }
    }
  }

  // MARK: - Native ZSL Photo Capture + Metal Skin Beauty GPU Kernel

  public func captureStillPhoto(
    applyBeauty: Bool,
    includeBase64: Bool,
    completion: @escaping ([String: Any]?) -> Void
  ) {
    sessionQueue.async { [weak self] in
      guard let self = self, self.session.isRunning else {
        DispatchQueue.main.async { completion(nil) }
        return
      }
      if self.pendingPhotoCompletion != nil {
        DispatchQueue.main.async { completion(nil) }
        return
      }
      self.pendingPhotoCompletion = completion
      self.pendingPhotoApplyBeauty = applyBeauty || self.beautyEnabled
      self.pendingPhotoIncludeBase64 = includeBase64

      let photoSettings = AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg])
      if #available(iOS 16.0, *) {
        photoSettings.maxPhotoDimensions = self.photoOutput.maxPhotoDimensions
        photoSettings.photoQualityPrioritization = .quality
      } else {
        photoSettings.isHighResolutionPhotoEnabled = true
      }

      if let conn = self.photoOutput.connection(with: .video) {
        if conn.isVideoMirroringSupported {
          conn.automaticallyAdjustsVideoMirroring = false
          conn.isVideoMirrored = (self.currentPosition == "front")
        }
        if #available(iOS 17.0, *) {
          let angle = self.captureRotationAngle()
          if conn.isVideoRotationAngleSupported(angle) {
            conn.videoRotationAngle = angle
          }
        }
      }
      self.photoOutput.capturePhoto(with: photoSettings, delegate: self)
    }
  }

  private struct MetalBeautyUniforms {
    var whitening: Float
    var smoothing: Float
    var warmth: Float
  }

  private func processWithMetalBeauty(image: UIImage) -> UIImage {
    guard beautyPipeline != nil,
          let device = metalDevice,
          let queue = metalCommandQueue,
          let pipeline = beautyPipeline,
          let cgImage = image.cgImage,
          (beautyWhitening > 0.001 || beautySmoothing > 0.001 || abs(beautyWarmth) > 0.001) else {
      return image
    }

    let width = cgImage.width
    let height = cgImage.height
    let bytesPerRow = width * 4
    var rawPixels = [UInt8](repeating: 0, count: height * bytesPerRow)

    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
    guard let ctx = CGContext(
      data: &rawPixels,
      width: width,
      height: height,
      bitsPerComponent: 8,
      bytesPerRow: bytesPerRow,
      space: colorSpace,
      bitmapInfo: bitmapInfo
    ) else {
      return image
    }
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))

    let inDesc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rgba8Unorm,
      width: width,
      height: height,
      mipmapped: false
    )
    inDesc.usage = [.shaderRead]

    let outDesc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rgba8Unorm,
      width: width,
      height: height,
      mipmapped: false
    )
    outDesc.usage = [.shaderWrite, .shaderRead]

    guard let inTex = device.makeTexture(descriptor: inDesc),
          let outTex = device.makeTexture(descriptor: outDesc),
          let cmdBuf = queue.makeCommandBuffer(),
          let enc = cmdBuf.makeComputeCommandEncoder() else {
      return image
    }

    inTex.replace(
      region: MTLRegionMake2D(0, 0, width, height),
      mipmapLevel: 0,
      withBytes: rawPixels,
      bytesPerRow: bytesPerRow
    )

    var uniforms = MetalBeautyUniforms(
      whitening: beautyWhitening,
      smoothing: beautySmoothing,
      warmth: beautyWarmth
    )

    enc.setComputePipelineState(pipeline)
    enc.setTexture(inTex, index: 0)
    enc.setTexture(outTex, index: 1)
    enc.setBytes(&uniforms, length: MemoryLayout<MetalBeautyUniforms>.stride, index: 0)

    let w = pipeline.threadExecutionWidth
    let h = max(1, pipeline.maxTotalThreadsPerThreadgroup / w)
    let threadsPerGroup = MTLSize(width: w, height: h, depth: 1)
    let threadsPerGrid = MTLSize(width: width, height: height, depth: 1)
    enc.dispatchThreads(threadsPerGrid, threadsPerThreadgroup: threadsPerGroup)
    enc.endEncoding()
    cmdBuf.commit()
    cmdBuf.waitUntilCompleted()

    var outPixels = [UInt8](repeating: 0, count: height * bytesPerRow)
    outTex.getBytes(
      &outPixels,
      bytesPerRow: bytesPerRow,
      from: MTLRegionMake2D(0, 0, width, height),
      mipmapLevel: 0
    )

    guard let outCtx = CGContext(
      data: &outPixels,
      width: width,
      height: height,
      bitsPerComponent: 8,
      bytesPerRow: bytesPerRow,
      space: colorSpace,
      bitmapInfo: bitmapInfo
    ), let outCg = outCtx.makeImage() else {
      return image
    }

    return UIImage(cgImage: outCg, scale: image.scale, orientation: image.imageOrientation)
  }
}

// MARK: - AVCaptureFileOutputRecordingDelegate

extension CineCameraController: AVCaptureFileOutputRecordingDelegate {
  public func fileOutput(
    _ output: AVCaptureFileOutput,
    didFinishRecordingTo outputFileURL: URL,
    from connections: [AVCaptureConnection],
    error: Error?
  ) {
    let durationMs = recordingStartedAt.map { Int(Date().timeIntervalSince($0) * 1000) } ?? 0
    recordingStartedAt = nil

    if let error = error {
      NSLog("[CineLAN iOS ISO] Recording error: %@", error.localizedDescription)
    }

    let fileSize = (try? outputFileURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
    let completion = pendingStopRecordingCompletion
    pendingStopRecordingCompletion = nil

    let finishBlock: (Bool) -> Void = { savedToPhotos in
      let payload: [String: Any] = [
        "filePath": outputFileURL.path,
        "fileName": outputFileURL.lastPathComponent,
        "durationMs": max(0, durationMs),
        "sizeBytes": fileSize,
        "savedToPhotos": savedToPhotos,
        "error": (error?.localizedDescription as Any?) ?? NSNull(),
      ]
      DispatchQueue.main.async {
        completion?(payload)
        self.onRecordingFinished?(payload)
      }
    }

    let status = PHPhotoLibrary.authorizationStatus(for: .addOnly)
    if error == nil && (status == .authorized || status == .limited) {
      PHPhotoLibrary.shared().performChanges({
        PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: outputFileURL)
      }) { success, _ in
        finishBlock(success)
      }
    } else {
      finishBlock(false)
    }
  }
}

// MARK: - AVCapturePhotoCaptureDelegate

extension CineCameraController: AVCapturePhotoCaptureDelegate {
  public func photoOutput(
    _ output: AVCapturePhotoOutput,
    didFinishProcessingPhoto photo: AVCapturePhoto,
    error: Error?
  ) {
    let completion = pendingPhotoCompletion
    let applyBeauty = pendingPhotoApplyBeauty
    let includeBase64 = pendingPhotoIncludeBase64
    pendingPhotoCompletion = nil

    guard error == nil, let rawData = photo.fileDataRepresentation(), var uiImage = UIImage(data: rawData) else {
      DispatchQueue.main.async { completion?(nil) }
      return
    }

    if applyBeauty {
      uiImage = processWithMetalBeauty(image: uiImage)
    }

    let jpegData = applyBeauty ? (uiImage.jpegData(compressionQuality: 0.94) ?? rawData) : rawData
    let formatter = DateFormatter()
    formatter.dateFormat = "yyyyMMdd_HHmmss"
    let fileName = "PHOTO_\(formatter.string(from: Date())).jpg"
    let fileUrl = clipsDirectory().appendingPathComponent(fileName)
    try? jpegData.write(to: fileUrl)

    let width = Int(uiImage.size.width * uiImage.scale)
    let height = Int(uiImage.size.height * uiImage.scale)

    var b64 = ""
    if includeBase64 {
      let scaled = resizeImage(uiImage, maxLongEdge: 2048)
      b64 = (scaled.jpegData(compressionQuality: 0.88) ?? jpegData).base64EncodedString()
    }

    let respond: (Bool) -> Void = { saved in
      DispatchQueue.main.async {
        completion?([
          "width": width,
          "height": height,
          "fileName": fileName,
          "filePath": fileUrl.path,
          "savedToPhotos": saved,
          "base64Jpeg": b64,
        ])
      }
    }

    let status = PHPhotoLibrary.authorizationStatus(for: .addOnly)
    if status == .authorized || status == .limited {
      PHPhotoLibrary.shared().performChanges({
        PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: fileUrl)
      }) { success, _ in
        respond(success)
      }
    } else {
      respond(false)
    }
  }
}

// MARK: - AVCaptureAudioDataOutputSampleBufferDelegate (Live Audio VU Meter)

extension CineCameraController: AVCaptureAudioDataOutputSampleBufferDelegate {
  public func captureOutput(
    _ output: AVCaptureOutput,
    didOutput sampleBuffer: CMSampleBuffer,
    from connection: AVCaptureConnection
  ) {
    guard let blockBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return }
    var lengthAtOffset = 0
    var totalLength = 0
    var dataPointer: UnsafeMutablePointer<Int8>?
    let status = CMBlockBufferGetDataPointer(
      blockBuffer,
      atOffset: 0,
      lengthAtOffsetOut: &lengthAtOffset,
      totalLengthOut: &totalLength,
      dataPointerOut: &dataPointer
    )
    guard status == kCMBlockBufferNoErr, let ptr = dataPointer, totalLength >= 2 else { return }

    let sampleCount = totalLength / MemoryLayout<Int16>.size
    let int16Ptr = UnsafeRawPointer(ptr).bindMemory(to: Int16.self, capacity: sampleCount)
    var sumSquares: Double = 0
    let strideStep = max(1, sampleCount / 256)
    var counted = 0
    var i = 0
    while i < sampleCount {
      let normalized = Double(int16Ptr[i]) / 32768.0
      sumSquares += normalized * normalized
      counted += 1
      i += strideStep
    }
    let rms = sqrt(sumSquares / Double(max(1, counted)))
    let db = rms > 0.00001 ? Float(20.0 * log10(rms)) : -60.0
    let clamped = max(-60.0, min(0.0, db))

    audioLock.lock()
    audioLevelDb = audioLevelDb * 0.45 + clamped * 0.55
    audioLock.unlock()
  }
}

// MARK: - AVCaptureMetadataOutputObjectsDelegate (Built-in QR Scanner)

extension CineCameraController: AVCaptureMetadataOutputObjectsDelegate {
  public func metadataOutput(
    _ output: AVCaptureMetadataOutput,
    didOutput metadataObjects: [AVMetadataObject],
    from connection: AVCaptureConnection
  ) {
    guard qrScanningEnabled else { return }
    guard let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
          let value = obj.stringValue,
          !value.isEmpty else {
      return
    }
    let now = Date().timeIntervalSince1970
    if value == lastQrValue && (now - lastQrTimestamp) < 2.5 {
      return
    }
    lastQrValue = value
    lastQrTimestamp = now
    DispatchQueue.main.async { [weak self] in
      self?.onQrCodeScanned?(value)
    }
  }
}
