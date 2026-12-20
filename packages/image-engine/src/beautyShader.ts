import type { BeautySettings } from '@cinelan/protocol';

export interface RgbaFrame {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/**
 * Open-source GLSL ES 3.0 / WebGL fragment shader for real-time GPU skin whitening,
 * edge-preserving smoothing, and skin warmth balancing (1-3ms at 1080p).
 */
export const SKIN_BEAUTY_FRAGMENT_SHADER = /* glsl */ `
precision highp float;
uniform sampler2D uTexture;
uniform vec2 uTexelSize;
uniform float uWhitening;   // 0.0 .. 1.0
uniform float uSmoothing;   // 0.0 .. 1.0
uniform float uWarmth;      // -1.0 .. 1.0
varying vec2 vUv;

float skinMask(vec3 rgb) {
  // YCbCr soft skin likelihood mask
  float cb = -0.168736 * rgb.r - 0.331264 * rgb.g + 0.500000 * rgb.b + 0.5;
  float cr =  0.500000 * rgb.r - 0.418688 * rgb.g - 0.081312 * rgb.b + 0.5;
  float cbMask = smoothstep(0.28, 0.34, cb) * (1.0 - smoothstep(0.47, 0.53, cb));
  float crMask = smoothstep(0.51, 0.56, cr) * (1.0 - smoothstep(0.66, 0.72, cr));
  return clamp(cbMask * crMask, 0.0, 1.0);
}

void main() {
  vec4 center = texture2D(uTexture, vUv);
  vec3 color = center.rgb;
  float mask = skinMask(color);

  if (uSmoothing > 0.001 && mask > 0.01) {
    vec3 sum = color * 0.28;
    float weightSum = 0.28;
    vec2 offsets[8];
    offsets[0] = vec2(-1.5, -1.5);
    offsets[1] = vec2( 1.5, -1.5);
    offsets[2] = vec2(-1.5,  1.5);
    offsets[3] = vec2( 1.5,  1.5);
    offsets[4] = vec2( 0.0, -2.5);
    offsets[5] = vec2( 0.0,  2.5);
    offsets[6] = vec2(-2.5,  0.0);
    offsets[7] = vec2( 2.5,  0.0);

    for (int i = 0; i < 8; i++) {
      vec3 sampleRgb = texture2D(uTexture, vUv + offsets[i] * uTexelSize).rgb;
      float diff = length(sampleRgb - color);
      float rangeW = exp(-(diff * diff) / 0.018);
      sum += sampleRgb * rangeW;
      weightSum += rangeW;
    }
    vec3 smoothed = sum / weightSum;
    color = mix(color, smoothed, uSmoothing * mask * 0.75);
  }

  if (uWhitening > 0.001 && mask > 0.01) {
    // Log-like luminance lift preserving highlight roll-off
    float w = uWhitening * mask * 0.48;
    vec3 lifted = pow(color, vec3(1.0 - w * 0.55));
    lifted = mix(lifted, vec3(1.0), w * 0.14);
    color = mix(color, lifted, mask);
  }

  if (abs(uWarmth) > 0.001 && mask > 0.01) {
    color.r = clamp(color.r + uWarmth * 0.06 * mask, 0.0, 1.0);
    color.b = clamp(color.b - uWarmth * 0.06 * mask, 0.0, 1.0);
  }

  gl_FragColor = vec4(clamp(color, 0.0, 1.0), center.a);
}
`;

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Computes a soft skin probability weight [0..1] in YCbCr space.
 */
export function computeSkinProbability(r: number, g: number, b: number): number {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;

  const y = 0.299 * rn + 0.587 * gn + 0.114 * bn;
  const cb = -0.168736 * rn - 0.331264 * gn + 0.5 * bn + 0.5;
  const cr = 0.5 * rn - 0.418688 * gn - 0.081312 * bn + 0.5;

  // Reject near-black / clipped pure-white areas
  const lumMask = smoothstep(0.08, 0.18, y) * (1 - smoothstep(0.92, 0.99, y));
  const cbMask = smoothstep(0.27, 0.33, cb) * (1 - smoothstep(0.47, 0.53, cb));
  const crMask = smoothstep(0.51, 0.555, cr) * (1 - smoothstep(0.67, 0.73, cr));

  return Math.max(0, Math.min(1, lumMask * cbMask * crMask));
}

/**
 * CPU / OffscreenCanvas-compatible skin whitening, edge-preserving skin smoothing,
 * and warmth tone balance for static high-res photos (and WebWorker pipelines).
 */
export function applySkinBeautyToFrame(
  input: RgbaFrame,
  settings: Pick<BeautySettings, 'skinWhitening' | 'skinSmoothing' | 'warmth'>
): RgbaFrame {
  const { width, height, data } = input;
  const out = new Uint8ClampedArray(data);

  const whitening = Math.max(0, Math.min(100, settings.skinWhitening)) / 100;
  const smoothing = Math.max(0, Math.min(100, settings.skinSmoothing)) / 100;
  const warmth = Math.max(-50, Math.min(50, settings.warmth)) / 50;

  if (whitening <= 0.001 && smoothing <= 0.001 && Math.abs(warmth) <= 0.001) {
    return { width, height, data: out };
  }

  // Bilateral neighbor offsets (fast sparse 5-tap cross + diagonals)
  const offsets: ReadonlyArray<[number, number]> = [
    [-2, 0],
    [2, 0],
    [0, -2],
    [0, 2],
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ];

  const sigmaColorSq = 2 * 26 * 26;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r0 = data[idx];
      const g0 = data[idx + 1];
      const b0 = data[idx + 2];

      const mask = computeSkinProbability(r0, g0, b0);
      if (mask < 0.015) continue;

      let r = r0;
      let g = g0;
      let b = b0;

      // 1. Edge-preserving bilateral skin smoothing
      if (smoothing > 0.01) {
        let sumR = r0 * 2.0;
        let sumG = g0 * 2.0;
        let sumB = b0 * 2.0;
        let wSum = 2.0;

        for (let k = 0; k < offsets.length; k++) {
          const nx = Math.min(width - 1, Math.max(0, x + offsets[k][0]));
          const ny = Math.min(height - 1, Math.max(0, y + offsets[k][1]));
          const nIdx = (ny * width + nx) * 4;
          const nr = data[nIdx];
          const ng = data[nIdx + 1];
          const nb = data[nIdx + 2];

          const distSq = (nr - r0) ** 2 + (ng - g0) ** 2 + (nb - b0) ** 2;
          const weight = Math.exp(-distSq / sigmaColorSq);
          sumR += nr * weight;
          sumG += ng * weight;
          sumB += nb * weight;
          wSum += weight;
        }

        const mixAmt = smoothing * mask * 0.78;
        r = r * (1 - mixAmt) + (sumR / wSum) * mixAmt;
        g = g * (1 - mixAmt) + (sumG / wSum) * mixAmt;
        b = b * (1 - mixAmt) + (sumB / wSum) * mixAmt;
      }

      // 2. Skin surface whitening (gentle gamma lift + highlight preservation + slight cool clarity)
      if (whitening > 0.01) {
        const w = whitening * mask;
        const gamma = 1 - w * 0.34;
        const lr = Math.pow(r / 255, gamma) * 255;
        const lg = Math.pow(g / 255, gamma) * 255;
        const lb = Math.pow(b / 255, gamma) * 255;

        const blend = w * 0.85;
        r = r * (1 - blend) + lr * blend + w * 4;
        g = g * (1 - blend) + lg * blend + w * 5;
        b = b * (1 - blend) + lb * blend + w * 7;
      }

      // 3. Subtle warmth shift
      if (Math.abs(warmth) > 0.01) {
        r += warmth * 14 * mask;
        b -= warmth * 14 * mask;
      }

      out[idx] = clampByte(r);
      out[idx + 1] = clampByte(g);
      out[idx + 2] = clampByte(b);
    }
  }

  return { width, height, data: out };
}
