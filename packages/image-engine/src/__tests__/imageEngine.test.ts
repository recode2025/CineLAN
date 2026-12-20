import { describe, expect, it } from 'vitest';
import { DEFAULT_BEAUTY_SETTINGS } from '@cinelan/protocol';
import {
  applyBodyReshapeToFrame,
  applySkinBeautyToFrame,
  computeContainRect,
  computeCoverCrop,
  computeLayoutSlots,
  computeSkinProbability,
  hasOrientationMismatch,
  processPortraitPhoto,
} from '../index.js';

function makeSolidFrame(w: number, h: number, rgba: [number, number, number, number]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = rgba[0];
    data[i * 4 + 1] = rgba[1];
    data[i * 4 + 2] = rgba[2];
    data[i * 4 + 3] = rgba[3];
  }
  return { width: w, height: h, data };
}

describe('@cinelan/image-engine', () => {
  it('detects skin tones and brightens skin while leaving blue background intact', () => {
    const skinProb = computeSkinProbability(210, 160, 130);
    const bgProb = computeSkinProbability(20, 60, 210);
    expect(skinProb).toBeGreaterThan(0.5);
    expect(bgProb).toBeLessThan(0.05);

    const skinFrame = makeSolidFrame(16, 16, [195, 145, 118, 255]);
    const whitened = applySkinBeautyToFrame(skinFrame, {
      skinWhitening: 80,
      skinSmoothing: 40,
      warmth: 0,
    });
    expect(whitened.data[0]).toBeGreaterThan(skinFrame.data[0]);
    expect(whitened.data[1]).toBeGreaterThan(skinFrame.data[1]);

    const bgFrame = makeSolidFrame(16, 16, [20, 60, 210, 255]);
    const untouched = applySkinBeautyToFrame(bgFrame, {
      skinWhitening: 90,
      skinSmoothing: 50,
      warmth: 20,
    });
    expect(untouched.data[0]).toBe(20);
    expect(untouched.data[2]).toBe(210);
  });

  it('applies body slimming and leg lengthening cleanly without corrupting dimensions or alpha', () => {
    const frame = makeSolidFrame(32, 48, [180, 140, 120, 255]);
    const warped = applyBodyReshapeToFrame(frame, {
      bodySlim: 65,
      legSlim: 50,
      legLengthen: 40,
    });
    expect(warped.width).toBe(32);
    expect(warped.height).toBe(48);
    expect(warped.data.length).toBe(frame.data.length);
    expect(warped.data[3]).toBe(255);

    const full = processPortraitPhoto(frame, {
      ...DEFAULT_BEAUTY_SETTINGS,
      enabled: true,
      skinWhitening: 60,
      bodySlim: 40,
      legSlim: 30,
    });
    expect(full.data[0]).toBeGreaterThan(frame.data[0]);
  });

  it('computes accurate Blackmagic-style PiP, Split, Triple, and Quad composite slots', () => {
    const pip = computeLayoutSlots('pip-br', 1920, 1080, { pipScale: 0.25 });
    expect(pip).toHaveLength(2);
    expect(pip[0]).toMatchObject({ x: 0, y: 0, width: 1920, height: 1080, isPip: false });
    expect(pip[1]).toMatchObject({ width: 480, height: 270, isPip: true });
    expect(pip[1].x + pip[1].width).toBeLessThan(1920);

    const quad = computeLayoutSlots('quad', 1920, 1080, { gap: 8 });
    expect(quad).toHaveLength(4);
    expect(quad[0].width + quad[1].width + 8).toBe(1920);
    expect(quad[0].height + quad[2].height + 8).toBe(1080);

    const crop = computeCoverCrop(1080, 1920, 1920, 1080);
    expect(crop.sw).toBe(1080);
    expect(crop.sh).toBeLessThan(1920);

    const contain = computeContainRect(1080, 1920, 1920, 1080);
    expect(contain.dh).toBe(1080);
    expect(contain.dw).toBeLessThan(1920);
    expect(contain.dx).toBeGreaterThan(0);

    expect(hasOrientationMismatch(1080, 1920, 0, 'landscape')).toBe(true);
    expect(hasOrientationMismatch(1080, 1920, 90, 'landscape')).toBe(false);
    expect(hasOrientationMismatch(1920, 1080, 0, 'landscape')).toBe(false);
  });
});
