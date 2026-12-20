import type { BeautySettings } from '@cinelan/protocol';
import type { RgbaFrame } from './beautyShader.js';

export interface NormalizedPoint {
  x: number; // 0..1
  y: number; // 0..1
}

/**
 * Key portrait body landmarks compatible with MediaPipe Pose (33-point normalized coords)
 * or manual/default portrait anchors when no Pose model is loaded.
 */
export interface BodyLandmarks {
  centerX: number;
  waistY: number;
  hipY: number;
  kneeY: number;
  ankleY: number;
  /** Normalized half-width of waist/torso region (0.08..0.35) */
  torsoHalfWidth: number;
  /** Normalized half-width of leg region (0.08..0.35) */
  legHalfWidth: number;
}

export function createDefaultPortraitLandmarks(): BodyLandmarks {
  return {
    centerX: 0.5,
    waistY: 0.48,
    hipY: 0.58,
    kneeY: 0.76,
    ankleY: 0.92,
    torsoHalfWidth: 0.22,
    legHalfWidth: 0.2,
  };
}

/**
 * Converts MediaPipe Pose 33-landmark array into CineLAN BodyLandmarks.
 * MediaPipe indices: 11/12 shoulders, 23/24 hips, 25/26 knees, 27/28 ankles.
 */
export function landmarksFromMediaPipePose(
  pose: ReadonlyArray<{ x: number; y: number; visibility?: number }>
): BodyLandmarks {
  if (pose.length < 29) {
    return createDefaultPortraitLandmarks();
  }
  const lShoulder = pose[11];
  const rShoulder = pose[12];
  const lHip = pose[23];
  const rHip = pose[24];
  const lKnee = pose[25];
  const rKnee = pose[26];
  const lAnkle = pose[27];
  const rAnkle = pose[28];

  const shoulderY = (lShoulder.y + rShoulder.y) / 2;
  const hipY = (lHip.y + rHip.y) / 2;
  const waistY = shoulderY + (hipY - shoulderY) * 0.65;
  const kneeY = (lKnee.y + rKnee.y) / 2;
  const ankleY = (lAnkle.y + rAnkle.y) / 2;
  const centerX = (lHip.x + rHip.x + lShoulder.x + rShoulder.x) / 4;

  const hipWidth = Math.abs(lHip.x - rHip.x);
  const torsoHalfWidth = Math.max(0.12, Math.min(0.35, hipWidth * 1.15));
  const legHalfWidth = Math.max(0.1, Math.min(0.32, hipWidth * 1.05));

  return {
    centerX: Math.max(0.15, Math.min(0.85, centerX)),
    waistY: Math.max(0.2, Math.min(0.75, waistY)),
    hipY: Math.max(0.3, Math.min(0.82, hipY)),
    kneeY: Math.max(0.45, Math.min(0.92, kneeY)),
    ankleY: Math.max(0.55, Math.min(0.98, ankleY)),
    torsoHalfWidth,
    legHalfWidth,
  };
}

function sampleBilinear(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  sx: number,
  sy: number,
  out: Uint8ClampedArray,
  outIdx: number
): void {
  const cx = Math.max(0, Math.min(width - 1.001, sx));
  const cy = Math.max(0, Math.min(height - 1.001, sy));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;

  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  out[outIdx] = Math.round(data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11);
  out[outIdx + 1] = Math.round(
    data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11
  );
  out[outIdx + 2] = Math.round(
    data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11
  );
  out[outIdx + 3] = Math.round(
    data[i00 + 3] * w00 + data[i10 + 3] * w10 + data[i01 + 3] * w01 + data[i11 + 3] * w11
  );
}

/**
 * Applies smooth inverse-mapped body slimming (waist pinch), leg slimming (horizontal taper),
 * and leg lengthening (gentle vertical stretch) with edge-pinning background protection.
 */
export function applyBodyReshapeToFrame(
  input: RgbaFrame,
  settings: Pick<BeautySettings, 'bodySlim' | 'legSlim' | 'legLengthen'>,
  landmarks: BodyLandmarks = createDefaultPortraitLandmarks()
): RgbaFrame {
  const bodySlim = Math.max(0, Math.min(100, settings.bodySlim)) / 100;
  const legSlim = Math.max(0, Math.min(100, settings.legSlim)) / 100;
  const legLengthen = Math.max(0, Math.min(100, settings.legLengthen)) / 100;

  if (bodySlim <= 0.001 && legSlim <= 0.001 && legLengthen <= 0.001) {
    return {
      width: input.width,
      height: input.height,
      data: new Uint8ClampedArray(input.data),
    };
  }

  const { width, height, data } = input;
  const out = new Uint8ClampedArray(data.length);

  const waistSigmaY = Math.max(0.06, (landmarks.hipY - landmarks.waistY) * 1.25);
  const legCenterY = (landmarks.hipY + landmarks.ankleY) * 0.5;
  const legSigmaY = Math.max(0.08, (landmarks.ankleY - landmarks.hipY) * 0.55);

  for (let y = 0; y < height; y++) {
    const ny = y / height;

    // Vertical stretch factor for leg lengthening (compress source y below hip -> elongates legs)
    let srcNy = ny;
    if (legLengthen > 0.001 && ny > landmarks.hipY) {
      const span = Math.max(0.05, 1 - landmarks.hipY);
      const t = (ny - landmarks.hipY) / span; // 0..1
      // Smooth curve anchored at hipY and bottom edge (prevents cropping artifacts)
      const stretch = legLengthen * 0.14;
      srcNy = landmarks.hipY + span * (t - stretch * t * (1 - t));
    }

    const waistWeightY = Math.exp(-((ny - landmarks.waistY) ** 2) / (2 * waistSigmaY ** 2));
    const legWeightY =
      ny >= landmarks.hipY - 0.04
        ? Math.exp(-((ny - legCenterY) ** 2) / (2 * legSigmaY ** 2))
        : 0;

    for (let x = 0; x < width; x++) {
      const nx = x / width;
      const dx = nx - landmarks.centerX;

      // Edge-pinning guard keeps outer frame borders straight to protect background lines
      const edgeGuard = Math.min(1, Math.min(nx, 1 - nx) * 8);

      let srcNx = nx;

      // 1. Body / waist slimming: pull source samples slightly outward -> visual inward pinch
      if (bodySlim > 0.001 && waistWeightY > 0.01) {
        const horizFalloff = Math.exp(-(dx * dx) / (2 * landmarks.torsoHalfWidth ** 2));
        const pinch = bodySlim * 0.22 * waistWeightY * horizFalloff * edgeGuard;
        srcNx += dx * pinch;
      }

      // 2. Leg slimming: horizontal inward taper across thigh -> calf region
      if (legSlim > 0.001 && legWeightY > 0.01) {
        const horizFalloff = Math.exp(-(dx * dx) / (2 * landmarks.legHalfWidth ** 2));
        const taper = legSlim * 0.2 * legWeightY * horizFalloff * edgeGuard;
        srcNx += dx * taper;
      }

      const outIdx = (y * width + x) * 4;
      sampleBilinear(data, width, height, srcNx * width, srcNy * height, out, outIdx);
    }
  }

  return { width, height, data: out };
}
