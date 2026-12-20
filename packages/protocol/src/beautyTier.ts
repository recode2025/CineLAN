import type { BeautyTier, DevicePlatform, ThermalState } from './types.js';

export interface DeviceHardwareProfile {
  platform: DevicePlatform;
  cpuCores: number;
  memoryGB: number;
  hasDedicatedNpuOrAppleSilicon: boolean;
  hasHardwareGpu: boolean;
  thermalState: ThermalState;
  /** Measured benchmark score in ms for a 1080p GPU+pose frame (lower is faster) */
  measuredFrameMs?: number;
}

export interface BeautyCapabilityDecision {
  tier: BeautyTier;
  canPhotoSkinWhitening: boolean;
  canPhotoBodyReshape: boolean;
  canLiveVideoSkinWhitening: boolean;
  canLiveVideoBodyReshape: boolean;
  maxLiveBeautyFps: number;
  recommendedMode: 'live-full' | 'live-skin-only' | 'photo-only-or-desktop-offload';
  reason: string;
}

/**
 * Evaluates device hardware & thermal headroom to determine which beauty features
 * (skin whitening/smoothing vs. body & leg slimming) can run safely on-device
 * without causing frame drops or thermal throttling.
 */
export function evaluateBeautyTier(profile: DeviceHardwareProfile): BeautyCapabilityDecision {
  const isDesktop = profile.platform === 'macos' || profile.platform === 'windows';
  const thermallyThrottled =
    profile.thermalState === 'serious' || profile.thermalState === 'critical';

  if (thermallyThrottled) {
    return {
      tier: 'T3_LIGHT',
      canPhotoSkinWhitening: true,
      canPhotoBodyReshape: true,
      canLiveVideoSkinWhitening: false,
      canLiveVideoBodyReshape: false,
      maxLiveBeautyFps: 0,
      recommendedMode: 'photo-only-or-desktop-offload',
      reason: '设备温度偏高，已自动关闭实时视频美颜美体以防掉帧，仅保留静态拍照处理或交由桌面导播端渲染。',
    };
  }

  // Benchmark override if available
  if (typeof profile.measuredFrameMs === 'number') {
    if (profile.measuredFrameMs <= 14 && profile.hasHardwareGpu) {
      return {
        tier: 'T1_FLAGSHIP',
        canPhotoSkinWhitening: true,
        canPhotoBodyReshape: true,
        canLiveVideoSkinWhitening: true,
        canLiveVideoBodyReshape: true,
        maxLiveBeautyFps: isDesktop ? 60 : 30,
        recommendedMode: 'live-full',
        reason: `实测单帧渲染 ${profile.measuredFrameMs.toFixed(1)}ms，支持静态高精度美体及实时美白/瘦身瘦腿。`,
      };
    }
    if (profile.measuredFrameMs <= 28 && profile.hasHardwareGpu) {
      return {
        tier: 'T2_MAINSTREAM',
        canPhotoSkinWhitening: true,
        canPhotoBodyReshape: true,
        canLiveVideoSkinWhitening: true,
        canLiveVideoBodyReshape: false,
        maxLiveBeautyFps: 30,
        recommendedMode: 'live-skin-only',
        reason: `实测单帧 ${profile.measuredFrameMs.toFixed(1)}ms，实时视频开启 GPU 美白磨皮，瘦身瘦腿仅在拍照或电脑导播端执行。`,
      };
    }
  }

  // Static hardware heuristic
  if (
    (isDesktop && profile.memoryGB >= 8 && profile.hasHardwareGpu) ||
    (profile.hasDedicatedNpuOrAppleSilicon && profile.memoryGB >= 6 && profile.cpuCores >= 6)
  ) {
    return {
      tier: 'T1_FLAGSHIP',
      canPhotoSkinWhitening: true,
      canPhotoBodyReshape: true,
      canLiveVideoSkinWhitening: true,
      canLiveVideoBodyReshape: true,
      maxLiveBeautyFps: isDesktop ? 60 : 30,
      recommendedMode: 'live-full',
      reason: isDesktop
        ? '桌面端 GPU 算力充足，支持多路实时皮肤美白与静态/实时瘦身瘦腿。'
        : '旗舰芯片（含 NPU/Neural Engine），支持拍照美体与 1080p30 实时美白及轻度瘦身瘦腿。',
    };
  }

  if (profile.hasHardwareGpu && profile.memoryGB >= 4 && profile.cpuCores >= 4) {
    return {
      tier: 'T2_MAINSTREAM',
      canPhotoSkinWhitening: true,
      canPhotoBodyReshape: true,
      canLiveVideoSkinWhitening: true,
      canLiveVideoBodyReshape: false,
      maxLiveBeautyFps: 30,
      recommendedMode: 'live-skin-only',
      reason: '主流性能档位：拍照支持完整美白与瘦身瘦腿；实时视频开启低开销 GPU 美白磨皮，避免实时形变过热。',
    };
  }

  return {
    tier: 'T3_LIGHT',
    canPhotoSkinWhitening: true,
    canPhotoBodyReshape: true,
    canLiveVideoSkinWhitening: false,
    canLiveVideoBodyReshape: false,
    maxLiveBeautyFps: 0,
    recommendedMode: 'photo-only-or-desktop-offload',
    reason: '轻量设备档位：为保证局域网低延迟推流稳定，仅在静态拍照后执行美白/瘦身瘦腿，或由桌面导播端处理。',
  };
}
