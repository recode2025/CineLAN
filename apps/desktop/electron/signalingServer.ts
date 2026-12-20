import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import {
  DEFAULT_BEAUTY_SETTINGS,
  DEFAULT_CAMERA_CAPABILITIES,
  DEFAULT_CAMERA_SETTINGS,
  evaluateBeautyTier,
  parseCineMessage,
  serializeCineMessage,
  type CameraDeviceInfo,
  type CineMessage,
  type DeviceRole,
} from '@cinelan/protocol';
import { buildMobileWebCameraHtml } from './cameraWebClient.js';
import { ensureLocalCaAndLanCert, type LocalTlsBundle } from './localTls.js';

export interface SignalingEvents {
  onDevicesChanged: (devices: CameraDeviceInfo[]) => void;
  onSignalForDirector: (message: CineMessage) => void;
  onPhotoReceived: (payload: {
    id: string;
    deviceId: string;
    deviceName: string;
    width: number;
    height: number;
    timestampMs: number;
    filePath: string;
    dataUrl: string;
  }) => void;
  onIsoUploaded: (info: { deviceId: string; filePath: string; bytes: number }) => void;
}

interface ClientSession {
  ws: WebSocket;
  device: CameraDeviceInfo;
}

/**
 * Embedded LAN/Hotspot Signaling & Media Transfer Server running inside Electron Main.
 * Serves both plain WS/HTTP (:9876, including `/ca.crt` Root CA download) and SAN-signed
 * Local CA HTTPS/WSS (:9877, unlocks mobile browser getUserMedia with a single trusted root!).
 */
export class CineLanSignalingServer {
  readonly directorId = `director-${crypto.randomBytes(3).toString('hex')}`;
  readonly token = crypto.randomBytes(4).toString('hex').toUpperCase();
  readonly wsPort: number;
  readonly httpsPort: number;
  httpsEnabled = false;
  private tlsBundle: LocalTlsBundle | null = null;

  private httpServer: http.Server | null = null;
  private httpsServer: https.Server | null = null;
  private wssList: WebSocketServer[] = [];
  private readonly clients = new Map<string, ClientSession>();
  private readonly directorName: string;
  private readonly photoDir: string;
  private readonly isoDir: string;
  private readonly certDir: string;
  private readonly events: SignalingEvents;

  constructor(params: {
    directorName: string;
    wsPort?: number;
    httpsPort?: number;
    photoDir: string;
    isoDir: string;
    certDir: string;
    events: SignalingEvents;
  }) {
    this.directorName = params.directorName;
    this.wsPort = params.wsPort ?? 9876;
    this.httpsPort = params.httpsPort ?? 9877;
    this.photoDir = params.photoDir;
    this.isoDir = params.isoDir;
    this.certDir = params.certDir;
    this.events = params.events;
  }

  async start(): Promise<{ wsPort: number; httpsPort: number | null; token: string }> {
    fs.mkdirSync(this.photoDir, { recursive: true });
    fs.mkdirSync(this.isoDir, { recursive: true });

    const requestHandler = this.createHttpHandler();

    this.httpServer = http.createServer(requestHandler);
    this.attachWebSocket(this.httpServer);
    await new Promise<void>((resolve, reject) => {
      this.httpServer!.once('error', reject);
      this.httpServer!.listen(this.wsPort, '0.0.0.0', () => resolve());
    });

    this.tlsBundle = ensureLocalCaAndLanCert(this.certDir);
    if (this.tlsBundle) {
      this.httpsServer = https.createServer(
        { key: this.tlsBundle.key, cert: this.tlsBundle.cert },
        requestHandler
      );
      this.attachWebSocket(this.httpsServer);
      try {
        await new Promise<void>((resolve, reject) => {
          this.httpsServer!.once('error', reject);
          this.httpsServer!.listen(this.httpsPort, '0.0.0.0', () => resolve());
        });
        this.httpsEnabled = true;
      } catch {
        this.httpsEnabled = false;
      }
    }

    return {
      wsPort: this.wsPort,
      httpsPort: this.httpsEnabled ? this.httpsPort : null,
      token: this.token,
    };
  }

