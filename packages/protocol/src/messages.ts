import type {
  BeautySettings,
  CameraCapabilities,
  CameraDeviceInfo,
  CameraSettings,
  DevicePlatform,
  DeviceRole,
  DeviceTelemetry,
  RecordingMode,
  TallyState,
  VideoOrientation,
  VideoSourceKind,
} from './types.js';

export interface HelloMessage {
  type: 'hello';
  deviceId: string;
  name: string;
  model: string;
  platform: DevicePlatform;
  role: DeviceRole;
  sourceKind: VideoSourceKind;
  token?: string;
  capabilities?: Partial<CameraCapabilities>;
  settings?: Partial<CameraSettings>;
  beauty?: Partial<BeautySettings>;
}

export interface WelcomeMessage {
  type: 'welcome';
  directorId: string;
  directorName: string;
  assignedDeviceId: string;
  serverTimeMs: number;
  iceServers: Array<{ urls: string[] }>;
}

export interface ClockPingMessage {
  type: 'clock:ping';
  seq: number;
  clientSendMs: number;
}

export interface ClockPongMessage {
  type: 'clock:pong';
  seq: number;
  clientSendMs: number;
  serverRecvMs: number;
  serverSendMs: number;
}

export interface DeviceListMessage {
  type: 'device:list';
  devices: CameraDeviceInfo[];
}

export interface DeviceTelemetryMessage {
  type: 'device:telemetry';
  deviceId: string;
  telemetry: Partial<DeviceTelemetry>;
  isLocalRecording?: boolean;
}

export interface WebRTCSdpMessage {
  type: 'webrtc:offer' | 'webrtc:answer';
  fromId: string;
  toId: string;
  sdp: string;
}

export interface WebRTCIceMessage {
  type: 'webrtc:ice';
  fromId: string;
  toId: string;
  candidate: {
    candidate: string;
    sdpMid?: string | null;
    sdpMLineIndex?: number | null;
  };
}

export interface TallyMessage {
  type: 'director:tally';
  deviceId: string;
  tally: TallyState;
}

export interface CameraSetSettingsMessage {
  type: 'camera:set-settings';
  deviceId: string;
  patch: Partial<CameraSettings>;
}

export interface CameraSetBeautyMessage {
  type: 'camera:set-beauty';
  deviceId: string;
  patch: Partial<BeautySettings>;
}

export interface CapturePhotoCommandMessage {
  type: 'camera:capture-photo';
  requestId: string;
  deviceId: string;
  applyBeauty: boolean;
}

export interface CapturePhotoResultMessage {
  type: 'camera:photo-result';
  requestId: string;
  deviceId: string;
  width: number;
  height: number;
  mimeType: 'image/jpeg' | 'image/png';
  base64Data: string;
  timestampMs: number;
}

export interface RecordCommandMessage {
  type: 'record:command';
  action: 'start' | 'stop';
  sessionId: string;
  mode: RecordingMode;
  takeName: string;
  /** Future director-clock timestamp (ms) so all devices start on the exact same frame */
  syncStartTimestampMs?: number;
  targetDeviceIds?: string[];
}

export interface RecordAckMessage {
  type: 'record:ack';
  deviceId: string;
  sessionId: string;
  action: 'start' | 'stop';
  ok: boolean;
  actualStartMs?: number;
  filePath?: string;
  error?: string;
}

export interface DirectorSyncProfileMessage {
  type: 'director:sync-profile';
  targetOrientation: VideoOrientation;
  resolution: { width: number; height: number; label: string };
  fps: number;
  shutterDenominator: number;
  whiteBalanceKelvin: number;
  colorProfile: 'rec709';
}

export type CineMessage =
  | HelloMessage
  | WelcomeMessage
  | ClockPingMessage
  | ClockPongMessage
  | DeviceListMessage
  | DeviceTelemetryMessage
  | WebRTCSdpMessage
  | WebRTCIceMessage
  | TallyMessage
  | CameraSetSettingsMessage
  | CameraSetBeautyMessage
  | CapturePhotoCommandMessage
  | CapturePhotoResultMessage
  | RecordCommandMessage
  | RecordAckMessage
  | DirectorSyncProfileMessage;

export function parseCineMessage(raw: string): CineMessage | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || !('type' in parsed)) {
      return null;
    }
    const candidate = parsed as { type: unknown };
    if (typeof candidate.type !== 'string') {
      return null;
    }
    return parsed as CineMessage;
  } catch {
    return null;
  }
}

export function serializeCineMessage(msg: CineMessage): string {
  return JSON.stringify(msg);
}
