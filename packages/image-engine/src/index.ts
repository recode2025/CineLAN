import type { BeautySettings } from '@cinelan/protocol';
import { applySkinBeautyToFrame, type RgbaFrame } from './beautyShader.js';
import { applyBodyReshapeToFrame, type BodyLandmarks } from './bodyWarp.js';

export * from './beautyShader.js';
export * from './bodyWarp.js';
export * from './compositor.js';

/**
 * Full static photo enhancement pipeline:
 *   1. Body & leg slimming / leg lengthening (inverse-mapped mesh warp with edge protection)
 *   2. Skin surface whitening, bilateral smoothing, and warmth tuning
 */
export function processPortraitPhoto(
  input: RgbaFrame,
  settings: BeautySettings,
  landmarks?: BodyLandmarks
): RgbaFrame {
  if (!settings.enabled) {
    return {
      width: input.width,
      height: input.height,
      data: new Uint8ClampedArray(input.data),
    };
  }
  const reshaped = applyBodyReshapeToFrame(input, settings, landmarks);
  return applySkinBeautyToFrame(reshaped, settings);
}
