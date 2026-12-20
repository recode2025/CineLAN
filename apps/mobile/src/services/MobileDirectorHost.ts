import {
  DEFAULT_BEAUTY_SETTINGS,
  DEFAULT_CAMERA_CAPABILITIES,
  DEFAULT_CAMERA_SETTINGS,
  exportCmx3600Edl,
  parseCineMessage,
  serializeCineMessage,
  SwitchTimelineRecorder,
  type BeautySettings,
  type CameraDeviceInfo,
  type CameraSettings,
  type CineMessage,
  type TallyState,
} from '@cinelan/protocol';
import {
  RTCIceCandidate,
  RTCPeerConnection,
  RTCSessionDescription,
  type MediaStream,
} from 'react-native-webrtc';
import { CineLanServerBridge } from '../native/CineLanServerBridge';

export interface HostCameraNode {
  clientId: string;
  deviceId: string;
  info: CameraDeviceInfo;
  streamUrl: string | null;
  tally: TallyState;
  ackStatus: 'idle' | 'rec-ok' | 'rec-fail' | 'stopped';
  lastAckMs: number;
}

export interface HostSnapshot {
  running: boolean;
  port: number;
  primaryIp: string;
  ips: string[];
  wsUrl: string;
  token: string;
  programId: string;
  previewId: string;
  isRecording: boolean;
  recordingStartedAtMs: number;
  takeName: string;
  cutCount: number;
  cameras: HostCameraNode[];
  lastEdlFileName: string | null;
  lastEdlPath: string | null;
  lastEdlUri: string | null;
  lastEdlText: string | null;
  statusNote: string;
}

const HOST_DIRECTOR_ID = 'director-mobile-host';

