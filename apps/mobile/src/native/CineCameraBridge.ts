import {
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
  exposureBias?: number;
  whiteBalanceTint?: number;
  stabilization?: 'off' | 'standard' | 'cinematic' | 'cinematic-extended';
  codec?: 'h264' | 'hevc';
}

interface NativeCineCameraSpec {
  requestPermissions(): Promise<PermissionStatus>;
  startSession(options: {
    lens: string;
    width: number;
    height: number;
    fps: number;
    colorProfile: string;
  }): Promise<{ ok: boolean; error?: string | null }>;
  pauseSessionForWebRtc(): Promise<boolean>;
  resumeSessionAfterWebRtc(): Promise<boolean>;
  probeCapabilities(): Promise<CameraCapabilities>;
  applySettings(settings: ExtendedCameraSettingsPatch): Promise<boolean>;
  focusAtPoint(x: number, y: number): Promise<boolean>;
  setZoom(factor: number): Promise<number>;
  setQrScanning(enabled: boolean): Promise<boolean>;
  applyBeauty(settings: Partial<BeautySettings>): Promise<boolean>;
  captureZslPhoto(applyBeauty: boolean): Promise<CapturedPhotoResult | null>;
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
  deleteRecordedClip(filePath: string): Promise<boolean>;
  getDeviceThermalState(): Promise<ThermalState>;
}

const nativeMod = NativeModules.CineCameraModule as NativeCineCameraSpec | undefined;
const emitter = nativeMod ? new NativeEventEmitter(NativeModules.CineCameraModule) : null;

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
  width: 1920,
  height: 1080,
  fps: 30,
  colorProfile: 'rec709',
};

/**
 * Unified TypeScript bridge to the native iOS (AVFoundation + Metal + Photos) and
 * Android (Camera2 + MediaRecorder) cinema camera engines.
 */
export const CineCameraBridge = {
  isNativeAvailable(): boolean {
    return Boolean(nativeMod);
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
    lens: string;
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

  async focusAtPoint(x: number, y: number): Promise<boolean> {
    if (nativeMod?.focusAtPoint) {
      return nativeMod.focusAtPoint(x, y);
    }
    return false;
  },

  async setZoom(factor: number): Promise<number> {
    if (nativeMod?.setZoom) {
      return nativeMod.setZoom(factor);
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
    const sub = emitter.addListener('CineCameraQrScanned', (ev: { value?: string }) => {
      if (ev?.value) callback(ev.value);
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

  async captureZslPhoto(applyBeauty: boolean): Promise<CapturedPhotoResult | null> {
    if (nativeMod?.captureZslPhoto) {
      return nativeMod.captureZslPhoto(applyBeauty);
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

  async deleteRecordedClip(filePath: string): Promise<boolean> {
    if (nativeMod?.deleteRecordedClip) {
      return nativeMod.deleteRecordedClip(filePath);
    }
    return false;
  },
};
