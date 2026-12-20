import Foundation
import React

@objc(CineLanServerModule)
final class CineLanServerModule: RCTEventEmitter {
  private var hasListeners = false

  override init() {
    super.init()
    let srv = CineLanWebSocketServer.shared
    srv.onClientConnected = { [weak self] clientId, remote in
      guard let self = self, self.hasListeners else { return }
      self.sendEvent(withName: "CineLanServerClientConnected", body: [
        "clientId": clientId,
        "remoteAddress": remote,
      ])
    }
    srv.onClientDisconnected = { [weak self] clientId in
      guard let self = self, self.hasListeners else { return }
      self.sendEvent(withName: "CineLanServerClientDisconnected", body: [
        "clientId": clientId,
      ])
    }
    srv.onMessage = { [weak self] clientId, text in
      guard let self = self, self.hasListeners else { return }
      self.sendEvent(withName: "CineLanServerMessage", body: [
        "clientId": clientId,
        "text": text,
      ])
    }
    srv.onStateChanged = { [weak self] running, port, primaryIp, ips, error in
      guard let self = self, self.hasListeners else { return }
      self.sendEvent(withName: "CineLanServerStateChanged", body: [
        "running": running,
        "port": port,
        "primaryIp": primaryIp,
        "ips": ips,
        "error": (error as Any?) ?? NSNull(),
      ])
    }
  }

  override static func requiresMainQueueSetup() -> Bool {
    return false
  }

  override func supportedEvents() -> [String]! {
    return [
      "CineLanServerClientConnected",
      "CineLanServerClientDisconnected",
      "CineLanServerMessage",
      "CineLanServerStateChanged",
    ]
  }

  override func startObserving() {
    hasListeners = true
  }

  override func stopObserving() {
    hasListeners = false
  }

  @objc func getLocalIps(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(CineLanWebSocketServer.listLocalIPv4Addresses())
  }

  @objc func startServer(
    _ options: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let port = (options["port"] as? NSNumber)?.intValue ?? 9876
    let serviceName = (options["serviceName"] as? String) ?? "CineLAN-Host"
    CineLanWebSocketServer.shared.start(preferredPort: port, serviceName: serviceName) { result in
      resolve(result)
    }
  }

  @objc func stopServer(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    CineLanWebSocketServer.shared.stop()
    resolve(true)
  }

  @objc func sendToClient(
    _ clientId: String,
    text: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(CineLanWebSocketServer.shared.sendToClient(clientId: clientId, text: text))
  }

  @objc func broadcast(
    _ text: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(CineLanWebSocketServer.shared.broadcast(text: text))
  }

  @objc func disconnectClient(
    _ clientId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(CineLanWebSocketServer.shared.disconnectClient(clientId: clientId))
  }

  @objc func saveTextFile(
    _ fileName: String,
    content: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(CineLanWebSocketServer.shared.saveTextFile(fileName: fileName, content: content))
  }

  @objc func savePhotoBase64(
    _ base64Data: String,
    fileName: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    CineLanWebSocketServer.shared.savePhotoBase64(base64Data: base64Data, fileName: fileName) { result in
      resolve(result)
    }
  }
}
