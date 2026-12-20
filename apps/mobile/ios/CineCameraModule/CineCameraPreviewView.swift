import AVFoundation
import Foundation
import React
import UIKit

/// Native UIView backed directly by AVCaptureVideoPreviewLayer for zero-latency
/// 60fps cinema camera viewfinder rendering inside React Native Fabric / Paper interop.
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
    updateGravity()

    NotificationCenter.default.addObserver(
      self,
      selector: #selector(handleOrientationChange),
      name: UIDevice.orientationDidChangeNotification,
      object: nil
    )
  }

  deinit {
    NotificationCenter.default.removeObserver(self)
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    previewLayer.frame = bounds
    updateVideoOrientation()
  }

  private func updateGravity() {
    previewLayer.videoGravity = (resizeMode as String) == "contain" ? .resizeAspect : .resizeAspectFill
  }

  @objc private func handleOrientationChange() {
    updateVideoOrientation()
  }

  private func updateVideoOrientation() {
    guard let conn = previewLayer.connection else { return }
    let interfaceOrientation = window?.windowScene?.interfaceOrientation ?? .portrait
    if #available(iOS 17.0, *) {
      let angle: CGFloat
      switch interfaceOrientation {
      case .landscapeLeft: angle = 180
      case .landscapeRight: angle = 0
      case .portraitUpsideDown: angle = 270
      default: angle = 90
      }
      if conn.isVideoRotationAngleSupported(angle) {
        conn.videoRotationAngle = angle
      }
    } else if conn.isVideoOrientationSupported {
      switch interfaceOrientation {
      case .landscapeLeft: conn.videoOrientation = .landscapeLeft
      case .landscapeRight: conn.videoOrientation = .landscapeRight
      case .portraitUpsideDown: conn.videoOrientation = .portraitUpsideDown
      default: conn.videoOrientation = .portrait
      }
    }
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
