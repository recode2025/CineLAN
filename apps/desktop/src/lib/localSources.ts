import {
  DEFAULT_BEAUTY_SETTINGS,
  DEFAULT_CAMERA_CAPABILITIES,
  DEFAULT_CAMERA_SETTINGS,
  type CameraDeviceInfo,
} from '@cinelan/protocol';

export interface ActiveVideoFeed {
  device: CameraDeviceInfo;
  isLocalSynthetic: boolean;
  stream: MediaStream | null;
  videoEl: HTMLVideoElement | null;
  canvasEl: HTMLCanvasElement | null;
  dispose: () => void;
}

// Lucide "video-off" glyph (24x24 viewBox), reused so canvas and DOM slates match.
const VIDEO_OFF_PATHS = [
  'M10.66 6H14a2 2 0 0 1 2 2v2.5l5.248-3.062A.5.5 0 0 1 22 7.87v8.196',
  'M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2',
  'm2 2 20 20',
];

const SANS_FONT = '"IBM Plex Sans", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';

/** Same colour as the monitor well, so the 16:9 frame blends in (no letterbox bands). */
const SLATE_BG = '#08080a';

/**
 * Minimal standby slate: flat background, a small icon, one title and one quiet meta line.
 * Rendered once (0% idle CPU), and re-rendered once web fonts finish loading.
 */
function renderBroadcastStandbySlate(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  params: {
    slotBadge: string;
    name: string;
    lensLabel: string;
  }
): void {
  const s = h / 720; // design scale (layout authored at 1280x720)
  const cx = w / 2;
  const cy = h / 2;

  ctx.fillStyle = SLATE_BG;
  ctx.fillRect(0, 0, w, h);

  // Icon
  const iconSize = 60 * s;
  const iconY = cy - 70 * s;
  const iconScale = iconSize / 24;
  ctx.save();
  ctx.translate(cx - iconSize / 2, iconY - iconSize / 2);
  ctx.scale(iconScale, iconScale);
  ctx.strokeStyle = '#52525b';
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const d of VIDEO_OFF_PATHS) ctx.stroke(new Path2D(d));
  ctx.restore();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.fillStyle = '#b4b4bb';
  ctx.font = `500 ${46 * s}px ${SANS_FONT}`;
  ctx.fillText('无信号', cx, cy + 22 * s);

  ctx.fillStyle = '#71717a';
  ctx.font = `400 ${26 * s}px ${SANS_FONT}`;
  ctx.fillText(`${params.slotBadge} · 等待信号接入`, cx, cy + 82 * s);
}

/**
 * Creates a zero-overhead static broadcast standby slot (rendered ONCE, 0% CPU when idle).
 */
export function createSyntheticCinemaFeed(params: {
  id: string;
  name: string;
  model: string;
  accentHex: string;
  lensLabel: string;
  slotBadge?: string;
}): ActiveVideoFeed {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d', { alpha: false })!;

  const paintSlate = () =>
    renderBroadcastStandbySlate(ctx, canvas.width, canvas.height, {
      slotBadge: params.slotBadge ?? params.id.toUpperCase(),
      name: params.name,
      lensLabel: params.lensLabel,
    });
  paintSlate();
  // Repaint once the bundled UI font is available so canvas text matches the DOM.
  void document.fonts?.load(`500 30px "IBM Plex Sans"`).then(paintSlate).catch(() => {});

  const device: CameraDeviceInfo = {
    id: params.id,
    name: params.name,
    model: params.model,
    platform: 'macos',
    role: 'camera',
    sourceKind: 'test-pattern',
    tally: 'off',
    beautyTier: 'T1_FLAGSHIP',
    capabilities: { ...DEFAULT_CAMERA_CAPABILITIES, supportsAppleLog: true },
    settings: { ...DEFAULT_CAMERA_SETTINGS },
    beauty: { ...DEFAULT_BEAUTY_SETTINGS },
    telemetry: {
      batteryLevel: -1,
      isCharging: true,
      thermalState: 'nominal',
      freeStorageMB: 65536,
      rttMs: 0,
      clockOffsetMs: 0,
      fpsActual: 30,
      bitrateKbps: 0,
      droppedFrames: 0,
      audioLevelDb: -60,
    },
    isLocalRecording: false,
    connectedAt: Date.now(),
  };

  return {
    device,
    isLocalSynthetic: true,
    stream: null,
    videoEl: null,
    canvasEl: canvas,
    dispose: () => {},
  };
}

export function createVideoElementForStream(stream: MediaStream): HTMLVideoElement {
  const video = document.createElement('video');
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  void video.play().catch(() => {});
  return video;
}
