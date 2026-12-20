import type {
  BeautySettings,
  CameraCapabilities,
  CameraDeviceInfo,
  CameraSettings,
  CompositeLayoutPreset,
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

/**
 * Remote-control actions a Mobile Director (role = 'director') can send to the Desktop hub.
 * The Desktop director engine is the single source of truth: it executes the action, drives
 * Tally / PGM / recording, and then re-broadcasts `director:state` to every mobile director.
 */
export type DirectorCommandAction =
  | 'set-preview'
  | 'cut'
  | 'auto'
  | 'cut-to'
  | 'set-mode'
  | 'set-composite'
  | 'record-start'
  | 'record-stop'
  | 'capture-photo'
  | 'sync-profile';

export interface DirectorCommandMessage {
  type: 'director:command';
  fromId: string;
  action: DirectorCommandAction;
  /** Target source for set-preview / cut-to / capture-photo */
  deviceId?: string;
  /** Target recording mode for set-mode */
  mode?: RecordingMode;
  /** Target multiview composite layout for set-composite */
  compositePreset?: CompositeLayoutPreset;
}

export interface DirectorSourceSummary {
  id: string;
  name: string;
  /** phone = remote CineLAN app/web camera, local = desktop webcam, screen = desktop capture, demo = standby slate */
  kind: 'phone' | 'local' | 'screen' | 'demo';
  tally: TallyState;
  hasLiveVideo: boolean;
  isLocalRecording: boolean;
}

export interface DirectorMultiviewLayout {
  cols: number;
  rows: number;
  /** Row-major source IDs rendered into each multiview tile (may be shorter than cols*rows) */
  slotIds: string[];
}

/** Authoritative live switcher state broadcast from the Desktop hub to every Mobile Director. */
export interface DirectorStateMessage {
  type: 'director:state';
  directorId: string;
  directorName: string;
  programId: string;
  previewId: string;
  recordingMode: RecordingMode;
  compositePreset: CompositeLayoutPreset;
  isRecording: boolean;
  /** Desktop clock timestamp (ms) when recording started; 0 when idle */
  recordingStartedAtMs: number;
  masterProfileLabel: string;
  sources: DirectorSourceSummary[];
  multiview: DirectorMultiviewLayout;
  /** WebRTC MediaStream IDs of the live monitor feeds sent to mobile directors */
  monitor: {
    programStreamId: string | null;
    multiviewStreamId: string | null;
  };
  statusMessage: string;
}

/** Mobile Director asks the Desktop hub to start sending live PGM + Multiview monitor video. */
export interface MonitorRequestMessage {
  type: 'monitor:request';
  fromId: string;
  wantProgram: boolean;
  wantMultiview: boolean;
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
  | DirectorSyncProfileMessage
  | DirectorCommandMessage
  | DirectorStateMessage
  | MonitorRequestMessage;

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
