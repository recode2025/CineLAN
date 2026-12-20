import Foundation
import Network
import Darwin
import Photos

/// Pure-LAN embedded WebSocket signaling server powered by Apple Network.framework (`NWListener` + `NWProtocolWebSocket`).
/// Zero external dependencies; advertises `_cinelan._tcp` via Bonjour and works over both Wi-Fi (`en0`) and Personal Hotspot (`bridge100`).
public final class CineLanWebSocketServer {
  public static let shared = CineLanWebSocketServer()

  public var onClientConnected: ((String, String) -> Void)?
  public var onClientDisconnected: ((String) -> Void)?
  public var onMessage: ((String, String) -> Void)?
  public var onStateChanged: ((Bool, Int, String, [String], String?) -> Void)?

  private let queue = DispatchQueue(label: "com.cinelan.ws.server", qos: .userInitiated)
  private var listener: NWListener?
  private var connections: [String: NWConnection] = [:]
  private var currentPort: Int = 9876
  private var isRunning: Bool = false

  private init() {}

  // MARK: - Local LAN / Hotspot IPv4 Discovery

  public static func listLocalIPv4Addresses() -> [String] {
    var ifaddr: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return [] }
    defer { freeifaddrs(ifaddr) }

    var preferred: [String] = []
    var fallback: [String] = []

    var ptr: UnsafeMutablePointer<ifaddrs>? = first
    while let current = ptr {
      let flags = Int32(current.pointee.ifa_flags)
      let up = (flags & IFF_UP) != 0
      let loopback = (flags & IFF_LOOPBACK) != 0
      if up && !loopback,
         let addr = current.pointee.ifa_addr,
         addr.pointee.sa_family == UInt8(AF_INET) {
        let name = String(cString: current.pointee.ifa_name)
        var hostname = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        let res = getnameinfo(
          addr,
          socklen_t(addr.pointee.sa_len),
          &hostname,
          socklen_t(hostname.count),
          nil,
          0,
          NI_NUMERICHOST
        )
        if res == 0 {
          let ip = String(cString: hostname)
          if !ip.hasPrefix("169.254.") && !ip.hasPrefix("127.") {
            // Skip cellular interfaces (cannot be reached by LAN cameras)
            if name.hasPrefix("pdp_ip") || name.hasPrefix("utun") {
              // ignore VPN/cellular tunnels
            } else if name == "en0" || name == "bridge100" || name == "ap1" || name == "en1" {
              if !preferred.contains(ip) { preferred.append(ip) }
            } else if !fallback.contains(ip) && !preferred.contains(ip) {
              fallback.append(ip)
            }
          }
        }
      }
      ptr = current.pointee.ifa_next
    }

