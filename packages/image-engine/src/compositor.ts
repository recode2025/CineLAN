import type {
  CompositeLayoutPreset,
  VideoFitMode,
  VideoOrientation,
  VideoRotationDeg,
} from '@cinelan/protocol';
import { formatSmpteTimecode } from '@cinelan/protocol';

export interface LayoutSlotRect {
  slotIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  borderRadius: number;
  zIndex: number;
  isPip: boolean;
}

export interface CropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * Computes aspect-preserving center-cover source crop rectangle.
 */
export function computeCoverCrop(
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number
): CropRect {
  if (srcWidth <= 0 || srcHeight <= 0 || dstWidth <= 0 || dstHeight <= 0) {
    return { sx: 0, sy: 0, sw: Math.max(1, srcWidth), sh: Math.max(1, srcHeight) };
  }
  const srcRatio = srcWidth / srcHeight;
  const dstRatio = dstWidth / dstHeight;

  if (srcRatio > dstRatio) {
    const sw = srcHeight * dstRatio;
    return {
      sx: (srcWidth - sw) / 2,
      sy: 0,
      sw,
      sh: srcHeight,
    };
  }
  const sh = srcWidth / dstRatio;
  return {
    sx: 0,
    sy: (srcHeight - sh) / 2,
    sw: srcWidth,
    sh,
  };
}

