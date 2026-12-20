import {
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
} from 'react-native';
import {
  DEFAULT_CAMERA_CAPABILITIES,
  evaluateBeautyTier,
  type BeautyCapabilityDecision,
  type BeautySettings,
  type CameraCapabilities,
  type CameraSettings,
  type ThermalState,
} from '@cinelan/protocol';

export type DevicePhysicalOrientation =
  | 'portrait'
  | 'landscapeLeft'
  | 'landscapeRight'
  | 'portraitUpsideDown';

export interface PermissionStatus {
  camera: 'granted' | 'denied' | 'not_determined';
  microphone: 'granted' | 'denied' | 'not_determined';
  photos: 'granted' | 'denied' | 'not_determined';
}

export interface LiveCameraTelemetry {
  sessionRunning: boolean;
  isRecording: boolean;
  recordingDurationMs: number;
  iso: number;
  shutterDenominator: number;
  lensPosition: number;
  zoom: number;
  exposureBias: number;
  whiteBalanceKelvin: number;
  audioLevelDb: number;
  batteryPercent: number;
  freeStorageGB: number;
  thermalState: ThermalState;
  lens: string;
  activeLens: string;
  position: 'back' | 'front';
  captureMode: 'photo' | 'video';
  orientation: DevicePhysicalOrientation;
  afLocked: boolean;
  width: number;
  height: number;
  fps: number;
  colorProfile: string;
}

export interface RecordedClipItem {
  fileName: string;
  filePath: string;
  type: 'video' | 'photo';
  sizeBytes: number;
  durationSec: number;
  createdAtMs: number;
}

export interface CapturedPhotoResult {
  width: number;
  height: number;
  fileName?: string;
  filePath?: string;
  savedToPhotos?: boolean;
  base64Jpeg: string;
}

export interface ExtendedCameraSettingsPatch
  extends Omit<Partial<CameraSettings>, 'stabilization'> {
  position?: 'back' | 'front';
  exposureBias?: number;
  whiteBalanceTint?: number;
  stabilization?: 'off' | 'standard' | 'cinematic' | 'cinematic-extended';
  codec?: 'h264' | 'hevc';
}

interface NativeCineCameraSpec {
  setKeepAwake?(enabled: boolean): Promise<boolean>;
  requestPermissions(): Promise<PermissionStatus>;
  startSession(options: {
    position: 'back' | 'front';
    mode: 'photo' | 'video';
    width: number;
    height: number;
    fps: number;
    colorProfile: string;
  }): Promise<{ ok: boolean; error?: string | null }>;
  setCaptureMode(mode: 'photo' | 'video'): Promise<boolean>;
  pauseSessionForWebRtc(): Promise<boolean>;
  resumeSessionAfterWebRtc(): Promise<boolean>;
  probeCapabilities(): Promise<CameraCapabilities>;
  applySettings(settings: ExtendedCameraSettingsPatch): Promise<boolean>;
  focusAtPoint(x: number, y: number, lock: boolean): Promise<boolean>;
  setZoom(factor: number, animated: boolean): Promise<number>;
  setQrScanning(enabled: boolean): Promise<boolean>;
  applyBeauty(settings: Partial<BeautySettings>): Promise<boolean>;
  captureZslPhoto(applyBeauty: boolean, includeBase64: boolean): Promise<CapturedPhotoResult | null>;
  startLocalIsoRecording(outputFileName: string): Promise<{
    ok?: boolean;
    filePath: string;
    error?: string;
  }>;
  stopLocalIsoRecording(): Promise<{
    filePath: string;
    fileName?: string;
    durationMs: number;
    sizeBytes?: number;
    savedToPhotos?: boolean;
    error?: string | null;
  }>;
  getLiveTelemetry(): Promise<LiveCameraTelemetry>;
  getRecordedClips(): Promise<RecordedClipItem[]>;
  getClipThumbnail(filePath: string): Promise<string | null>;
  deleteRecordedClip(filePath: string): Promise<boolean>;
  getDeviceThermalState(): Promise<ThermalState>;
}

interface EventEmitterLike {
  addListener(eventType: string, listener: (payload: unknown) => void): { remove(): void };
}

