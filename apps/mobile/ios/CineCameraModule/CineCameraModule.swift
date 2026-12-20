import Foundation
import React
import UIKit

@objc(CineCameraModule)
public final class CineCameraModule: RCTEventEmitter {
  private let controller = CineCameraController.shared
  private var hasListeners = false

  public override init() {
    super.init()
    controller.onQrCodeScanned = { [weak self] value in
      guard let self = self, self.hasListeners else { return }
      self.sendEvent(withName: "CineCameraQrScanned", body: ["value": value])
    }
    controller.onRecordingFinished = { [weak self] info in
      guard let self = self, self.hasListeners else { return }
      self.sendEvent(withName: "CineCameraRecordingFinished", body: info)
    }
    controller.onOrientationChanged = { [weak self] orientation in
      guard let self = self, self.hasListeners else { return }
      self.sendEvent(withName: "CineCameraOrientationChanged", body: ["orientation": orientation])
    }
  }

  @objc
  public override static func requiresMainQueueSetup() -> Bool {
    return true
  }

  public override func supportedEvents() -> [String]! {
    return [
      "CineCameraQrScanned",
      "CineCameraRecordingFinished",
      "CineCameraOrientationChanged",
    ]
  }

  public override func startObserving() {
    hasListeners = true
  }

  public override func stopObserving() {
    hasListeners = false
  }

  @objc
  public func setKeepAwake(
    _ enabled: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = enabled
      resolve(true)
    }
  }

  @objc
  public func requestPermissions(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    controller.requestPermissions { result in
      resolve(result)
    }
  }

  @objc
  public func startSession(
    _ options: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let position = (options["position"] as? String)
      ?? (((options["lens"] as? String) == "front") ? "front" : "back")
    let mode = (options["mode"] as? String) ?? "video"
    let width = (options["width"] as? NSNumber)?.intValue ?? 1920
    let height = (options["height"] as? NSNumber)?.intValue ?? 1080
    let fps = (options["fps"] as? NSNumber)?.intValue ?? 30
    let colorProfile = (options["colorProfile"] as? String) ?? "rec709"

    controller.startSession(
      position: position,
      mode: mode,
      width: width,
      height: height,
      fps: fps,
      colorProfile: colorProfile
    ) { ok, errMsg in
      resolve([
        "ok": ok,
        "error": (errMsg as Any?) ?? NSNull(),
      ])
    }
  }

  @objc
  public func setCaptureMode(
    _ mode: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    controller.setCaptureMode(mode) { ok in
      resolve(ok)
    }
  }

  @objc
  public func pauseSessionForWebRtc(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    controller.pauseSessionForWebRtc {
      resolve(true)
    }
  }

  @objc
  public func resumeSessionAfterWebRtc(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    controller.resumeSessionAfterWebRtc { ok in
      resolve(ok)
    }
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
      "zoomPresets": caps.zoomPresets,
      "hasFrontCamera": caps.hasFrontCamera,
      "isoRange": [caps.minISO, caps.maxISO],
      "shutterRange": [24, 8000],
      "zoomRange": [caps.minDisplayZoom, caps.maxDisplayZoom],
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
    controller.applySettings(settings) { ok, errMsg in
      if ok {
        resolve(true)
      } else {
        reject("CAMERA_SETTINGS_ERR", errMsg ?? "Failed to apply camera settings", nil)
      }
    }
  }

  @objc
  public func focusAtPoint(
    _ x: Double,
    y: Double,
    lock: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    controller.focusAtPoint(x: x, y: y, lock: lock) { ok in
      resolve(ok)
    }
  }

  @objc
  public func setZoom(
    _ factor: Double,
    animated: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    controller.setZoom(factor, animated: animated) { applied in
      resolve(applied)
    }
  }

  @objc
  public func setQrScanning(
    _ enabled: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    controller.setQrScanning(enabled: enabled)
    resolve(true)
  }

  @objc
  public func applyBeauty(
    _ settings: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    controller.applyBeauty(settings)
    resolve(true)
  }

  @objc
  public func captureZslPhoto(
    _ applyBeauty: Bool,
    includeBase64: Bool,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    controller.captureStillPhoto(applyBeauty: applyBeauty, includeBase64: includeBase64) { result in
      resolve(result ?? NSNull())
    }
  }

  @objc
  public func startLocalIsoRecording(
    _ outputFileName: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    controller.startLocalRecording(fileName: outputFileName) { info in
      resolve(info)
    }
  }

  @objc
  public func stopLocalIsoRecording(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    controller.stopLocalRecording { info in
      resolve(info)
    }
  }

  @objc
  public func getLiveTelemetry(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(controller.getLiveTelemetry())
  }

  @objc
  public func getRecordedClips(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(controller.getRecordedClips())
  }

  @objc
  public func getClipThumbnail(
    _ filePath: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.global(qos: .utility).async {
      let uri = self.controller.getClipThumbnail(filePath: filePath)
      DispatchQueue.main.async {
        resolve(uri ?? NSNull())
      }
    }
  }

  @objc
  public func deleteRecordedClip(
    _ filePath: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(controller.deleteRecordedClip(filePath: filePath))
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