  private createHttpHandler(): http.RequestListener {
    return (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');

      if (url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            directorId: this.directorId,
            directorName: this.directorName,
            connectedDevices: this.clients.size,
            httpsEnabled: this.httpsEnabled,
            caAvailable: Boolean(this.tlsBundle),
            sanIps: this.tlsBundle?.sanIps ?? [],
          })
        );
        return;
      }

      // Downloadable Local Root CA certificate for 1-time trust on iOS / Android
      if (url.pathname === '/ca.crt' || url.pathname === '/cinelan-ca.pem') {
        if (!this.tlsBundle) {
          res.writeHead(404);
          res.end('CA Certificate unavailable');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/x-x509-ca-cert',
          'Content-Disposition': 'attachment; filename="CineLAN-Root-CA.crt"',
          'Cache-Control': 'no-store',
        });
        res.end(this.tlsBundle.caCert);
        return;
      }

      if (url.pathname === '/' || url.pathname === '/cam') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(buildMobileWebCameraHtml({ directorName: this.directorName, token: this.token }));
        return;
      }

      // High-speed LAN ISO upload endpoint for Mode 2 local full-quality camera files
      if (req.method === 'POST' && url.pathname === '/upload/iso') {
        const deviceId = (url.searchParams.get('deviceId') ?? 'cam').replace(/[^a-zA-Z0-9_-]/g, '');
        const take = (url.searchParams.get('take') ?? `ISO_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '');
        const outPath = path.join(this.isoDir, `${take}_${deviceId}.mp4`);
        const writeStream = fs.createWriteStream(outPath);
        let bytes = 0;

        req.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
        });
        req.pipe(writeStream);
        writeStream.on('finish', () => {
          this.events.onIsoUploaded({ deviceId, filePath: outPath, bytes });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, filePath: outPath, bytes }));
        });
        writeStream.on('error', (err) => {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err.message }));
        });
        return;
      }

      res.writeHead(404);
      res.end('Not Found');
    };
  }

  private attachWebSocket(server: http.Server | https.Server): void {
    const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 32 * 1024 * 1024 });
    this.wssList.push(wss);

    wss.on('connection', (ws) => {
      let registeredId: string | null = null;

      ws.on('message', (raw) => {
        const msg = parseCineMessage(raw.toString());
        if (!msg) return;

        if (msg.type === 'clock:ping') {
          const recvMs = Date.now();
          ws.send(
            serializeCineMessage({
              type: 'clock:pong',
              seq: msg.seq,
              clientSendMs: msg.clientSendMs,
              serverRecvMs: recvMs,
              serverSendMs: Date.now(),
            })
          );
          return;
        }

        if (msg.type === 'hello') {
          registeredId = msg.deviceId;
          const tierDecision = evaluateBeautyTier({
            platform: msg.platform,
            cpuCores: msg.platform === 'ios' ? 6 : 8,
            memoryGB: msg.platform === 'ios' ? 6 : 8,
            hasDedicatedNpuOrAppleSilicon: msg.platform === 'ios',
            hasHardwareGpu: true,
            thermalState: 'nominal',
          });

          const device: CameraDeviceInfo = {
            id: msg.deviceId,
            name: msg.name,
            model: msg.model,
            platform: msg.platform,
            role: msg.role,
            sourceKind: msg.sourceKind,
            tally: 'off',
            beautyTier: tierDecision.tier,
            capabilities: { ...DEFAULT_CAMERA_CAPABILITIES, ...msg.capabilities },
            settings: { ...DEFAULT_CAMERA_SETTINGS, ...msg.settings },
            beauty: { ...DEFAULT_BEAUTY_SETTINGS, ...msg.beauty },
            telemetry: {
              batteryLevel: 100,
              isCharging: false,
              thermalState: 'nominal',
              freeStorageMB: 32768,
              rttMs: 0,
              clockOffsetMs: 0,
              fpsActual: 30,
              bitrateKbps: 4500,
              droppedFrames: 0,
              audioLevelDb: -40,
            },
            isLocalRecording: false,
            connectedAt: Date.now(),
          };

          this.clients.set(msg.deviceId, { ws, device });
          ws.send(
            serializeCineMessage({
              type: 'welcome',
              directorId: this.directorId,
              directorName: this.directorName,
              assignedDeviceId: msg.deviceId,
              serverTimeMs: Date.now(),
              iceServers: [], // Pure offline LAN/Hotspot Host-only ICE
            })
          );
          this.broadcastDeviceList();
          return;
        }

        if (msg.type === 'device:telemetry') {
          const session = this.clients.get(msg.deviceId);
          if (session) {
            session.device.telemetry = { ...session.device.telemetry, ...msg.telemetry };
            if (typeof msg.isLocalRecording === 'boolean') {
              session.device.isLocalRecording = msg.isLocalRecording;
            }
            this.events.onDevicesChanged(this.listDevices());
          }
          return;
        }

        if (msg.type === 'camera:photo-result') {
          const session = this.clients.get(msg.deviceId);
          const ext = msg.mimeType === 'image/png' ? 'png' : 'jpg';
          const fileName = `PHOTO_${msg.deviceId}_${msg.timestampMs}.${ext}`;
          const filePath = path.join(this.photoDir, fileName);
          const buf = Buffer.from(msg.base64Data, 'base64');
          fs.writeFileSync(filePath, buf);
          this.events.onPhotoReceived({
            id: msg.requestId,
            deviceId: msg.deviceId,
            deviceName: session?.device.name ?? msg.deviceId,
            width: msg.width,
            height: msg.height,
            timestampMs: msg.timestampMs,
            filePath,
            dataUrl: `data:${msg.mimeType};base64,${msg.base64Data}`,
          });
          return;
        }

        // Director-role remote control messages: forward hub commands / monitor requests to renderer,
        // and relay per-camera commands directly to the target camera socket.
        const senderSession = registeredId ? this.clients.get(registeredId) : undefined;
        if (senderSession?.device.role === 'director') {
          if (msg.type === 'director:command' || msg.type === 'monitor:request') {
            this.events.onSignalForDirector(msg);
            return;
          }
          if (
            msg.type === 'camera:set-settings' ||
            msg.type === 'camera:set-beauty' ||
            msg.type === 'camera:capture-photo'
          ) {
            this.sendToDevice(msg.deviceId, msg);
            return;
          }
        }

        // Forward WebRTC signaling and record ACKs to desktop renderer
        if (
          msg.type === 'webrtc:offer' ||
          msg.type === 'webrtc:answer' ||
          msg.type === 'webrtc:ice' ||
          msg.type === 'record:ack'
        ) {
          this.events.onSignalForDirector(msg);
        }
      });

      ws.on('close', () => {
        if (registeredId && this.clients.has(registeredId)) {
          this.clients.delete(registeredId);
          this.broadcastDeviceList();
        }
      });
    });
  }

  listDevices(): CameraDeviceInfo[] {
    return Array.from(this.clients.values()).map((s) => s.device);
  }

  sendToDevice(deviceId: string, msg: CineMessage): boolean {
    const session = this.clients.get(deviceId);
    if (!session || session.ws.readyState !== WebSocket.OPEN) return false;

    if (msg.type === 'director:tally') {
      session.device.tally = msg.tally;
    } else if (msg.type === 'camera:set-settings') {
      session.device.settings = { ...session.device.settings, ...msg.patch };
    } else if (msg.type === 'camera:set-beauty') {
      session.device.beauty = { ...session.device.beauty, ...msg.patch };
    }

    session.ws.send(serializeCineMessage(msg));
    if (msg.type !== 'webrtc:ice' && msg.type !== 'webrtc:answer' && msg.type !== 'webrtc:offer') {
      this.events.onDevicesChanged(this.listDevices());
    }
    return true;
  }

  broadcast(msg: CineMessage): void {
    const encoded = serializeCineMessage(msg);
    for (const session of this.clients.values()) {
      if (session.ws.readyState === WebSocket.OPEN) {
        session.ws.send(encoded);
      }
    }
  }

  broadcastToRole(role: DeviceRole, msg: CineMessage): void {
    const encoded = serializeCineMessage(msg);
    for (const session of this.clients.values()) {
      if (session.device.role === role && session.ws.readyState === WebSocket.OPEN) {
        session.ws.send(encoded);
      }
    }
  }

  private broadcastDeviceList(): void {
    const devices = this.listDevices();
    this.events.onDevicesChanged(devices);
    this.broadcast({ type: 'device:list', devices });
  }

  stop(): void {
    for (const wss of this.wssList) {
      try {
        wss.close();
      } catch {
        // ignore
      }
    }
    this.wssList = [];
    this.httpServer?.close();
    this.httpsServer?.close();
    this.clients.clear();
  }
}
