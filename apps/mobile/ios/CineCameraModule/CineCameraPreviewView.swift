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
    if let conn = previewLayer.connection {
      if #available(iOS 17.0, *) {
        if conn.isVideoRotationAngleSupported(90) {
          conn.videoRotationAngle = 90
        }
      } else if conn.isVideoOrientationSupported {
        conn.videoOrientation = .portrait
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