    // Order Personal Hotspot (172.20.10.1 / bridge100) and Wi-Fi (en0) first
    return preferred + fallback
  }

  // MARK: - Server Lifecycle

  public func start(
    preferredPort: Int = 9876,
    serviceName: String = "CineLAN-Host",
    completion: @escaping ([String: Any]) -> Void
  ) {
    queue.async { [weak self] in
      guard let self = self else { return }
      self.stopLocked()
      self.tryBindPort(
        candidates: Array(preferredPort...(preferredPort + 6)),
        serviceName: serviceName,
        completion: completion
      )
    }
  }

  private func tryBindPort(
    candidates: [Int],
    serviceName: String,
    completion: @escaping ([String: Any]) -> Void
  ) {
    guard let portInt = candidates.first,
          let nwPort = NWEndpoint.Port(rawValue: UInt16(clamping: portInt)) else {
      let msg = "无法绑定本地 WebSocket 端口（9876-9882 均被占用）"
      DispatchQueue.main.async {
        self.onStateChanged?(false, 0, "", [], msg)
        completion(["ok": false, "port": 0, "primaryIp": "", "ips": [], "wsUrl": "", "error": msg])
      }
      return
    }

    let wsOptions = NWProtocolWebSocket.Options()
    wsOptions.autoReplyPing = true
    wsOptions.maximumMessageSize = 16 * 1024 * 1024

    let params = NWParameters.tcp
    params.allowLocalEndpointReuse = true
    params.defaultProtocolStack.applicationProtocols.insert(wsOptions, at: 0)

    let newListener: NWListener
    do {
      newListener = try NWListener(using: params, on: nwPort)
    } catch {
      self.tryBindPort(candidates: Array(candidates.dropFirst()), serviceName: serviceName, completion: completion)
      return
    }

    newListener.service = NWListener.Service(name: serviceName, type: "_cinelan._tcp")
    var settled = false

    newListener.stateUpdateHandler = { [weak self] state in
      guard let self = self else { return }
      switch state {
      case .ready:
        guard !settled else { return }
        settled = true
        self.currentPort = portInt
        self.isRunning = true
        let ips = Self.listLocalIPv4Addresses()
        let primaryIp = ips.first ?? "127.0.0.1"
        let wsUrl = "ws://\(primaryIp):\(portInt)/ws"
        DispatchQueue.main.async {
          self.onStateChanged?(true, portInt, primaryIp, ips, nil)
          completion([
            "ok": true,
            "port": portInt,
            "primaryIp": primaryIp,
            "ips": ips,
            "wsUrl": wsUrl,
          ])
        }
      case .failed(let err):
        newListener.cancel()
        if !settled {
          settled = true
          if candidates.count > 1 {
            self.tryBindPort(candidates: Array(candidates.dropFirst()), serviceName: serviceName, completion: completion)
          } else {
            let msg = err.localizedDescription
            self.isRunning = false
            DispatchQueue.main.async {
              self.onStateChanged?(false, 0, "", [], msg)
              completion(["ok": false, "port": 0, "primaryIp": "", "ips": [], "wsUrl": "", "error": msg])
            }
          }
        } else {
          self.isRunning = false
          DispatchQueue.main.async {
            self.onStateChanged?(false, 0, "", [], err.localizedDescription)
          }
        }
      case .cancelled:
        if self.listener === newListener {
          self.isRunning = false
        }
      default:
        break
      }
    }

    newListener.newConnectionHandler = { [weak self] conn in
      self?.acceptConnection(conn)
    }

    self.listener = newListener
    newListener.start(queue: queue)
  }

  public func stop() {
    queue.async { [weak self] in
      guard let self = self else { return }
      self.stopLocked()
      DispatchQueue.main.async {
        self.onStateChanged?(false, 0, "", [], nil)
      }
    }
  }

  private func stopLocked() {
    listener?.cancel()
    listener = nil
    isRunning = false
    let allIds = Array(connections.keys)
    for (_, conn) in connections {
      conn.cancel()
    }
    connections.removeAll()
    for cid in allIds {
      DispatchQueue.main.async { [weak self] in
        self?.onClientDisconnected?(cid)
      }
    }
  }

  // MARK: - Client Connection Handling

  private func acceptConnection(_ conn: NWConnection) {
    let clientId = "c-\(UUID().uuidString.prefix(8).lowercased())"
    connections[clientId] = conn
    let remote = String(describing: conn.endpoint)

    conn.stateUpdateHandler = { [weak self] state in
      guard let self = self else { return }
      switch state {
      case .ready:
        DispatchQueue.main.async {
          self.onClientConnected?(clientId, remote)
        }
        self.receiveNext(clientId: clientId, conn: conn)
      case .failed, .cancelled:
        self.removeConnection(clientId: clientId)
      default:
        break
      }
    }
    conn.start(queue: queue)
  }

  private func receiveNext(clientId: String, conn: NWConnection) {
    conn.receiveMessage { [weak self] data, context, _, error in
      guard let self = self else { return }
      if error != nil {
        self.removeConnection(clientId: clientId)
        return
      }

      if let meta = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata {
        switch meta.opcode {
        case .close:
          self.removeConnection(clientId: clientId)
          return
        case .text, .binary:
          if let data = data, let text = String(data: data, encoding: .utf8), !text.isEmpty {
            DispatchQueue.main.async {
              self.onMessage?(clientId, text)
            }
          }
        default:
          break
        }
      } else if let data = data, let text = String(data: data, encoding: .utf8), !text.isEmpty {
        DispatchQueue.main.async {
          self.onMessage?(clientId, text)
        }
      }

      if self.connections[clientId] === conn {
        self.receiveNext(clientId: clientId, conn: conn)
      }
    }
  }

  private func removeConnection(clientId: String) {
    guard let existing = connections.removeValue(forKey: clientId) else { return }
    existing.cancel()
    DispatchQueue.main.async { [weak self] in
      self?.onClientDisconnected?(clientId)
    }
  }

  public func sendToClient(clientId: String, text: String) -> Bool {
    guard let data = text.data(using: .utf8) else { return false }
    var found = false
    queue.sync {
      guard let conn = connections[clientId] else { return }
      found = true
      let meta = NWProtocolWebSocket.Metadata(opcode: .text)
      let ctx = NWConnection.ContentContext(identifier: "wsText", metadata: [meta])
      conn.send(content: data, contentContext: ctx, isComplete: true, completion: .contentProcessed { _ in })
    }
    return found
  }

  public func broadcast(text: String) -> Int {
    guard let data = text.data(using: .utf8) else { return 0 }
    var count = 0
    queue.sync {
      let meta = NWProtocolWebSocket.Metadata(opcode: .text)
      let ctx = NWConnection.ContentContext(identifier: "wsText", metadata: [meta])
      for (_, conn) in connections {
        conn.send(content: data, contentContext: ctx, isComplete: true, completion: .contentProcessed { _ in })
        count += 1
      }
    }
    return count
  }

  public func disconnectClient(clientId: String) -> Bool {
    var removed = false
    queue.sync {
      if let conn = connections.removeValue(forKey: clientId) {
        conn.cancel()
        removed = true
      }
    }
    if removed {
      DispatchQueue.main.async { [weak self] in
        self?.onClientDisconnected?(clientId)
      }
    }
    return removed
  }

  // MARK: - EDL / Photo Persistence Helpers

  public func saveTextFile(fileName: String, content: String) -> [String: Any] {
    let safeName = fileName.replacingOccurrences(of: "/", with: "_")
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
    let dir = docs.appendingPathComponent("CineLAN_EDL", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
      let url = dir.appendingPathComponent(safeName)
      try content.write(to: url, atomically: true, encoding: .utf8)
      return [
        "ok": true,
        "filePath": url.path,
        "fileUri": url.absoluteString,
      ]
    } catch {
      return ["ok": false, "error": error.localizedDescription]
    }
  }

  public func savePhotoBase64(base64Data: String, fileName: String, completion: @escaping ([String: Any]) -> Void) {
    let cleaned = base64Data.replacingOccurrences(of: #"^data:image/\w+;base64,"#, with: "", options: .regularExpression)
    guard let data = Data(base64Encoded: cleaned) else {
      completion(["ok": false, "error": "无效的图片 Base64 数据"])
      return
    }
    PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
      guard status == .authorized || status == .limited else {
        completion(["ok": false, "savedToPhotos": false, "error": "未授予相册写入权限"])
        return
      }
      PHPhotoLibrary.shared().performChanges({
        let req = PHAssetCreationRequest.forAsset()
        let opts = PHAssetResourceCreationOptions()
        opts.originalFilename = fileName
        req.addResource(with: .photo, data: data, options: opts)
      }) { ok, err in
        DispatchQueue.main.async {
          if ok {
            completion(["ok": true, "savedToPhotos": true])
          } else {
            completion(["ok": false, "savedToPhotos": false, "error": err?.localizedDescription ?? "保存失败"])
          }
        }
      }
    }
  }
}
