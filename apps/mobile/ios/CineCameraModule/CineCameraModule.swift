import Foundation
import React

@objc(CineCameraModule)
public final class CineCameraModule: NSObject {
  private let controller = CineCameraController()
  private var beautyWhitening: Float = 0.0
  private var beautySmoothing: Float = 0.0
  private var beautyWarmth: Float = 0.0

  @objc
  public static func requiresMainQueueSetup() -> Bool {
    return true
  }

  @objc
  public func probeCapabilities(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let caps = controller.probeCapabilities()
    resolve([
      "hardwareLevel": "avfoundation-pro",
      "lenses": caps.lenses,
      "isoRange": [caps.minISO, caps.maxISO],
      "shutterRange": [24, 8000],
      "zoomRange": [0.5, 10.0],
      "fpsOptions": caps.fpsOptions,
      "resolutions": [
        ["width": 1280, "height": 720, "label": "720p HD"],
        ["width": 1920, "height": 1080, "label": "1080p FHD"],
        ["width": 3840, "height": 2160, "label": "4K UHD"],
      ],
      "supportsManualExposure": true,
      "supportsManualFocus": true,
      "supportsManualWhiteBalance": true,
      "supportsTorch": true,
      "supportsAppleLog": caps.supportsAppleLog,
      "supportsProRes": caps.supportsProRes,
      "supportsZslPhoto": true,
    ])
  }

  @objc
  public func applySettings(
    _ settings: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    do {
      if let autoExp = settings["autoExposure"] as? Bool, !autoExp {
        let iso = (settings["iso"] as? NSNumber)?.floatValue ?? 200
        let shutter = (settings["shutterDenominator"] as? NSNumber)?.doubleValue ?? 60
        try controller.applyManualExposure(iso: iso, shutterDenominator: shutter)
      }
      if let autoFocus = settings["autoFocus"] as? Bool, !autoFocus,
         let focusDist = (settings["focusDistance"] as? NSNumber)?.floatValue {
        try controller.applyManualFocus(lensPosition: focusDist)
      }
      if let autoWb = settings["autoWhiteBalance"] as? Bool, !autoWb,
         let kelvin = (settings["whiteBalanceKelvin"] as? NSNumber)?.floatValue {
        try controller.applyWhiteBalance(kelvin: kelvin)
      }
      if let torch = settings["torch"] as? Bool {
        try controller.setTorch(enabled: torch)
      }
      resolve(true)
    } catch {
      reject("CAMERA_SETTINGS_ERR", error.localizedDescription, error)
    }
  }

  @objc
  public func applyBeauty(
    _ settings: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let enabled = (settings["enabled"] as? Bool) ?? false
    if enabled {
      beautyWhitening = ((settings["skinWhitening"] as? NSNumber)?.floatValue ?? 0) / 100.0
      beautySmoothing = ((settings["skinSmoothing"] as? NSNumber)?.floatValue ?? 0) / 100.0
      beautyWarmth = ((settings["warmth"] as? NSNumber)?.floatValue ?? 0) / 50.0
    } else {
      beautyWhitening = 0
      beautySmoothing = 0
      beautyWarmth = 0
    }
    resolve(true)
  }

  @objc
  public func captureZslPhoto(
    _ applyBeauty: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let result = controller.captureStillPhotoData()
    if let photo = result {
      resolve([
        "width": photo.width,
        "height": photo.height,
        "base64Jpeg": photo.jpegData.base64EncodedString(),
      ])
    } else {
      resolve(NSNull())
    }
  }

  @objc
  public func startLocalIsoRecording(
    _ outputFileName: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let path = controller.startLocalRecording(fileName: outputFileName)
    resolve(["filePath": path])
  }

  @objc
  public func stopLocalIsoRecording(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let info = controller.stopLocalRecording()
    resolve([
      "filePath": info.filePath,
      "durationMs": info.durationMs,
    ])
  }

  @objc
  public func getDeviceThermalState(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    switch ProcessInfo.processInfo.thermalState {
    case .nominal: resolve("nominal")
    case .fair: resolve("fair")
    case .serious: resolve("serious")
    case .critical: resolve("critical")
    @unknown default: resolve("nominal")
    }
  }
}
