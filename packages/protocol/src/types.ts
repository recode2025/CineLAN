export type DeviceRole = 'camera' | 'director' | 'hybrid';

export type DevicePlatform = 'ios' | 'android' | 'macos' | 'windows' | 'web';

export type VideoSourceKind = 'camera' | 'screen' | 'test-pattern';

export type TallyState = 'off' | 'preview' | 'program';

/**
 * Three core multi-device recording modes in CineLAN:
 * 1. switch-pgm: Live director camera switching -> single program video + EDL cut list
 * 2. multi-iso: Synchronized multi-device simultaneous recording -> separate full-quality ISO files
 * 3. multiview-composite: Blackmagic-style PiP / Split-screen / Quad composite into one video
 */
export type RecordingMode = 'switch-pgm' | 'multi-iso' | 'multiview-composite';

export type CompositeLayoutPreset =
  | 'single'
  | 'pip-br'
  | 'pip-bl'
  | 'pip-tr'
  | 'pip-tl'
  | 'split-h'
  | 'split-v'
  | 'triple'
  | 'quad';

export type TransitionType = 'cut' | 'dissolve';

export type CameraLens = 'ultra-wide' | 'wide' | 'telephoto' | 'front';

export type CameraHardwareLevel =
  | 'legacy'
  | 'limited'
  | 'full'
  | 'level3'
  | 'avfoundation-pro'
  | 'web-standard';

export type ColorProfile = 'rec709' | 'hdr10' | 'apple-log';

export type ThermalState = 'nominal' | 'fair' | 'serious' | 'critical';

export type BeautyTier = 'T1_FLAGSHIP' | 'T2_MAINSTREAM' | 'T3_LIGHT';

export type VideoFitMode = 'cover' | 'contain' | 'blur-fill';

export type VideoRotationDeg = 0 | 90 | 180 | 270;

export type VideoOrientation = 'landscape' | 'portrait';

export type MasterOutputProfileId =
  | '1080p30-landscape'
  | '1080p60-landscape'
  | '1080p120-landscape'
  | '1080p30-portrait'
  | '4k30-landscape';

export interface MasterOutputProfile {
  id: MasterOutputProfileId;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
  fps: number;
  orientation: VideoOrientation;
  /** Standard 180-degree cinema shutter denominator (fps * 2) */
  recommendedShutterDenominator: number;
  bitrateKbps: number;
}

export const MASTER_OUTPUT_PROFILES: MasterOutputProfile[] = [
  {
    id: '1080p30-landscape',
    label: '1080p30 横屏 (16:9)',
    shortLabel: '1080p30 横',
    width: 1920,
    height: 1080,
    fps: 30,
    orientation: 'landscape',
    recommendedShutterDenominator: 60,
    bitrateKbps: 6000,
  },
  {
    id: '1080p60-landscape',
    label: '1080p60 横屏 (16:9)',
    shortLabel: '1080p60 横',
    width: 1920,
    height: 1080,
    fps: 60,
    orientation: 'landscape',
    recommendedShutterDenominator: 120,
    bitrateKbps: 9000,
  },
  {
    id: '1080p120-landscape',
    label: '1080p120 横屏 (需旗舰/高刷)',
    shortLabel: '1080p120 横',
    width: 1920,
    height: 1080,
    fps: 120,
    orientation: 'landscape',
    recommendedShutterDenominator: 240,
    bitrateKbps: 16000,
  },
  {
    id: '1080p30-portrait',
    label: '1080p30 竖屏 (9:16)',
    shortLabel: '1080p30 竖',
    width: 1080,
    height: 1920,
    fps: 30,
    orientation: 'portrait',
    recommendedShutterDenominator: 60,
    bitrateKbps: 6000,
  },
  {
    id: '4k30-landscape',
    label: '4K30 横屏 (16:9)',
    shortLabel: '4K30 横',
    width: 3840,
    height: 2160,
    fps: 30,
    orientation: 'landscape',
    recommendedShutterDenominator: 60,
    bitrateKbps: 16000,
  },
];

export interface ResolutionOption {
  width: number;
  height: number;
  label: string;
}

export interface CameraCapabilities {
  hardwareLevel: CameraHardwareLevel;
  lenses: CameraLens[];
  isoRange: [number, number];
  /** Shutter denominator range, e.g. [24, 8000] represents 1/24s .. 1/8000s */
  shutterRange: [number, number];
  zoomRange: [number, number];
  fpsOptions: number[];
  resolutions: ResolutionOption[];
  supportsManualExposure: boolean;
  supportsManualFocus: boolean;
  supportsManualWhiteBalance: boolean;
  supportsTorch: boolean;
  supportsAppleLog: boolean;
  supportsProRes: boolean;
  supportsZslPhoto: boolean;
  /**
   * iPhone-Camera-style display zoom presets that map to real physical lenses on a
   * virtual multi-camera device, e.g. [0.5, 1, 2, 4] (0.5 = ultra-wide, 1 = main, 4 = telephoto).
   */
  zoomPresets?: number[];
  /** Whether a front-facing camera exists for the flip button */
  hasFrontCamera?: boolean;
}

