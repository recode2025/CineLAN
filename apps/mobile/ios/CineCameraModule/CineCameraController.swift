import AVFoundation
import CoreMedia
import CoreVideo
import Foundation
import Metal
import Photos
import UIKit

/// Production-grade Blackmagic-style iOS AVFoundation + Metal Pro Camera Controller for CineLAN.
/// Manages a real live AVCaptureSession with multi-lens switching, custom format/FPS/Apple Log,
/// manual ISO/shutter/EV/focus/WB/zoom/torch, tap-to-focus, real-time audio VU metering,
/// hardware .mov recording (saved to Documents & Photos), ZSL photo capture with Metal skin beauty,
/// and built-in QR code scanning for one-tap LAN Director pairing.
@objc(CineCameraController)
public final class CineCameraController: NSObject {
  @objc public static let shared = CineCameraController()

  @objc public let session = AVCaptureSession()
  private let sessionQueue = DispatchQueue(label: "com.cinelan.camera.session", qos: .userInitiated)
  private let audioQueue = DispatchQueue(label: "com.cinelan.camera.audio", qos: .utility)
  private let metadataQueue = DispatchQueue(label: "com.cinelan.camera.metadata", qos: .utility)

  private var videoInput: AVCaptureDeviceInput?
  private var audioInput: AVCaptureDeviceInput?
  private var activeDevice: AVCaptureDevice?
  private let photoOutput = AVCapturePhotoOutput()
  private let movieOutput = AVCaptureMovieFileOutput()
  private let audioDataOutput = AVCaptureAudioDataOutput()
  private let metadataOutput = AVCaptureMetadataOutput()

  private var isConfigured = false
  private var pausedForWebRtc = false

  // Current camera state
  private var currentLens: String = "wide"
  private var currentWidth: Int = 1920
  private var currentHeight: Int = 1080
  private var currentFps: Int = 30
  private var currentColorProfile: String = "rec709"
  private var currentStabilization: String = "standard"
  private var currentCodec: String = "h264"
  private var qrScanningEnabled: Bool = false
  private var lastQrValue: String = ""
  private var lastQrTimestamp: TimeInterval = 0

  // Recording state
  private var currentRecordingPath: String = ""
  private var recordingStartedAt: Date?
  private var pendingStopRecordingCompletion: (([String: Any]) -> Void)?

  // Photo capture state
  private var pendingPhotoCompletion: (([String: Any]?) -> Void)?
  private var pendingPhotoApplyBeauty: Bool = false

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

  // Metal compute pipeline bound to SkinBeautyMetalFilter.metal
  private var metalDevice: MTLDevice? = MTLCreateSystemDefaultDevice()
  private var metalCommandQueue: MTLCommandQueue?
  private var beautyPipeline: MTLComputePipelineState?

  public struct ProCapabilities {
    public let lenses: [String]
    public let minISO: Float
    public let maxISO: Float
    public let minZoom: Float
    public let maxZoom: Float
    public let fpsOptions: [Int]
    public let supportsAppleLog: Bool
    public let supportsProRes: Bool
  }

  public override init() {
    super.init()
    UIDevice.current.isBatteryMonitoringEnabled = true
    setupMetalBeautyPipeline()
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
    let discovery = AVCaptureDevice.DiscoverySession(
      deviceTypes: [
        .builtInUltraWideCamera,
        .builtInWideAngleCamera,
        .builtInTelephotoCamera,
      ],
      mediaType: .video,
      position: .back
    )

    var lenses: [String] = []
    for dev in discovery.devices {
      switch dev.deviceType {
      case .builtInUltraWideCamera: lenses.append("ultra-wide")
      case .builtInWideAngleCamera: lenses.append("wide")
      case .builtInTelephotoCamera: lenses.append("telephoto")
      default: break
      }
    }
    if lenses.isEmpty {
      lenses.append("wide")
    }
    lenses.append("front")

    let primary = activeDevice
      ?? discovery.devices.first(where: { $0.deviceType == .builtInWideAngleCamera })
      ?? discovery.devices.first
    let minISO = primary?.activeFormat.minISO ?? 50
    let maxISO = primary?.activeFormat.maxISO ?? 3200
    let minZoom = Float(primary?.minAvailableVideoZoomFactor ?? 1.0)
    let maxZoom = Float(min(primary?.maxAvailableVideoZoomFactor ?? 10.0, 15.0))

    var maxSupportedFps = 60.0
    var supportsLog = false
    if let dev = primary {
      for format in dev.formats {
        for range in format.videoSupportedFrameRateRanges {
          if range.maxFrameRate > maxSupportedFps {
            maxSupportedFps = range.maxFrameRate
          }
        }
        if #available(iOS 17.0, *) {
          if format.supportedColorSpaces.contains(.appleLog) {
            supportsLog = true
          }
        }
      }
    }
    var fpsOptions = [24, 25, 30, 60]
    if maxSupportedFps >= 119.5 {
      fpsOptions.append(120)
    }

