import { NativeModules, Platform } from 'react-native';
import {
  DEFAULT_CAMERA_CAPABILITIES,
  evaluateBeautyTier,
  type BeautyCapabilityDecision,
  type BeautySettings,
  type CameraCapabilities,
  type CameraSettings,
  type ThermalState,
} from '@cinelan/protocol';

interface NativeCineCameraSpec {
  probeCapabilities(): Promise<CameraCapabilities>;
  applySettings(settings: Partial<CameraSettings>): Promise<boolean>;
  applyBeauty(settings: Partial<BeautySettings>): Promise<boolean>;
  captureZslPhoto(applyBeauty: boolean): Promise<{
    width: number;
    height: number;
    base64Jpeg: string;
  }>;
  startLocalIsoRecording(outputFileName: string): Promise<{ filePath: string }>;
  stopLocalIsoRecording(): Promise<{ filePath: string; durationMs: number }>;
  getDeviceThermalState(): Promise<ThermalState>;
}

const nativeMod = NativeModules.CineCameraModule as NativeCineCameraSpec | undefined;

/**
 * Unified TypeScript bridge to the custom iOS (AVFoundation + Metal) and
 * Android (Camera2 + GLES/Vulkan) native camera modules.
 */
export const CineCameraBridge = {
  isNativeAvailable(): boolean {
    return Boolean(nativeMod);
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

  async applySettings(patch: Partial<CameraSettings>): Promise<boolean> {
    if (nativeMod?.applySettings) {
      return nativeMod.applySettings(patch);
    }
    return true;
  },

  async applyBeauty(patch: Partial<BeautySettings>): Promise<boolean> {
    if (nativeMod?.applyBeauty) {
      return nativeMod.applyBeauty(patch);
    }
    return true;
  },

  async captureZslPhoto(applyBeauty: boolean): Promise<{
    width: number;
    height: number;
    base64Jpeg: string;
  } | null> {
    if (nativeMod?.captureZslPhoto) {
      return nativeMod.captureZslPhoto(applyBeauty);
    }
    return null;
  },

  async startLocalIsoRecording(fileName: string): Promise<{ filePath: string }> {
    if (nativeMod?.startLocalIsoRecording) {
      return nativeMod.startLocalIsoRecording(fileName);
    }
    return { filePath: `local://iso/${fileName}.mp4` };
  },

  async stopLocalIsoRecording(): Promise<{ filePath: string; durationMs: number }> {
    if (nativeMod?.stopLocalIsoRecording) {
      return nativeMod.stopLocalIsoRecording();
    }
    return { filePath: '', durationMs: 0 };
  },
};