const nativeMod = NativeModules.CineCameraModule as NativeCineCameraSpec | undefined;
const emitter: EventEmitterLike | null =
  Platform.OS === 'ios' && nativeMod
    ? (new NativeEventEmitter(NativeModules.CineCameraModule) as unknown as EventEmitterLike)
    : Platform.OS === 'android'
      ? (DeviceEventEmitter as unknown as EventEmitterLike)
      : null;

export const DEFAULT_LIVE_TELEMETRY: LiveCameraTelemetry = {
  sessionRunning: false,
  isRecording: false,
  recordingDurationMs: 0,
  iso: 200,
  shutterDenominator: 60,
  lensPosition: 0.5,
  zoom: 1.0,
  exposureBias: 0,
  whiteBalanceKelvin: 5600,
  audioLevelDb: -60,
  batteryPercent: 100,
  freeStorageGB: 0,
  thermalState: 'nominal',
  lens: 'wide',
  activeLens: 'wide',
  position: 'back',
  captureMode: 'video',
  orientation: 'portrait',
  afLocked: false,
  width: 1920,
  height: 1080,
  fps: 30,
  colorProfile: 'rec709',
};

export const CineCameraBridge = {
  isNativeAvailable(): boolean {
    return Boolean(nativeMod);
  },

  async setKeepAwake(enabled: boolean): Promise<boolean> {
    if (nativeMod?.setKeepAwake) {
      return nativeMod.setKeepAwake(enabled);
    }
    return false;
  },

  async requestPermissions(): Promise<PermissionStatus> {
    if (Platform.OS === 'android') {
      try {
        const res = await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.CAMERA,
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        ]);
        return {
          camera:
            res[PermissionsAndroid.PERMISSIONS.CAMERA] === PermissionsAndroid.RESULTS.GRANTED
              ? 'granted'
              : 'denied',
          microphone:
            res[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] === PermissionsAndroid.RESULTS.GRANTED
              ? 'granted'
              : 'denied',
          photos: 'granted',
        };
      } catch {
        return { camera: 'denied', microphone: 'denied', photos: 'denied' };
      }
    }
    if (nativeMod?.requestPermissions) {
      return nativeMod.requestPermissions();
    }
    return { camera: 'granted', microphone: 'granted', photos: 'granted' };
  },

  async startSession(options: {
    position: 'back' | 'front';
    mode: 'photo' | 'video';
    width: number;
    height: number;
    fps: number;
    colorProfile: string;
  }): Promise<{ ok: boolean; error?: string | null }> {
    if (nativeMod?.startSession) {
      return nativeMod.startSession(options);
    }
    return { ok: false, error: 'Native camera module unavailable' };
  },

  async setCaptureMode(mode: 'photo' | 'video'): Promise<boolean> {
    if (nativeMod?.setCaptureMode) {
      return nativeMod.setCaptureMode(mode);
    }
    return true;
  },

  async pauseSessionForWebRtc(): Promise<boolean> {
    if (nativeMod?.pauseSessionForWebRtc) {
      return nativeMod.pauseSessionForWebRtc();
    }
    return true;
  },

  async resumeSessionAfterWebRtc(): Promise<boolean> {
    if (nativeMod?.resumeSessionAfterWebRtc) {
      return nativeMod.resumeSessionAfterWebRtc();
    }
    return true;
  },

  async probeCapabilities(): Promise<CameraCapabilities> {
    if (nativeMod?.probeCapabilities) {
      return nativeMod.probeCapabilities();
    }
    return {
      ...DEFAULT_CAMERA_CAPABILITIES,
      hardwareLevel: Platform.OS === 'ios' ? 'avfoundation-pro' : 'full',
      supportsAppleLog: Platform.OS === 'ios',
      supportsProRes: Platform.OS === 'ios',
      zoomPresets: [1, 2],
      hasFrontCamera: true,
    };
  },

  async evaluateDeviceBeautyTier(): Promise<BeautyCapabilityDecision> {
    const thermalState: ThermalState = nativeMod?.getDeviceThermalState
      ? await nativeMod.getDeviceThermalState()
      : 'nominal';

    return evaluateBeautyTier({
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
      cpuCores: Platform.OS === 'ios' ? 6 : 8,
      memoryGB: Platform.OS === 'ios' ? 6 : 8,
      hasDedicatedNpuOrAppleSilicon: Platform.OS === 'ios',
      hasHardwareGpu: true,
      thermalState,
    });
  },

  async applySettings(patch: ExtendedCameraSettingsPatch): Promise<boolean> {
    if (nativeMod?.applySettings) {
      try {
        return await nativeMod.applySettings(patch);
      } catch {
        return false;
      }
    }
    return true;
  },

  async focusAtPoint(x: number, y: number, lock = false): Promise<boolean> {
    if (nativeMod?.focusAtPoint) {
      return nativeMod.focusAtPoint(x, y, lock);
    }
    return false;
  },

  async setZoom(factor: number, animated = false): Promise<number> {
    if (nativeMod?.setZoom) {
      return nativeMod.setZoom(factor, animated);
    }
    return factor;
  },

  async setQrScanning(enabled: boolean): Promise<boolean> {
    if (nativeMod?.setQrScanning) {
      return nativeMod.setQrScanning(enabled);
    }
    return false;
  },

  subscribeQrScanned(callback: (value: string) => void): () => void {
    if (!emitter) return () => {};
    const sub = emitter.addListener('CineCameraQrScanned', (ev: unknown) => {
      const val = (ev as { value?: string })?.value;
      if (val) callback(val);
    });
    return () => sub.remove();
  },

  subscribeOrientationChanged(callback: (o: DevicePhysicalOrientation) => void): () => void {
    if (!emitter) return () => {};
    const sub = emitter.addListener('CineCameraOrientationChanged', (ev: unknown) => {
      const orientation = (ev as { orientation?: DevicePhysicalOrientation })?.orientation;
      if (orientation) callback(orientation);
    });
    return () => sub.remove();
  },

  subscribeRecordingFinished(
    callback: (info: {
      filePath: string;
      fileName?: string;
      durationMs: number;
      sizeBytes?: number;
      savedToPhotos?: boolean;
      error?: string | null;
    }) => void
  ): () => void {
    if (!emitter) return () => {};
    const sub = emitter.addListener('CineCameraRecordingFinished', (info: unknown) => {
      callback(
        info as {
          filePath: string;
          fileName?: string;
          durationMs: number;
          sizeBytes?: number;
          savedToPhotos?: boolean;
          error?: string | null;
        }
      );
    });
    return () => sub.remove();
  },

  async applyBeauty(patch: Partial<BeautySettings>): Promise<boolean> {
    if (nativeMod?.applyBeauty) {
      return nativeMod.applyBeauty(patch);
    }
    return true;
  },

  async captureZslPhoto(
    applyBeauty: boolean,
    includeBase64 = false
  ): Promise<CapturedPhotoResult | null> {
    if (nativeMod?.captureZslPhoto) {
      return nativeMod.captureZslPhoto(applyBeauty, includeBase64);
    }
    return null;
  },

  async startLocalIsoRecording(fileName: string): Promise<{
    ok?: boolean;
    filePath: string;
    error?: string;
  }> {
    if (nativeMod?.startLocalIsoRecording) {
      return nativeMod.startLocalIsoRecording(fileName);
    }
    return { ok: false, filePath: '', error: 'Native recorder unavailable' };
  },

  async stopLocalIsoRecording(): Promise<{
    filePath: string;
    fileName?: string;
    durationMs: number;
    sizeBytes?: number;
    savedToPhotos?: boolean;
    error?: string | null;
  }> {
    if (nativeMod?.stopLocalIsoRecording) {
      return nativeMod.stopLocalIsoRecording();
    }
    return { filePath: '', durationMs: 0 };
  },

  async getLiveTelemetry(): Promise<LiveCameraTelemetry> {
    if (nativeMod?.getLiveTelemetry) {
      return nativeMod.getLiveTelemetry();
    }
    return DEFAULT_LIVE_TELEMETRY;
  },

  async getRecordedClips(): Promise<RecordedClipItem[]> {
    if (nativeMod?.getRecordedClips) {
      return nativeMod.getRecordedClips();
    }
    return [];
  },

  async getClipThumbnail(filePath: string): Promise<string | null> {
    if (nativeMod?.getClipThumbnail) {
      return nativeMod.getClipThumbnail(filePath);
    }
    return null;
  },

  async deleteRecordedClip(filePath: string): Promise<boolean> {
    if (nativeMod?.deleteRecordedClip) {
      return nativeMod.deleteRecordedClip(filePath);
    }
    return false;
  },
};