    return ProCapabilities(
      lenses: lenses,
      minISO: minISO,
      maxISO: maxISO,
      minZoom: minZoom,
      maxZoom: maxZoom,
      fpsOptions: fpsOptions,
      supportsAppleLog: supportsLog,
      supportsProRes: supportsLog
    )
  }

  // MARK: - Session Lifecycle

  public func startSession(
    lens: String = "wide",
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
          self.startSession(lens: lens, width: width, height: height, fps: fps, colorProfile: colorProfile, completion: completion)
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
      self.currentLens = lens
      self.currentWidth = width
      self.currentHeight = height
      self.currentFps = fps
      self.currentColorProfile = colorProfile

      do {
        try self.configureAudioSession()
        try self.configureCaptureSessionLocked()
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
        try? self.configureCaptureSessionLocked()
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

  private func resolveCameraDevice(for lens: String) -> AVCaptureDevice? {
    if lens == "front" {
      return AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front)
    }
    let type: AVCaptureDevice.DeviceType
    switch lens {
    case "ultra-wide":
      type = .builtInUltraWideCamera
    case "telephoto":
      type = .builtInTelephotoCamera
    default:
      type = .builtInWideAngleCamera
    }
    if let exact = AVCaptureDevice.default(type, for: .video, position: .back) {
      return exact
    }
    return AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
      ?? AVCaptureDevice.default(for: .video)
  }

  private func configureCaptureSessionLocked() throws {
    session.beginConfiguration()
    defer { session.commitConfiguration() }

    session.sessionPreset = .inputPriority

    // 1. Video input
    guard let device = resolveCameraDevice(for: currentLens) else {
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

    // 2. Audio input (when permitted)
    if audioInput == nil && AVCaptureDevice.authorizationStatus(for: .audio) == .authorized {
      if let mic = AVCaptureDevice.default(for: .audio),
         let newAudioInput = try? AVCaptureDeviceInput(device: mic),
         session.canAddInput(newAudioInput) {
        session.addInput(newAudioInput)
        audioInput = newAudioInput
      }
    }

    // 3. Outputs (add once)
    if !isConfigured {
      if session.canAddOutput(movieOutput) {
        session.addOutput(movieOutput)
      }
      if session.canAddOutput(photoOutput) {
        session.addOutput(photoOutput)
        photoOutput.isHighResolutionCaptureEnabled = true
        if #available(iOS 16.0, *) {
          photoOutput.maxPhotoQualityPrioritization = .balanced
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

    // 4. Configure best matching cinema format + FPS + color space
    try applyActiveFormatLocked(
      device: device,
      targetWidth: currentWidth,
      targetHeight: currentHeight,
      targetFps: currentFps,
      colorProfile: currentColorProfile
    )

    // 5. Configure movie connection stabilization & orientation
    applyMovieConnectionConfigLocked()
  }

  private func applyActiveFormatLocked(
    device: AVCaptureDevice,
    targetWidth: Int,
    targetHeight: Int,
    targetFps: Int,
    colorProfile: String
  ) throws {
    let desiredFps = Double(max(24, targetFps))
    let wantLog = (colorProfile == "apple-log" || colorProfile == "log")
    let wantHlg = (colorProfile == "hlg")

    var bestFormat: AVCaptureDevice.Format?
    var bestScore = -1_000_000

    for format in device.formats {
      let dims = CMVideoFormatDescriptionGetDimensions(format.formatDescription)
      let w = Int(dims.width)
      let h = Int(dims.height)
      let supportsFps = format.videoSupportedFrameRateRanges.contains {
        $0.minFrameRate <= desiredFps + 0.5 && $0.maxFrameRate >= desiredFps - 0.5
      }
      if !supportsFps { continue }

      let dimDiff = abs(w - targetWidth) + abs(h - targetHeight)
      var score = 100_000 - dimDiff * 20

      // Prefer 16:9 cinema aspect ratio
      if w * 9 == h * 16 {
        score += 15_000
      }

      if #available(iOS 17.0, *), wantLog && format.supportedColorSpaces.contains(.appleLog) {
        score += 30_000
      } else if wantHlg && format.supportedColorSpaces.contains(.HLG_BT2020) {
        score += 20_000
      } else if !wantLog && !wantHlg && format.supportedColorSpaces.contains(.sRGB) {
        score += 5_000
      }

      if !format.isVideoBinned {
        score += 1_000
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
      conn.isVideoMirrored = (currentLens == "front")
    }
  }

  // MARK: - Pro Manual Camera Controls

  private func resolvedActiveDevice() -> AVCaptureDevice? {
    return activeDevice ?? resolveCameraDevice(for: currentLens)
  }

  public func switchLens(_ lens: String, completion: @escaping (Bool, String?) -> Void) {
    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      if self.movieOutput.isRecording {
        DispatchQueue.main.async { completion(false, "录制过程中无法切换物理镜头") }
        return
      }
      self.currentLens = lens
      guard !self.pausedForWebRtc else {
        DispatchQueue.main.async { completion(true, nil) }
        return
      }
      do {
        try self.configureCaptureSessionLocked()
        DispatchQueue.main.async { completion(true, nil) }
      } catch {
        DispatchQueue.main.async { completion(false, error.localizedDescription) }
      }
    }
  }

  public func applySettings(_ settings: NSDictionary, completion: @escaping (Bool, String?) -> Void) {
    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      do {
        var needsFormatReconfig = false
        var needsLensSwitch = false

        if let lens = settings["lens"] as? String, lens != self.currentLens {
          self.currentLens = lens
          needsLensSwitch = true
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

        if needsLensSwitch && !self.movieOutput.isRecording && !self.pausedForWebRtc {
          try self.configureCaptureSessionLocked()
        } else if needsFormatReconfig && !self.movieOutput.isRecording && !self.pausedForWebRtc,
                  let dev = self.activeDevice {
          self.session.beginConfiguration()
          try self.applyActiveFormatLocked(
            device: dev,
            targetWidth: self.currentWidth,
            targetHeight: self.currentHeight,
            targetFps: self.currentFps,
            colorProfile: self.currentColorProfile
          )
          self.session.commitConfiguration()
        }

        guard let device = self.resolvedActiveDevice() else {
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
            let iso = (settings["iso"] as? NSNumber)?.floatValue ?? device.iso
            let shutter = (settings["shutterDenominator"] as? NSNumber)?.doubleValue ?? Double(max(24, self.currentFps * 2))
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
        } else if settings["iso"] != nil || settings["shutterDenominator"] != nil {
          let iso = (settings["iso"] as? NSNumber)?.floatValue ?? device.iso
          let currentDenom = device.exposureDuration.seconds > 0 ? (1.0 / device.exposureDuration.seconds) : 60.0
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

        // Exposure Bias (EV)
        if let ev = (settings["exposureBias"] as? NSNumber)?.floatValue {
          let clampedEv = max(device.minExposureTargetBias, min(device.maxExposureTargetBias, ev))
          device.setExposureTargetBias(clampedEv, completionHandler: nil)
        }

        // Focus: Auto vs Manual Lens Position
        if let autoFocus = settings["autoFocus"] as? Bool {
          if autoFocus {
            if device.isFocusModeSupported(.continuousAutoFocus) {
              device.focusMode = .continuousAutoFocus
            }
          } else if device.isLockingFocusWithCustomLensPositionSupported {
            let pos = (settings["focusDistance"] as? NSNumber)?.floatValue ?? device.lensPosition
            device.setFocusModeLocked(lensPosition: max(0.0, min(1.0, pos)), completionHandler: nil)
          }
        } else if let focusDist = (settings["focusDistance"] as? NSNumber)?.floatValue,
                  device.isLockingFocusWithCustomLensPositionSupported {
          device.setFocusModeLocked(lensPosition: max(0.0, min(1.0, focusDist)), completionHandler: nil)
        }

        // White Balance: Auto vs Manual Kelvin + Tint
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

        // Zoom
        if let zoom = (settings["zoom"] as? NSNumber)?.doubleValue {
          let minZ = Double(device.minAvailableVideoZoomFactor)
          let maxZ = Double(min(device.maxAvailableVideoZoomFactor, 15.0))
          device.videoZoomFactor = CGFloat(max(minZ, min(maxZ, zoom)))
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

  public func focusAtPoint(x: Double, y: Double, completion: @escaping (Bool) -> Void) {
    sessionQueue.async { [weak self] in
      guard let self = self, let device = self.resolvedActiveDevice() else {
        DispatchQueue.main.async { completion(false) }
        return
      }
      let pt = CGPoint(x: max(0.0, min(1.0, x)), y: max(0.0, min(1.0, y)))
      do {
        try device.lockForConfiguration()
        defer { device.unlockForConfiguration() }
        if device.isFocusPointOfInterestSupported {
          device.focusPointOfInterest = pt
          if device.isFocusModeSupported(.autoFocus) {
            device.focusMode = .autoFocus
          } else if device.isFocusModeSupported(.continuousAutoFocus) {
            device.focusMode = .continuousAutoFocus
          }
        }
        if device.isExposurePointOfInterestSupported {
          device.exposurePointOfInterest = pt
          if device.isExposureModeSupported(.autoExpose) {
            device.exposureMode = .autoExpose
          } else if device.isExposureModeSupported(.continuousAutoExposure) {
            device.exposureMode = .continuousAutoExposure
          }
        }
        DispatchQueue.main.async { completion(true) }
      } catch {
        DispatchQueue.main.async { completion(false) }
      }
    }
  }

  public func setZoom(_ factor: Double, completion: @escaping (Double) -> Void) {
    sessionQueue.async { [weak self] in
      guard let self = self, let device = self.resolvedActiveDevice() else {
        DispatchQueue.main.async { completion(1.0) }
        return
      }
      let minZ = Double(device.minAvailableVideoZoomFactor)
      let maxZ = Double(min(device.maxAvailableVideoZoomFactor, 15.0))
      let clamped = max(minZ, min(maxZ, factor))
      do {
        try device.lockForConfiguration()
        device.videoZoomFactor = CGFloat(clamped)
        device.unlockForConfiguration()
      } catch {}
      DispatchQueue.main.async { completion(clamped) }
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

  // MARK: - Live Telemetry & Clips Storage

  public func getLiveTelemetry() -> [String: Any] {
    let dev = activeDevice
    let iso = dev?.iso ?? 200
    let shutterSec = dev?.exposureDuration.seconds ?? (1.0 / 60.0)
    let shutterDenom = shutterSec > 0 ? Int(round(1.0 / shutterSec)) : 60
    let lensPos = dev?.lensPosition ?? 0.5
    let zoom = Double(dev?.videoZoomFactor ?? 1.0)
    let evBias = dev?.exposureTargetBias ?? 0.0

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
      "zoom": zoom,
      "exposureBias": Double(evBias),
      "whiteBalanceKelvin": wbKelvin,
      "audioLevelDb": Double(db),
      "batteryPercent": batteryPct,
      "freeStorageGB": (freeGB * 10).rounded() / 10.0,
      "thermalState": thermal,
      "lens": currentLens,
      "width": currentWidth,
      "height": currentHeight,
      "fps": currentFps,
      "colorProfile": currentColorProfile,
    ]
  }

  private func clipsDirectory() -> URL {
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
    let dir = docs.appendingPathComponent("CineLAN_Clips", isDirectory: true)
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

  public func deleteRecordedClip(filePath: String) -> Bool {
    let url = URL(fileURLWithPath: filePath)
    guard url.path.hasPrefix(clipsDirectory().path) else { return false }
    do {
      try FileManager.default.removeItem(at: url)
      return true
    } catch {
      return false
    }
  }

  // MARK: - Native Hardware Recording (.mov -> Documents + Photos Library)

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
          self.movieOutput.setOutputSettings([AVVideoCodecKey: codecType], for: conn)
        }
        if #available(iOS 17.0, *) {
          let angle = self.currentVideoRotationAngle()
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

  public func captureStillPhoto(applyBeauty: Bool, completion: @escaping ([String: Any]?) -> Void) {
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

      let photoSettings = AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg])
      photoSettings.isHighResolutionPhotoEnabled = true
      if let conn = self.photoOutput.connection(with: .video), #available(iOS 17.0, *) {
        let angle = self.currentVideoRotationAngle()
        if conn.isVideoRotationAngleSupported(angle) {
          conn.videoRotationAngle = angle
        }
      }
      self.photoOutput.capturePhoto(with: photoSettings, delegate: self)
    }
  }

  private func currentVideoRotationAngle() -> CGFloat {
    switch UIDevice.current.orientation {
    case .landscapeLeft: return 0
    case .landscapeRight: return 180
    case .portraitUpsideDown: return 270
    default: return 90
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
    pendingPhotoCompletion = nil

    guard error == nil, let rawData = photo.fileDataRepresentation(), var uiImage = UIImage(data: rawData) else {
      DispatchQueue.main.async { completion?(nil) }
      return
    }

    if applyBeauty {
      uiImage = processWithMetalBeauty(image: uiImage)
    }

    let jpegData = uiImage.jpegData(compressionQuality: 0.92) ?? rawData
    let formatter = DateFormatter()
    formatter.dateFormat = "yyyyMMdd_HHmmss"
    let fileName = "PHOTO_\(formatter.string(from: Date())).jpg"
    let fileUrl = clipsDirectory().appendingPathComponent(fileName)
    try? jpegData.write(to: fileUrl)

    let width = Int(uiImage.size.width * uiImage.scale)
    let height = Int(uiImage.size.height * uiImage.scale)

    let respond: (Bool) -> Void = { saved in
      DispatchQueue.main.async {
        completion?([
          "width": width,
          "height": height,
          "fileName": fileName,
          "filePath": fileUrl.path,
          "savedToPhotos": saved,
          "base64Jpeg": jpegData.base64EncodedString(),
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