function makeToken(): string {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

/**
 * Pure-LAN Serverless Phone-as-Host Director Engine.
 * Runs an embedded native WebSocket signaling server (`NWListener` on iOS / `ServerSocket` on Android)
 * so 2–3 camera phones connect directly via P2P WebRTC (`iceServers: []`) with zero PC required!
 *
 * - Direct live video monitoring (PGM + 2-up/3-up Multiview)
 * - Instant Tally (`director:tally` -> red PGM / green PVW)
 * - Remote camera control (ISO / WB / AE / Torch / Beauty / Still Capture saved to Photos)
 * - NTP-synced Multi-ISO recording (`record:command` with future `syncStartTimestampMs`)
 * - Real-time cut logging & DaVinci/Premiere compatible CMX 3600 EDL export
 */
export class MobileDirectorHost {
  private readonly hostName: string;
  private readonly onSnapshot: (snap: HostSnapshot) => void;
  private unsubs: Array<() => void> = [];
  private nodesByClient = new Map<string, HostCameraNode>();
  private clientByDeviceId = new Map<string, string>();
  private peersByDeviceId = new Map<string, RTCPeerConnection>();
  private streamsByDeviceId = new Map<string, MediaStream>();
  private recorder: SwitchTimelineRecorder | null = null;

  private running = false;
  private port = 9876;
  private primaryIp = '';
  private ips: string[] = [];
  private wsUrl = '';
  private token = makeToken();
  private programId = '';
  private previewId = '';
  private isRecording = false;
  private recordingStartedAtMs = 0;
  private takeName = '';
  private cutCount = 0;
  private lastEdlFileName: string | null = null;
  private lastEdlPath: string | null = null;
  private lastEdlUri: string | null = null;
  private lastEdlText: string | null = null;
  private statusNote = '待启动';

  constructor(hostName: string, onSnapshot: (snap: HostSnapshot) => void) {
    this.hostName = hostName;
    this.onSnapshot = onSnapshot;
  }

  private emit(): void {
    this.onSnapshot({
      running: this.running,
      port: this.port,
      primaryIp: this.primaryIp,
      ips: [...this.ips],
      wsUrl: this.wsUrl,
      token: this.token,
      programId: this.programId,
      previewId: this.previewId,
      isRecording: this.isRecording,
      recordingStartedAtMs: this.recordingStartedAtMs,
      takeName: this.takeName,
      cutCount: this.cutCount,
      cameras: Array.from(this.nodesByClient.values()).map((n) => ({ ...n })),
      lastEdlFileName: this.lastEdlFileName,
      lastEdlPath: this.lastEdlPath,
      lastEdlUri: this.lastEdlUri,
      lastEdlText: this.lastEdlText,
      statusNote: this.statusNote,
    });
  }

  private sendTo(clientId: string, msg: CineMessage): void {
    void CineLanServerBridge.sendToClient(clientId, serializeCineMessage(msg));
  }

  private broadcastMessage(msg: CineMessage): void {
    void CineLanServerBridge.broadcast(serializeCineMessage(msg));
  }

  private broadcastDeviceList(): void {
    const devices = Array.from(this.nodesByClient.values()).map((n) => n.info);
    this.broadcastMessage({ type: 'device:list', devices });
  }

  private syncTallies(): void {
    for (const node of this.nodesByClient.values()) {
      const next: TallyState =
        node.deviceId === this.programId
          ? 'program'
          : node.deviceId === this.previewId
            ? 'preview'
            : 'off';
      if (node.tally !== next) {
        node.tally = next;
        node.info = { ...node.info, tally: next };
        this.sendTo(node.clientId, {
          type: 'director:tally',
          deviceId: node.deviceId,
          tally: next,
        });
      }
    }
  }

  async start(preferredPort = 9876): Promise<void> {
    if (this.running) return;
    this.attachListeners();
    this.statusNote = '正在启动本地信令服务…';
    this.emit();

    const res = await CineLanServerBridge.startServer({
      port: preferredPort,
      serviceName: 'CineLAN-Host',
    });

    if (!res.ok) {
      this.statusNote = res.error || '启动失败';
      this.detachListeners();
      this.emit();
      return;
    }

    this.running = true;
    this.port = res.port;
    this.primaryIp = res.primaryIp;
    this.ips = res.ips;
    this.wsUrl = res.wsUrl;
    this.statusNote = `监听中 · ${this.wsUrl}`;
    this.emit();
  }

  async stop(): Promise<void> {
    if (this.isRecording) {
      await this.stopRecording();
    }
    for (const pc of this.peersByDeviceId.values()) {
      try {
        pc.close();
      } catch {
        // ignore
      }
    }
    this.peersByDeviceId.clear();
    this.streamsByDeviceId.clear();
    this.nodesByClient.clear();
    this.clientByDeviceId.clear();
    this.detachListeners();
    await CineLanServerBridge.stopServer();
    this.running = false;
    this.programId = '';
    this.previewId = '';
    this.statusNote = '已停止';
    this.emit();
  }

  regenerateToken(): void {
    this.token = makeToken();
    this.statusNote = '已刷新配对口令';
    this.emit();
  }

  getQrPayload(): string {
    if (!this.wsUrl) return '';
    return JSON.stringify({ wsUrl: this.wsUrl, token: this.token });
  }

  setPreview(deviceId: string): void {
    if (!this.clientByDeviceId.has(deviceId)) return;
    this.previewId = deviceId;
    this.syncTallies();
    this.emit();
  }

  cut(): void {
    const target = this.previewId || this.programId;
    if (!target) return;
    const prevPgm = this.programId;
    this.programId = target;
    if (prevPgm && prevPgm !== target) {
      this.previewId = prevPgm;
    }
    this.logCutIfRecording(target, 'cut');
    this.syncTallies();
    this.emit();
  }

  autoDissolve(): void {
    const target = this.previewId || this.programId;
    if (!target) return;
    const prevPgm = this.programId;
    this.programId = target;
    if (prevPgm && prevPgm !== target) {
      this.previewId = prevPgm;
    }
    this.logCutIfRecording(target, 'dissolve');
    this.syncTallies();
    this.emit();
  }

  cutTo(deviceId: string): void {
    if (!this.clientByDeviceId.has(deviceId)) return;
    if (this.programId && this.programId !== deviceId) {
      this.previewId = this.programId;
    }
    this.programId = deviceId;
    this.logCutIfRecording(deviceId, 'cut');
    this.syncTallies();
    this.emit();
  }

  private logCutIfRecording(deviceId: string, transition: 'cut' | 'dissolve'): void {
    if (!this.isRecording || !this.recorder) return;
    const clientId = this.clientByDeviceId.get(deviceId);
    const node = clientId ? this.nodesByClient.get(clientId) : undefined;
    this.recorder.recordSwitch({
      deviceId,
      deviceName: node?.info.name || deviceId,
      transition,
      transitionFrames: transition === 'dissolve' ? 12 : 0,
    });
    this.cutCount += 1;
  }

  startRecording(fps = 30): void {
    if (this.isRecording) return;
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    const sessionId = `mob-${stamp}`;
    const takeName = `TAKE_${stamp.slice(8)}`;
    const syncStartTimestampMs = Date.now() + 800;

    this.takeName = takeName;
    this.cutCount = 0;
    this.isRecording = true;
    this.recordingStartedAtMs = syncStartTimestampMs;
    this.recorder = new SwitchTimelineRecorder({
      sessionId,
      title: takeName,
      fps,
      startedAtMs: syncStartTimestampMs,
    });

    for (const node of this.nodesByClient.values()) {
      node.ackStatus = 'idle';
    }

    if (this.programId) {
      this.logCutIfRecording(this.programId, 'cut');
    }

    this.broadcastMessage({
      type: 'record:command',
      action: 'start',
      sessionId,
      mode: 'multi-iso',
      takeName,
      syncStartTimestampMs,
    });
    this.statusNote = `同期开录中 · ${takeName}`;
    this.emit();
  }

  async stopRecording(): Promise<{ filePath?: string; fileUri?: string; edlText: string } | null> {
    if (!this.isRecording || !this.recorder) return null;
    const session = this.recorder.stop(Date.now());
    const edlText = exportCmx3600Edl(session);
    const fileName = `${session.title}.edl`;

    this.broadcastMessage({
      type: 'record:command',
      action: 'stop',
      sessionId: session.sessionId,
      mode: 'multi-iso',
      takeName: session.title,
    });

    this.isRecording = false;
    this.recorder = null;
    this.recordingStartedAtMs = 0;
    this.lastEdlFileName = fileName;
    this.lastEdlText = edlText;

    const saved = await CineLanServerBridge.saveTextFile(fileName, edlText);
    this.lastEdlPath = saved.ok ? (saved.filePath ?? null) : null;
    this.lastEdlUri = saved.ok ? (saved.fileUri ?? null) : null;
    this.statusNote = saved.ok
      ? `已生成 EDL：${fileName}（${session.events.length} 个切点）`
      : `EDL 已生成（本地写入提示：${saved.error ?? '未写入'}）`;
    this.emit();

    return {
      filePath: this.lastEdlPath ?? undefined,
      fileUri: this.lastEdlUri ?? undefined,
      edlText,
    };
  }

  sendCameraSettings(deviceId: string, patch: Partial<CameraSettings>): void {
    const clientId = this.clientByDeviceId.get(deviceId);
    if (!clientId) return;
    const node = this.nodesByClient.get(clientId);
    if (node) {
      node.info = {
        ...node.info,
        settings: { ...node.info.settings, ...patch },
      };
    }
    this.sendTo(clientId, {
      type: 'camera:set-settings',
      deviceId,
      patch,
    });
    this.emit();
  }

  sendCameraBeauty(deviceId: string, patch: Partial<BeautySettings>): void {
    const clientId = this.clientByDeviceId.get(deviceId);
    if (!clientId) return;
    const node = this.nodesByClient.get(clientId);
    if (node) {
      node.info = {
        ...node.info,
        beauty: { ...node.info.beauty, ...patch },
      };
    }
    this.sendTo(clientId, {
      type: 'camera:set-beauty',
      deviceId,
      patch,
    });
    this.emit();
  }

  triggerCapturePhoto(deviceId: string, applyBeauty = false): void {
    const clientId = this.clientByDeviceId.get(deviceId);
    if (!clientId) return;
    const requestId = `photo-${Date.now()}`;
    this.sendTo(clientId, {
      type: 'camera:capture-photo',
      requestId,
      deviceId,
      applyBeauty,
    });
    this.statusNote = '已向机位发送远程抓拍指令';
    this.emit();
  }

  private attachListeners(): void {
    this.detachListeners();
    this.unsubs.push(
      CineLanServerBridge.subscribeClientDisconnected(({ clientId }) => {
        this.handleDisconnect(clientId);
      }),
      CineLanServerBridge.subscribeMessage(({ clientId, text }) => {
        this.handleMessage(clientId, text);
      }),
      CineLanServerBridge.subscribeStateChanged((ev) => {
        this.running = ev.running;
        if (ev.running) {
          this.port = ev.port;
          this.primaryIp = ev.primaryIp;
          this.ips = ev.ips;
          this.wsUrl = `ws://${ev.primaryIp}:${ev.port}/ws`;
        } else if (ev.error) {
          this.statusNote = ev.error;
        }
        this.emit();
      })
    );
  }

  private detachListeners(): void {
    for (const u of this.unsubs) u();
    this.unsubs = [];
  }

  private handleDisconnect(clientId: string): void {
    const node = this.nodesByClient.get(clientId);
    if (!node) return;
    this.nodesByClient.delete(clientId);
    this.clientByDeviceId.delete(node.deviceId);

    const pc = this.peersByDeviceId.get(node.deviceId);
    if (pc) {
      try {
        pc.close();
      } catch {
        // ignore
      }
      this.peersByDeviceId.delete(node.deviceId);
    }
    this.streamsByDeviceId.delete(node.deviceId);

    const remaining = Array.from(this.nodesByClient.values());
    if (this.programId === node.deviceId) {
      this.programId = remaining[0]?.deviceId ?? '';
    }
    if (this.previewId === node.deviceId) {
      this.previewId = remaining.find((n) => n.deviceId !== this.programId)?.deviceId ?? '';
    }
    this.statusNote = `${node.info.name} 已离线`;
    this.syncTallies();
    this.broadcastDeviceList();
    this.emit();
  }

  private handleMessage(clientId: string, raw: string): void {
    const msg = parseCineMessage(raw);
    if (!msg) return;

    switch (msg.type) {
      case 'hello': {
        if (this.token && (msg.token ?? '').trim().toUpperCase() !== this.token.toUpperCase()) {
          this.statusNote = `已拒绝未授权连接（口令不匹配）`;
          void CineLanServerBridge.disconnectClient(clientId);
          this.emit();
          return;
        }
        if (msg.role === 'director') {
          this.sendTo(clientId, {
            type: 'welcome',
            directorId: HOST_DIRECTOR_ID,
            directorName: this.hostName,
            assignedDeviceId: msg.deviceId,
            serverTimeMs: Date.now(),
            iceServers: [],
          });
          this.broadcastDeviceList();
          return;
        }

        const deviceInfo: CameraDeviceInfo = {
          id: msg.deviceId,
          name: msg.name || 'LAN Camera',
          model: msg.model || 'Mobile Camera',
          platform: msg.platform,
          role: 'camera',
          sourceKind: msg.sourceKind ?? 'camera',
          connectedAt: Date.now(),
          tally: 'off',
          beautyTier: 'T1_FLAGSHIP',
          isLocalRecording: false,
          capabilities: { ...DEFAULT_CAMERA_CAPABILITIES, ...(msg.capabilities ?? {}) },
          settings: { ...DEFAULT_CAMERA_SETTINGS, ...(msg.settings ?? {}) },
          beauty: { ...DEFAULT_BEAUTY_SETTINGS, ...(msg.beauty ?? {}) },
          telemetry: {
            batteryLevel: 100,
            isCharging: false,
            thermalState: 'nominal',
            freeStorageMB: 0,
            rttMs: 0,
            clockOffsetMs: 0,
            fpsActual: 30,
            bitrateKbps: 0,
            droppedFrames: 0,
            audioLevelDb: -60,
          },
        };

        const node: HostCameraNode = {
          clientId,
          deviceId: msg.deviceId,
          info: deviceInfo,
          streamUrl: null,
          tally: 'off',
          ackStatus: 'idle',
          lastAckMs: 0,
        };
        this.nodesByClient.set(clientId, node);
        this.clientByDeviceId.set(msg.deviceId, clientId);

        if (!this.programId) {
          this.programId = msg.deviceId;
        } else if (!this.previewId && this.programId !== msg.deviceId) {
          this.previewId = msg.deviceId;
        }

        this.sendTo(clientId, {
          type: 'welcome',
          directorId: HOST_DIRECTOR_ID,
          directorName: this.hostName,
          assignedDeviceId: msg.deviceId,
          serverTimeMs: Date.now(),
          iceServers: [],
        });

        this.statusNote = `已接入 ${deviceInfo.name}`;
        this.syncTallies();
        this.broadcastDeviceList();
        this.emit();
        break;
      }

      case 'clock:ping': {
        const now = Date.now();
        this.sendTo(clientId, {
          type: 'clock:pong',
          seq: msg.seq,
          clientSendMs: msg.clientSendMs,
          serverRecvMs: now,
          serverSendMs: Date.now(),
        });
        break;
      }

      case 'device:telemetry': {
        const node = this.nodesByClient.get(clientId);
        if (node) {
          node.info = {
            ...node.info,
            telemetry: { ...node.info.telemetry, ...msg.telemetry },
            isLocalRecording: msg.isLocalRecording ?? node.info.isLocalRecording,
          };
          this.emit();
        }
        break;
      }

      case 'webrtc:offer': {
        void this.handleCameraOffer(clientId, msg.fromId, msg.sdp);
        break;
      }

      case 'webrtc:ice': {
        const pc = this.peersByDeviceId.get(msg.fromId);
        if (pc) {
          void pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {
            // ignore stale ICE
          });
        }
        break;
      }

      case 'record:ack': {
        const node = this.nodesByClient.get(clientId);
        if (node) {
          node.ackStatus =
            msg.action === 'start' ? (msg.ok ? 'rec-ok' : 'rec-fail') : 'stopped';
          node.lastAckMs = Date.now();
          node.info = { ...node.info, isLocalRecording: msg.action === 'start' && msg.ok };
          this.emit();
        }
        break;
      }

      case 'camera:photo-result': {
        const fileName = `CINELAN_${msg.deviceId}_${Date.now()}.jpg`;
        void CineLanServerBridge.savePhotoBase64(msg.base64Data, fileName).then((saved) => {
          this.statusNote = saved.ok
            ? `已保存 ${msg.deviceId} 抓拍（${msg.width}×${msg.height}）至相册`
            : `抓拍保存提示：${saved.error ?? '失败'}`;
          this.emit();
        });
        break;
      }

      default:
        break;
    }
  }

  private async handleCameraOffer(clientId: string, fromId: string, sdp: string): Promise<void> {
    const oldPc = this.peersByDeviceId.get(fromId);
    if (oldPc) {
      try {
        oldPc.close();
      } catch {
        // ignore
      }
      this.peersByDeviceId.delete(fromId);
    }

    const pc = new RTCPeerConnection({ iceServers: [] });
    this.peersByDeviceId.set(fromId, pc);

    const pcAny = pc as unknown as {
      onicecandidate:
        | ((e: {
            candidate: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null } | null;
          }) => void)
        | null;
      ontrack: ((e: { streams?: MediaStream[] }) => void) | null;
      onconnectionstatechange: (() => void) | null;
    };

    pcAny.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.sendTo(clientId, {
          type: 'webrtc:ice',
          fromId: HOST_DIRECTOR_ID,
          toId: fromId,
          candidate: {
            candidate: ev.candidate.candidate,
            sdpMid: ev.candidate.sdpMid,
            sdpMLineIndex: ev.candidate.sdpMLineIndex,
          },
        });
      }
    };

    pcAny.ontrack = (ev) => {
      const stream = ev.streams?.[0];
      if (!stream) return;
      this.streamsByDeviceId.set(fromId, stream);
      const url = (stream as unknown as { toURL?: () => string }).toURL?.() ?? null;
      const node = this.nodesByClient.get(clientId);
      if (node) {
        node.streamUrl = url;
        this.statusNote = `${node.info.name} 实时画面已联通`;
        this.emit();
      }
    };

    try {
      await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp }));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.sendTo(clientId, {
        type: 'webrtc:answer',
        fromId: HOST_DIRECTOR_ID,
        toId: fromId,
        sdp: answer.sdp ?? '',
      });
    } catch {
      this.statusNote = `${fromId} WebRTC 握手失败`;
      this.emit();
    }
  }
}