export interface CameraSettings {
  lens: CameraLens;
  autoExposure: boolean;
  iso: number;
  /** Denominator, e.g. 50 means 1/50s (180-degree shutter at 25fps) */
  shutterDenominator: number;
  autoFocus: boolean;
  /** Normalized manual focus distance 0.0 (near) .. 1.0 (infinity) */
  focusDistance: number;
  autoWhiteBalance: boolean;
  whiteBalanceKelvin: number;
  zoom: number;
  fps: number;
  resolution: ResolutionOption;
  torch: boolean;
  stabilization: 'off' | 'standard' | 'cinematic';
  colorProfile: ColorProfile;
  /** How this camera feed fits into the master canvas (never stretches!) */
  fitMode: VideoFitMode;
  /** Manual pixel rotation normalization (0 / 90 / 180 / 270 deg) */
  rotation: VideoRotationDeg;
  /** Horizontal mirror flip for program/recording normalization */
  mirrored: boolean;
  /** Preview stream target bitrate in kbps (adaptive for LAN / Hotspot) */
  bitrateKbps: number;
}

export interface BeautySettings {
  enabled: boolean;
  /** 0..100 skin brightening / whitening */
  skinWhitening: number;
  /** 0..100 edge-preserving skin smoothing */
  skinSmoothing: number;
  /** -50..50 skin tone warmth adjustment */
  warmth: number;
  /** 0..100 waist / torso slimming (mesh warp) */
  bodySlim: number;
  /** 0..100 leg slimming (horizontal taper) */
  legSlim: number;
  /** 0..100 leg lengthening (vertical stretch with background protection) */
  legLengthen: number;
  /** Apply on static captured photos (available on all tiers) */
  applyToPhoto: boolean;
  /** Apply on live video frames (gated by BeautyTier) */
  applyToVideo: boolean;
}

export interface DeviceTelemetry {
  batteryLevel: number; // 0..100, -1 if desktop AC
  isCharging: boolean;
  thermalState: ThermalState;
  freeStorageMB: number;
  rttMs: number;
  clockOffsetMs: number;
  fpsActual: number;
  bitrateKbps: number;
  droppedFrames: number;
  audioLevelDb: number; // -60..0
}

export interface CameraDeviceInfo {
  id: string;
  name: string;
  model: string;
  platform: DevicePlatform;
  role: DeviceRole;
  sourceKind: VideoSourceKind;
  tally: TallyState;
  beautyTier: BeautyTier;
  capabilities: CameraCapabilities;
  settings: CameraSettings;
  beauty: BeautySettings;
  telemetry: DeviceTelemetry;
  isLocalRecording: boolean;
  connectedAt: number;
}

export interface CompositeConfig {
  preset: CompositeLayoutPreset;
  /** Ordered slot device IDs: slot 0 = primary/main, slot 1..3 = secondary/PiP */
  slotDeviceIds: string[];
  /** PiP window width ratio relative to canvas width (0.15..0.5) */
  pipScale: number;
  /** Optional custom normalized PiP top-left X (0..1) for drag-positioning */
  pipX?: number;
  /** Optional custom normalized PiP top-left Y (0..1) for drag-positioning */
  pipY?: number;
  /** Corner radius in px for PiP / split frames */
  borderRadius: number;
  /** Show camera label + timecode overlay on composite output */
  showOverlay: boolean;
}

export interface AudioChannelState {
  deviceId: string;
  /** Linear gain 0.0 .. 1.5 (1.0 = 0 dB) */
  gain: number;
  muted: boolean;
  /** Audio-Follow-Video: auto-unmute on PGM, auto-mute when off-air */
  afv: boolean;
  /** Measured peak level in dBFS (-60 .. 0) */
  levelDb: number;
}

export interface PhotoRecord {
  id: string;
  deviceId: string;
  deviceName: string;
  timestampMs: number;
  width: number;
  height: number;
  filePath?: string;
  dataUrl: string;
  beautyApplied: BeautySettings;
}

export const DEFAULT_CAMERA_CAPABILITIES: CameraCapabilities = {
  hardwareLevel: 'full',
  lenses: ['ultra-wide', 'wide', 'telephoto', 'front'],
  isoRange: [50, 3200],
  shutterRange: [24, 4000],
  zoomRange: [0.5, 10],
  fpsOptions: [24, 30, 60],
  resolutions: [
    { width: 1280, height: 720, label: '720p HD' },
    { width: 1920, height: 1080, label: '1080p FHD' },
    { width: 3840, height: 2160, label: '4K UHD' },
  ],
  supportsManualExposure: true,
  supportsManualFocus: true,
  supportsManualWhiteBalance: true,
  supportsTorch: true,
  supportsAppleLog: false,
  supportsProRes: false,
  supportsZslPhoto: true,
};

export const DEFAULT_CAMERA_SETTINGS: CameraSettings = {
  lens: 'wide',
  autoExposure: true,
  iso: 200,
  shutterDenominator: 60,
  autoFocus: true,
  focusDistance: 0.5,
  autoWhiteBalance: true,
  whiteBalanceKelvin: 5600,
  zoom: 1.0,
  fps: 30,
  resolution: { width: 1920, height: 1080, label: '1080p FHD' },
  torch: false,
  stabilization: 'standard',
  colorProfile: 'rec709',
  fitMode: 'cover',
  rotation: 0,
  mirrored: false,
  bitrateKbps: 4500,
};

export const DEFAULT_BEAUTY_SETTINGS: BeautySettings = {
  enabled: false,
  skinWhitening: 28,
  skinSmoothing: 25,
  warmth: 4,
  bodySlim: 0,
  legSlim: 0,
  legLengthen: 0,
  applyToPhoto: true,
  applyToVideo: false,
};
