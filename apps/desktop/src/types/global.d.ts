/// <reference types="vite/client" />
import type {
  BeautyCapabilityDecision,
  CameraDeviceInfo,
  CineMessage,
  RecordingMode,
  SwitchSessionExport,
} from '@cinelan/protocol';

export interface NetworkEndpointInfo {
  interfaceName: string;
  address: string;
  kind: 'wifi' | 'hotspot' | 'ethernet' | 'other';
  label: string;
}

export interface DesktopSystemInfo {
  directorId: string;
  platform: string;
  arch: string;
  hostname: string;
  endpoints: NetworkEndpointInfo[];
  wsPort: number;
  httpsPort: number | null;
  token: string;
  webCamUrl: string;
  caCertUrl: string;
  nativeQrDataUrl: string;
  webQrDataUrl: string;
  recordingsDir: string;
  photosDir: string;
  ffmpeg: {
    available: boolean;
    version: string;
    preferredH264Encoder: string;
    availableEncoders: string[];
  };
  beautyTier: BeautyCapabilityDecision;
}

export interface ScreenSourceItem {
  id: string;
  name: string;
  thumbnailDataUrl: string;
}

export interface ReceivedPhotoEvent {
  id: string;
  deviceId: string;
  deviceName: string;
  width: number;
  height: number;
  timestampMs: number;
  filePath: string;
  dataUrl: string;
}

export interface CineLanBridgeApi {
  getSystemInfo: () => Promise<DesktopSystemInfo>;
  getQrForIp: (ip: string) => Promise<{
    wsUrl: string;
    webCamUrl: string;
    caCertUrl: string;
    nativeQrDataUrl: string;
    webQrDataUrl: string;
  }>;
  listDevices: () => Promise<CameraDeviceInfo[]>;
  sendToDevice: (deviceId: string, msg: CineMessage) => Promise<boolean>;
  broadcast: (msg: CineMessage) => Promise<boolean>;
  broadcastToDirectors: (msg: CineMessage) => Promise<boolean>;
  listScreenSources: () => Promise<ScreenSourceItem[]>;
  startRecordingTrack: (params: {
    trackId: string;
    sessionName: string;
    mode: RecordingMode;
    targetFps?: number;
    width?: number;
    height?: number;
  }) => Promise<{ trackId: string; outputPath: string } | null>;
  appendRecordingChunk: (trackId: string, chunk: Uint8Array) => Promise<boolean>;
  finalizeRecordingTrack: (trackId: string) => Promise<{
    trackId: string;
    outputPath: string;
    bytes: number;
    transcodedToMp4: boolean;
    encoderUsed: string;
  } | null>;
  exportSwitchEdl: (
    sessionName: string,
    switchExport: SwitchSessionExport
  ) => Promise<{ edlPath: string; jsonPath: string } | null>;
  savePhoto: (params: {
    fileName: string;
    dataUrl: string;
  }) => Promise<{ filePath: string; bytes: number } | null>;
  openFolder: (target: 'recordings' | 'photos') => Promise<boolean>;
  onDevicesChanged: (cb: (devices: CameraDeviceInfo[]) => void) => () => void;
  onSignal: (cb: (msg: CineMessage) => void) => () => void;
  onPhotoReceived: (cb: (photo: ReceivedPhotoEvent) => void) => () => void;
  onIsoUploaded: (cb: (info: { deviceId: string; filePath: string; bytes: number }) => void) => () => void;
}

declare global {
  interface Window {
    cinelan?: CineLanBridgeApi;
  }
}

export {};
