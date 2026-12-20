import AVFoundation
import Foundation
import React
import UIKit

/// Native UIView backed directly by AVCaptureVideoPreviewLayer.
/// UI chrome stays locked to portrait; preview stays upright at portrait 90 deg while
/// icons/badges and capture metadata follow CoreMotion gravity even with Portrait Lock ON.
@objc(CineCameraPreviewView)
public final class CineCameraPreviewView: UIView {
  public override class var layerClass: AnyClass {
    return AVCaptureVideoPreviewLayer.self
  }

  private var previewLayer: AVCaptureVideoPreviewLayer {
    return layer as! AVCaptureVideoPreviewLayer
  }

  @objc public var resizeMode: NSString = "cover" {
    didSet {
      updateGravity()
    }
  }

  public override init(frame: CGRect) {
    super.init(frame: frame)
    commonInit()
  }

  required init?(coder: NSCoder) {
    super.init(coder: coder)
    commonInit()
  }

  private func commonInit() {
    backgroundColor = .black
    clipsToBounds = true
    previewLayer.session = CineCameraController.shared.session
    CineCameraController.shared.attachPreviewLayer(previewLayer)
    updateGravity()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    previewLayer.frame = bounds
    CineCameraController.shared.attachPreviewLayer(previewLayer)
    updatePreviewRotation()
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    updatePreviewRotation()
  }

  private func updatePreviewRotation() {
    guard let conn = previewLayer.connection else { return }

    // iPhone stays portrait-locked (UI rotates via CoreMotion icons/bars without window flicker).
    // iPad allows all 4 native window orientations, so preview tracks the interface orientation.
    if UIDevice.current.userInterfaceIdiom != .pad {
      if #available(iOS 17.0, *) {
        if conn.isVideoRotationAngleSupported(90) {
          conn.videoRotationAngle = 90
        }
      } else if conn.isVideoOrientationSupported {
        conn.videoOrientation = .portrait
      }
      return
    }

    if #available(iOS 17.0, *),
       let videoInput = CineCameraController.shared.session.inputs.compactMap({ $0 as? AVCaptureDeviceInput }).first(where: { $0.device.hasMediaType(.video) }) {
      let coord = AVCaptureDevice.RotationCoordinator(device: videoInput.device, previewLayer: previewLayer)
      let angle = coord.videoRotationAngleForHorizonLevelPreview
      if angle.isFinite && conn.isVideoRotationAngleSupported(angle) {
        conn.videoRotationAngle = angle
        return
      }
    }

    let iface = window?.windowScene?.interfaceOrientation ?? .portrait
    if #available(iOS 17.0, *) {
      let angle: CGFloat
      switch iface {
      case .landscapeRight: angle = 0
      case .landscapeLeft: angle = 180
      case .portraitUpsideDown: angle = 270
      default: angle = 90
      }
      if conn.isVideoRotationAngleSupported(angle) {
        conn.videoRotationAngle = angle
      }
    } else if conn.isVideoOrientationSupported {
      switch iface {
      case .landscapeRight: conn.videoOrientation = .landscapeRight
      case .landscapeLeft: conn.videoOrientation = .landscapeLeft
      case .portraitUpsideDown: conn.videoOrientation = .portraitUpsideDown
      default: conn.videoOrientation = .portrait
      }
    }
  }

  private func updateGravity() {
    previewLayer.videoGravity = (resizeMode as String) == "contain" ? .resizeAspect : .resizeAspectFill
  }
}

@objc(CineCameraPreviewManager)
public final class CineCameraPreviewManager: RCTViewManager {
  public override static func requiresMainQueueSetup() -> Bool {
    return true
  }

  public override func view() -> UIView! {
    return CineCameraPreviewView()
  }
}
