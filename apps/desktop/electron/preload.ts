import { contextBridge, ipcRenderer } from 'electron';
import type {
  CameraDeviceInfo,
  CineMessage,
  RecordingMode,
  SwitchSessionExport,
} from '@cinelan/protocol';

const api = {
  getSystemInfo: () => ipcRenderer.invoke('cinelan:get-system-info'),
  getQrForIp: (ip: string) => ipcRenderer.invoke('cinelan:get-qr-for-ip', ip),
  listDevices: (): Promise<CameraDeviceInfo[]> => ipcRenderer.invoke('cinelan:list-devices'),
  sendToDevice: (deviceId: string, msg: CineMessage): Promise<boolean> =>
    ipcRenderer.invoke('cinelan:send-to-device', deviceId, msg),
  broadcast: (msg: CineMessage): Promise<boolean> => ipcRenderer.invoke('cinelan:broadcast', msg),
  broadcastToDirectors: (msg: CineMessage): Promise<boolean> =>
    ipcRenderer.invoke('cinelan:broadcast-directors', msg),
  listScreenSources: () => ipcRenderer.invoke('cinelan:list-screen-sources'),
  startRecordingTrack: (params: {
    trackId: string;
    sessionName: string;
    mode: RecordingMode;
    targetFps?: number;
    width?: number;
    height?: number;
  }) => ipcRenderer.invoke('cinelan:recorder-start-track', params),
  appendRecordingChunk: (trackId: string, chunk: Uint8Array) =>
    ipcRenderer.invoke('cinelan:recorder-append', trackId, chunk),
  finalizeRecordingTrack: (trackId: string) =>
    ipcRenderer.invoke('cinelan:recorder-finalize', trackId),
  exportSwitchEdl: (sessionName: string, switchExport: SwitchSessionExport) =>
    ipcRenderer.invoke('cinelan:recorder-export-edl', sessionName, switchExport),
  savePhoto: (params: { fileName: string; dataUrl: string }) =>
    ipcRenderer.invoke('cinelan:save-photo', params),
  openFolder: (target: 'recordings' | 'photos') =>
    ipcRenderer.invoke('cinelan:open-folder', target),
  onDevicesChanged: (cb: (devices: CameraDeviceInfo[]) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, devices: CameraDeviceInfo[]) => cb(devices);
    ipcRenderer.on('cinelan:devices', listener);
    return () => ipcRenderer.removeListener('cinelan:devices', listener);
  },
  onSignal: (cb: (msg: CineMessage) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, msg: CineMessage) => cb(msg);
    ipcRenderer.on('cinelan:signal', listener);
    return () => ipcRenderer.removeListener('cinelan:signal', listener);
  },
  onPhotoReceived: (
    cb: (photo: {
      id: string;
      deviceId: string;
      deviceName: string;
      width: number;
      height: number;
      timestampMs: number;
      filePath: string;
      dataUrl: string;
    }) => void
  ) => {
    const listener = (_event: Electron.IpcRendererEvent, photo: Parameters<typeof cb>[0]) => cb(photo);
    ipcRenderer.on('cinelan:photo-received', listener);
    return () => ipcRenderer.removeListener('cinelan:photo-received', listener);
  },
  onIsoUploaded: (cb: (info: { deviceId: string; filePath: string; bytes: number }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, info: Parameters<typeof cb>[0]) => cb(info);
    ipcRenderer.on('cinelan:iso-uploaded', listener);
    return () => ipcRenderer.removeListener('cinelan:iso-uploaded', listener);
  },
};

contextBridge.exposeInMainWorld('cinelan', api);

export type CineLanDesktopBridge = typeof api;
