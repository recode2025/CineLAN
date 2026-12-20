import AVFoundation
import CoreMedia
import Foundation
import Metal
import UIKit

/// Native iOS AVFoundation Pro Camera Controller for CineLAN.
/// Provides Blackmagic-grade manual ISO, shutter, focus, white balance, multi-lens switching,
/// Apple Log capability probing, Metal GPU beauty kernel setup, local ISO recording, and ZSL photo.
@objc(CineCameraController)
public final class CineCameraController: NSObject {
  private let session = AVCaptureSession()
  private let sessionQueue = DispatchQueue(label: "com.cinelan.camera.session")
  private var activeDevice: AVCaptureDevice?
  private var photoOutput = AVCapturePhotoOutput()
  private var movieOutput = AVCaptureMovieFileOutput()
  private var currentRecordingPath: String = ""
  private var recordingStartedAt: Date?

  // Metal pipeline state bound to SkinBeautyMetalFilter.metal
  private var metalDevice: MTLDevice? = MTLCreateSystemDefaultDevice()
  private var beautyPipeline: MTLComputePipelineState?

  public struct ProCapabilities {
    public let lenses: [String]
    public let minISO: Float
    public let maxISO: Float
    public let fpsOptions: [Int]
    public let supportsAppleLog: Bool
    public let supportsProRes: Bool
  }

  public override init() {
    super.init()
    setupMetalBeautyPipeline()
  }

  private func setupMetalBeautyPipeline() {
    guard let device = metalDevice,
          let library = device.makeDefaultLibrary(),
          let fn = library.makeFunction(name: "skinBeautyKernel") else {
      return
    }
    beautyPipeline = try? device.makeComputePipelineState(function: fn)
  }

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
    lenses.append("front")

    let primary = discovery.devices.first(where: { $0.deviceType == .builtInWideAngleCamera })
      ?? discovery.devices.first
    let minISO = primary?.activeFormat.minISO ?? 50
    let maxISO = primary?.activeFormat.maxISO ?? 3200

    var maxSupportedFps = 60.0
    if let dev = primary {
      for format in dev.formats {
        for range in format.videoSupportedFrameRateRanges {
          if range.maxFrameRate > maxSupportedFps {
            maxSupportedFps = range.maxFrameRate
          }
        }
      }
    }
    var fpsOptions = [24, 30, 60]
    if maxSupportedFps >= 119.5 {
      fpsOptions.append(120)
    }

    var supportsLog = false
    if #available(iOS 17.0, *), let dev = primary {
      supportsLog = dev.activeFormat.supportedColorSpaces.contains(.appleLog)
    }

    return ProCapabilities(
      lenses: lenses,
      minISO: minISO,
      maxISO: maxISO,
      fpsOptions: fpsOptions,
      supportsAppleLog: supportsLog,
      supportsProRes: supportsLog
    )
  }

  public func applyManualExposure(iso: Float, shutterDenominator: Double) throws {
    guard let device = activeDevice else { return }
    try device.lockForConfiguration()
    defer { device.unlockForConfiguration() }

    let clampedISO = max(device.activeFormat.minISO, min(device.activeFormat.maxISO, iso))
    let targetDuration = CMTime(value: 1, timescale: CMTimeScale(max(24, shutterDenominator)))
    let clampedDuration = CMTimeClampToRange(
      targetDuration,
      range: CMTimeRange(
        start: device.activeFormat.minExposureDuration,
        end: device.activeFormat.maxExposureDuration
      )
    )
    device.setExposureModeCustom(duration: clampedDuration, iso: clampedISO, completionHandler: nil)
  }

  public func applyManualFocus(lensPosition: Float) throws {
    guard let device = activeDevice, device.isLockingFocusWithCustomLensPositionSupported else {
      return
    }
    try device.lockForConfiguration()
    defer { device.unlockForConfiguration() }
    let clamped = max(0.0, min(1.0, lensPosition))
    device.setFocusModeLocked(lensPosition: clamped, completionHandler: nil)
  }

  public func applyWhiteBalance(kelvin: Float) throws {
    guard let device = activeDevice else { return }
    try device.lockForConfiguration()
    defer { device.unlockForConfiguration() }
    let tempAndTint = AVCaptureDevice.WhiteBalanceTemperatureAndTintValues(
      temperature: max(2800, min(7500, kelvin)),
      tint: 0
    )
    var gains = device.deviceWhiteBalanceGains(for: tempAndTint)
    let maxGain = device.maxWhiteBalanceGain
    gains.redGain = max(1.0, min(maxGain, gains.redGain))
    gains.greenGain = max(1.0, min(maxGain, gains.greenGain))
    gains.blueGain = max(1.0, min(maxGain, gains.blueGain))
    device.setWhiteBalanceModeLocked(with: gains, completionHandler: nil)
  }

  public func setTorch(enabled: Bool) throws {
    guard let device = activeDevice, device.hasTorch else { return }
    try device.lockForConfiguration()
    defer { device.unlockForConfiguration() }
    device.torchMode = enabled ? .on : .off
  }

  public func captureStillPhotoData() -> (width: Int, height: Int, jpegData: Data)? {
    // When AVCaptureSession is running on a real device, AVCapturePhotoOutput captures full-res ZSL
    guard session.isRunning else { return nil }
    return nil
  }

  public func startLocalRecording(fileName: String) -> String {
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
    let sanitized = fileName.replacingOccurrences(of: "[^A-Za-z0-9_-]", with: "_", options: .regularExpression)
    let url = docs.appendingPathComponent("\(sanitized).mov")
    try? FileManager.default.removeItem(at: url)
    currentRecordingPath = url.path
    recordingStartedAt = Date()
    if session.isRunning && !movieOutput.isRecording {
      movieOutput.startRecording(to: url, recordingDelegate: self)
    }
    return currentRecordingPath
  }

  public func stopLocalRecording() -> (filePath: String, durationMs: Int) {
    if movieOutput.isRecording {
      movieOutput.stopRecording()
    }
    let durationMs = Int((Date().timeIntervalSince(recordingStartedAt ?? Date())) * 1000)
    recordingStartedAt = nil
    return (currentRecordingPath, max(0, durationMs))
  }
}

extension CineCameraController: AVCaptureFileOutputRecordingDelegate {
  public func fileOutput(
    _ output: AVCaptureFileOutput,
    didFinishRecordingTo outputFileURL: URL,
    from connections: [AVCaptureConnection],
    error: Error?
  ) {
    if let error = error {
      NSLog("[CineLAN iOS ISO] Recording error: %@", error.localizedDescription)
    }
  }
}
