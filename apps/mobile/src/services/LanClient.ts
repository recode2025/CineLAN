import { Platform } from 'react-native';
import {
  ClockSyncEstimator,
  computeClockSample,
  parseCineMessage,
  serializeCineMessage,
  type BeautySettings,
  type CameraCapabilities,
  type CameraDeviceInfo,
  type CameraSettings,
  type CineMessage,
  type DeviceRole,
  type DirectorStateMessage,
  type RecordCommandMessage,
  type TallyState,
} from '@cinelan/protocol';

export interface LanClientCallbacks {
  onStatusChange: (status: 'disconnected' | 'connecting' | 'connected') => void;
  onTallyChange: (tally: TallyState) => void;
  onRemoteSettings: (patch: Partial<CameraSettings>) => void;
  onRemoteBeauty: (patch: Partial<BeautySettings>) => void;
  onRemoteCapturePhoto: (requestId: string, applyBeauty: boolean) => void;
  onRemoteRecordCommand: (cmd: RecordCommandMessage, scheduledLocalStartMs: number) => void;
  onDeviceListUpdate: (devices: CameraDeviceInfo[]) => void;
  onLatencyUpdate: (rttMs: number, offsetMs: number) => void;
  onWelcome?: (directorId: string, directorName: string) => void;
  onDirectorState?: (state: DirectorStateMessage) => void;
  onWebRtcOffer?: (fromId: string, sdp: string) => void;
  onWebRtcAnswer?: (sdp: string) => void;
  onWebRtcIce?: (candidate: {
    candidate: string;
    sdpMid?: string | null;
    sdpMLineIndex?: number | null;
  }) => void;
}

/**
 * Zero-cloud LAN/Hotspot WebSocket signaling + NTP clock synchronization client
 * shared by both Camera Mode and Mobile Director Mode.
 */
export class CineLanMobileClient {
  readonly deviceId: string;
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private readonly clockSync = new ClockSyncEstimator(12);
  private readonly callbacks: LanClientCallbacks;
  private directorId = 'director-desktop';

  constructor(deviceId: string, callbacks: LanClientCallbacks) {
    this.deviceId = deviceId;
    this.callbacks = callbacks;
  }

  connect(params: {
    wsUrl: string;
    name: string;
    model: string;
    role: DeviceRole;
    token?: string;
    capabilities?: CameraCapabilities;
    settings?: CameraSettings;
    beauty?: BeautySettings;
  }): void {
    this.disconnect();
    this.callbacks.onStatusChange('connecting');

    const ws = new WebSocket(params.wsUrl);
    this.ws = ws;

    ws.onopen = () => {
      this.callbacks.onStatusChange('connected');
      this.send({
        type: 'hello',
        deviceId: this.deviceId,
        name: params.name,
        model: params.model,
        platform: Platform.OS === 'ios' ? 'ios' : 'android',
        role: params.role,
        sourceKind: 'camera',
        token: params.token,
        capabilities: params.capabilities,
        settings: params.settings,
        beauty: params.beauty,
      });

      this.pingTimer = setInterval(() => {
        this.send({
          type: 'clock:ping',
          seq: Date.now(),
          clientSendMs: Date.now(),
        });
      }, 2000);
    };

    ws.onmessage = (event) => {
      const msg = parseCineMessage(String(event.data));
      if (!msg) return;

      switch (msg.type) {
        case 'welcome':
          this.directorId = msg.directorId;
          this.callbacks.onWelcome?.(msg.directorId, msg.directorName);
          break;
        case 'director:state':
          this.callbacks.onDirectorState?.(msg);
          break;
        case 'webrtc:offer':
          this.callbacks.onWebRtcOffer?.(msg.fromId, msg.sdp);
          break;
        case 'webrtc:answer':
          this.callbacks.onWebRtcAnswer?.(msg.sdp);
          break;
        case 'webrtc:ice':
          this.callbacks.onWebRtcIce?.(msg.candidate);
          break;
        case 'clock:pong': {
          const sample = computeClockSample(
            msg.clientSendMs,
            msg.serverRecvMs,
            msg.serverSendMs,
            Date.now()
          );
          this.clockSync.addSample(sample);
          const rttMs = Math.round(this.clockSync.getRttMs());
          const offsetMs = Math.round(this.clockSync.getOffsetMs());
          this.callbacks.onLatencyUpdate(rttMs, offsetMs);
          this.send({
            type: 'device:telemetry',
            deviceId: this.deviceId,
            telemetry: { rttMs, clockOffsetMs: offsetMs },
          });
          break;
        }
        case 'director:tally':
          if (msg.deviceId === this.deviceId) {
            this.callbacks.onTallyChange(msg.tally);
          }
          break;
        case 'camera:set-settings':
          if (msg.deviceId === this.deviceId) {
            this.callbacks.onRemoteSettings(msg.patch);
          }
          break;
        case 'director:sync-profile':
          this.callbacks.onRemoteSettings({
            resolution: msg.resolution,
            fps: msg.fps,
            shutterDenominator: msg.shutterDenominator,
            whiteBalanceKelvin: msg.whiteBalanceKelvin,
            colorProfile: msg.colorProfile,
            autoWhiteBalance: false,
          });
          break;
        case 'camera:set-beauty':
          if (msg.deviceId === this.deviceId) {
            this.callbacks.onRemoteBeauty(msg.patch);
          }
          break;
        case 'camera:capture-photo':
          if (msg.deviceId === this.deviceId) {
            this.callbacks.onRemoteCapturePhoto(msg.requestId, msg.applyBeauty);
          }
          break;
        case 'record:command': {
          const scheduledLocalStartMs = msg.syncStartTimestampMs
            ? Math.round(this.clockSync.toLocalTime(msg.syncStartTimestampMs))
            : Date.now();
          this.callbacks.onRemoteRecordCommand(msg, scheduledLocalStartMs);
          break;
        }
        case 'device:list':
          this.callbacks.onDeviceListUpdate(msg.devices);
          break;
        default:
          break;
      }
    };

    ws.onerror = () => {
      this.callbacks.onStatusChange('disconnected');
    };

    ws.onclose = () => {
      this.stopPing();
      this.callbacks.onStatusChange('disconnected');
    };
  }

  getDirectorId(): string {
    return this.directorId;
  }

  getOffsetMs(): number {
    return Math.round(this.clockSync.getOffsetMs());
  }

  send(msg: CineMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(serializeCineMessage(msg));
    }
  }

  disconnect(): void {
    this.stopPing();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.callbacks.onStatusChange('disconnected');
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}