export interface DestRect {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

/**
 * Computes aspect-preserving letterbox/pillarbox destination rectangle inside a slot.
 */
export function computeContainRect(
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number
): DestRect {
  if (srcWidth <= 0 || srcHeight <= 0 || dstWidth <= 0 || dstHeight <= 0) {
    return { dx: 0, dy: 0, dw: dstWidth, dh: dstHeight };
  }
  const srcRatio = srcWidth / srcHeight;
  const dstRatio = dstWidth / dstHeight;
  if (srcRatio > dstRatio) {
    const dw = dstWidth;
    const dh = dstWidth / srcRatio;
    return { dx: 0, dy: (dstHeight - dh) / 2, dw, dh };
  }
  const dh = dstHeight;
  const dw = dstHeight * srcRatio;
  return { dx: (dstWidth - dw) / 2, dy: 0, dw, dh };
}

/**
 * Returns true if the source orientation (after manual rotation) mismatches the master canvas.
 */
export function hasOrientationMismatch(
  srcWidth: number,
  srcHeight: number,
  rotation: VideoRotationDeg,
  targetOrientation: VideoOrientation
): boolean {
  if (srcWidth <= 0 || srcHeight <= 0) return false;
  const rotated90 = rotation === 90 || rotation === 270;
  const effW = rotated90 ? srcHeight : srcWidth;
  const effH = rotated90 ? srcWidth : srcHeight;
  if (effW === effH) return false;
  const actual: VideoOrientation = effW > effH ? 'landscape' : 'portrait';
  return actual !== targetOrientation;
}

/**
 * Computes pixel rectangles for Mode 1 (single) and Mode 3 (Blackmagic-style PiP,
 * Split-H, Split-V, Triple, Quad multi-screen compositing).
 */
export function computeLayoutSlots(
  preset: CompositeLayoutPreset,
  canvasWidth: number,
  canvasHeight: number,
  options?: {
    pipScale?: number;
    pipX?: number;
    pipY?: number;
    borderRadius?: number;
    gap?: number;
  }
): LayoutSlotRect[] {
  const pipScale = Math.max(0.16, Math.min(0.45, options?.pipScale ?? 0.28));
  const borderRadius = Math.max(0, options?.borderRadius ?? 14);
  const gap = Math.max(0, options?.gap ?? 8);

  if (preset === 'single') {
    return [
      {
        slotIndex: 0,
        x: 0,
        y: 0,
        width: canvasWidth,
        height: canvasHeight,
        borderRadius: 0,
        zIndex: 0,
        isPip: false,
      },
    ];
  }

  if (preset.startsWith('pip-')) {
    const margin = Math.round(canvasWidth * 0.025);
    const pipW = Math.round(canvasWidth * pipScale);
    const pipH = Math.round(canvasHeight * pipScale);
    const defaultX =
      preset === 'pip-bl' || preset === 'pip-tl' ? margin : canvasWidth - pipW - margin;
    const defaultY =
      preset === 'pip-tl' || preset === 'pip-tr' ? margin : canvasHeight - pipH - margin;
    const x =
      typeof options?.pipX === 'number'
        ? Math.round(Math.max(0, Math.min(1, options.pipX)) * Math.max(0, canvasWidth - pipW))
        : defaultX;
    const y =
      typeof options?.pipY === 'number'
        ? Math.round(Math.max(0, Math.min(1, options.pipY)) * Math.max(0, canvasHeight - pipH))
        : defaultY;

    return [
      {
        slotIndex: 0,
        x: 0,
        y: 0,
        width: canvasWidth,
        height: canvasHeight,
        borderRadius: 0,
        zIndex: 0,
        isPip: false,
      },
      {
        slotIndex: 1,
        x,
        y,
        width: pipW,
        height: pipH,
        borderRadius,
        zIndex: 1,
        isPip: true,
      },
    ];
  }

  if (preset === 'split-h') {
    const cellW = Math.floor((canvasWidth - gap) / 2);
    return [
      {
        slotIndex: 0,
        x: 0,
        y: 0,
        width: cellW,
        height: canvasHeight,
        borderRadius: 0,
        zIndex: 0,
        isPip: false,
      },
      {
        slotIndex: 1,
        x: cellW + gap,
        y: 0,
        width: canvasWidth - cellW - gap,
        height: canvasHeight,
        borderRadius: 0,
        zIndex: 0,
        isPip: false,
      },
    ];
  }

  if (preset === 'split-v') {
    const cellH = Math.floor((canvasHeight - gap) / 2);
    return [
      {
        slotIndex: 0,
        x: 0,
        y: 0,
        width: canvasWidth,
        height: cellH,
        borderRadius: 0,
        zIndex: 0,
        isPip: false,
      },
      {
        slotIndex: 1,
        x: 0,
        y: cellH + gap,
        width: canvasWidth,
        height: canvasHeight - cellH - gap,
        borderRadius: 0,
        zIndex: 0,
        isPip: false,
      },
    ];
  }

  if (preset === 'triple') {
    const leftW = Math.floor(canvasWidth * 0.65) - Math.floor(gap / 2);
    const rightW = canvasWidth - leftW - gap;
    const rightH = Math.floor((canvasHeight - gap) / 2);
    return [
      {
        slotIndex: 0,
        x: 0,
        y: 0,
        width: leftW,
        height: canvasHeight,
        borderRadius: 0,
        zIndex: 0,
        isPip: false,
      },
      {
        slotIndex: 1,
        x: leftW + gap,
        y: 0,
        width: rightW,
        height: rightH,
        borderRadius: 0,
        zIndex: 0,
        isPip: false,
      },
      {
        slotIndex: 2,
        x: leftW + gap,
        y: rightH + gap,
        width: rightW,
        height: canvasHeight - rightH - gap,
        borderRadius: 0,
        zIndex: 0,
        isPip: false,
      },
    ];
  }

  // quad (2x2)
  const cellW = Math.floor((canvasWidth - gap) / 2);
  const cellH = Math.floor((canvasHeight - gap) / 2);
  return [
    { slotIndex: 0, x: 0, y: 0, width: cellW, height: cellH, borderRadius: 0, zIndex: 0, isPip: false },
    {
      slotIndex: 1,
      x: cellW + gap,
      y: 0,
      width: canvasWidth - cellW - gap,
      height: cellH,
      borderRadius: 0,
      zIndex: 0,
      isPip: false,
    },
    {
      slotIndex: 2,
      x: 0,
      y: cellH + gap,
      width: cellW,
      height: canvasHeight - cellH - gap,
      borderRadius: 0,
      zIndex: 0,
      isPip: false,
    },
    {
      slotIndex: 3,
      x: cellW + gap,
      y: cellH + gap,
      width: canvasWidth - cellW - gap,
      height: canvasHeight - cellH - gap,
      borderRadius: 0,
      zIndex: 0,
      isPip: false,
    },
  ];
}

export interface CompositorSource {
  id: string;
  label: string;
  element: CanvasImageSource;
  width: number;
  height: number;
  filterCss?: string;
  fitMode?: VideoFitMode;
  rotation?: VideoRotationDeg;
  mirrored?: boolean;
}

const OVERLAY_SANS = '"IBM Plex Sans", -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
const OVERLAY_MONO = '"IBM Plex Mono", "SF Mono", Menlo, Consolas, monospace';

function drawNormalizedSource(
  ctx: CanvasRenderingContext2D,
  src: CompositorSource,
  slot: LayoutSlotRect,
  alpha = 1
): void {
  const rotation = src.rotation ?? 0;
  const fitMode = src.fitMode ?? 'cover';
  const mirrored = src.mirrored ?? false;
  const rotated90 = rotation === 90 || rotation === 270;
  const effW = rotated90 ? src.height : src.width;
  const effH = rotated90 ? src.width : src.height;
  const cx = slot.x + slot.width / 2;
  const cy = slot.y + slot.height / 2;
  const baseFilter = src.filterCss && src.filterCss !== 'none' ? src.filterCss : '';

  const drawTransformed = (dw: number, dh: number, extraFilter = '', dx = 0, dy = 0) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    const combinedFilter = [baseFilter, extraFilter].filter(Boolean).join(' ') || 'none';
    ctx.filter = combinedFilter;
    ctx.translate(cx + dx, cy + dy);
    if (rotation !== 0) {
      ctx.rotate((rotation * Math.PI) / 180);
    }
    if (mirrored) {
      ctx.scale(-1, 1);
    }
    const drawW = rotated90 ? dh : dw;
    const drawH = rotated90 ? dw : dh;
    ctx.drawImage(src.element, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  };

  if (fitMode === 'cover') {
    const scale = Math.max(slot.width / effW, slot.height / effH);
    drawTransformed(effW * scale, effH * scale);
    return;
  }

  if (fitMode === 'blur-fill') {
    // 1. Blurred cover background fills letterbox/pillarbox area cleanly
    const bgScale = Math.max(slot.width / effW, slot.height / effH) * 1.06;
    drawTransformed(effW * bgScale, effH * bgScale, 'blur(18px) brightness(0.55)');
  }

  // 2. Foreground exact aspect-preserving contain fit
  const contain = computeContainRect(effW, effH, slot.width, slot.height);
  const offsetX = contain.dx + contain.dw / 2 - slot.width / 2;
  const offsetY = contain.dy + contain.dh / 2 - slot.height / 2;
  drawTransformed(contain.dw, contain.dh, '', offsetX, offsetY);
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Renders one composite frame onto a 2D canvas context with hardware-accelerated drawImage,
 * optional dissolve crossfade for Mode 1 switching, and Blackmagic-style PiP/Multi-View HUD.
 */
export function renderCompositeFrame(params: {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  preset: CompositeLayoutPreset;
  sources: Array<CompositorSource | null>;
  pipScale?: number;
  pipX?: number;
  pipY?: number;
  borderRadius?: number;
  showOverlay?: boolean;
  recordingElapsedMs?: number;
  isRecording?: boolean;
  fps?: number;
  dissolveFrom?: CompositorSource | null;
  dissolveAlpha?: number;
}): void {
  const {
    ctx,
    width,
    height,
    preset,
    sources,
    pipScale,
    pipX,
    pipY,
    borderRadius,
    showOverlay = false,
    recordingElapsedMs = 0,
    isRecording = false,
    fps = 30,
    dissolveFrom = null,
    dissolveAlpha = 1,
  } = params;

  ctx.save();
  ctx.fillStyle = '#08080a';
  ctx.fillRect(0, 0, width, height);

  const slots = computeLayoutSlots(preset, width, height, { pipScale, pipX, pipY, borderRadius });

  for (const slot of slots) {
    const src = sources[slot.slotIndex] ?? null;

    ctx.save();
    if (slot.borderRadius > 0) {
      drawRoundedRectPath(ctx, slot.x, slot.y, slot.width, slot.height, slot.borderRadius);
      ctx.clip();
    }

    if (src && src.width > 0 && src.height > 0) {
      // Optional dissolve blend when switching in single-camera PGM mode
      if (slot.slotIndex === 0 && dissolveFrom && dissolveAlpha < 1 && dissolveFrom.width > 0) {
        drawNormalizedSource(ctx, dissolveFrom, slot, 1);
        drawNormalizedSource(ctx, src, slot, Math.max(0, Math.min(1, dissolveAlpha)));
      } else {
        drawNormalizedSource(ctx, src, slot, 1);
      }
    } else {
      // Empty slot: slightly raised panel with a quiet label
      ctx.fillStyle = '#08080a';
      ctx.fillRect(slot.x, slot.y, slot.width, slot.height);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
      ctx.lineWidth = Math.max(1, Math.round(height / 540));
      ctx.strokeRect(slot.x + 0.5, slot.y + 0.5, slot.width - 1, slot.height - 1);
      ctx.fillStyle = '#71717a';
      ctx.font = `500 ${Math.max(14, Math.round(Math.max(slot.height * 0.07, height * 0.045)))}px ${OVERLAY_SANS}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`画位 ${slot.slotIndex + 1} · 无信号`, slot.x + slot.width / 2, slot.y + slot.height / 2);
    }

    if (showOverlay && src) {
      // UMD-style source label, scaled to the slot
      const tagH = Math.max(22, Math.round(Math.max(slot.height * 0.075, height * 0.05)));
      const margin = Math.max(8, Math.round(slot.height * 0.035));
      const padX = Math.round(tagH * 0.45);
      ctx.font = `500 ${Math.round(tagH * 0.5)}px ${OVERLAY_SANS}`;
      const text = src.label.slice(0, 28);
      const tagW = Math.min(slot.width - margin * 2, ctx.measureText(text).width + padX * 2);
      const tagX = slot.x + margin;
      const tagY = slot.y + slot.height - margin - tagH;
      drawRoundedRectPath(ctx, tagX, tagY, tagW, tagH, Math.round(tagH * 0.16));
      ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
      ctx.fill();
      ctx.fillStyle = '#e4e4e7';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, tagX + padX, tagY + tagH / 2 + 1, tagW - padX * 2);
    }
    ctx.restore();

    if (slot.isPip) {
      ctx.save();
      drawRoundedRectPath(ctx, slot.x, slot.y, slot.width, slot.height, slot.borderRadius);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    }
  }

  if (showOverlay) {
    const tc = formatSmpteTimecode(recordingElapsedMs, fps);
    const fontSize = Math.max(13, Math.round(height * 0.036));
    const boxH = Math.round(fontSize * 1.8);
    const margin = Math.max(8, Math.round(height * 0.03));
    const padX = Math.round(fontSize * 0.7);
    ctx.font = `500 ${fontSize}px ${OVERLAY_MONO}`;
    const dotR = isRecording ? Math.round(fontSize * 0.3) : 0;
    const dotGap = isRecording ? Math.round(fontSize * 0.6) : 0;
    const boxW = Math.round(ctx.measureText(tc).width + padX * 2 + dotR * 2 + dotGap);
    const boxX = width - margin - boxW;
    drawRoundedRectPath(ctx, boxX, margin, boxW, boxH, Math.round(boxH * 0.16));
    ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
    ctx.fill();
    if (isRecording) {
      ctx.fillStyle = '#e5484d';
      ctx.beginPath();
      ctx.arc(boxX + padX + dotR, margin + boxH / 2, dotR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = isRecording ? '#ffb3b5' : '#e4e4e7';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(tc, width - margin - padX, margin + boxH / 2 + 1);
  }

  ctx.restore();
}
