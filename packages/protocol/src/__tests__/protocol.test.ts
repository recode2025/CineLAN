import { describe, expect, it } from 'vitest';
import {
  ClockSyncEstimator,
  SwitchTimelineRecorder,
  computeClockSample,
  computeSyncStartLeadMs,
  evaluateBeautyTier,
  exportCmx3600Edl,
  formatSmpteTimecode,
  parseCineMessage,
  serializeCineMessage,
} from '../index.js';

describe('@cinelan/protocol', () => {
  it('computes accurate LAN clock offset and filters Wi-Fi jitter spikes', () => {
    const estimator = new ClockSyncEstimator(10);
    // True director offset is +50ms; add several clean samples and 2 jitter spikes
    estimator.addSample(computeClockSample(1000, 1054, 1055, 1009)); // rtt=8, offset=+50
    estimator.addSample(computeClockSample(2000, 2053, 2054, 2007)); // rtt=6, offset=+50
    estimator.addSample(computeClockSample(3000, 3055, 3056, 3011)); // rtt=10, offset=+50
    estimator.addSample(computeClockSample(4000, 4120, 4121, 4140)); // rtt=139 jitter spike
    estimator.addSample(computeClockSample(5000, 5054, 5055, 5009)); // rtt=8, offset=+50

    expect(estimator.getOffsetMs()).toBeCloseTo(50, 1);
    expect(estimator.getRttMs()).toBeLessThan(15);
    expect(estimator.toDirectorTime(10000)).toBeCloseTo(10050, 1);
    expect(computeSyncStartLeadMs(12)).toBeGreaterThanOrEqual(350);
  });

  it('records mode-1 PGM switches and exports valid CMX 3600 EDL', () => {
    const recorder = new SwitchTimelineRecorder({
      sessionId: 'sess-001',
      title: 'CineLAN Take 01',
      fps: 30,
      startedAtMs: 1000,
    });

    recorder.recordSwitch({ deviceId: 'cam-1', deviceName: 'iPhone 16 Pro', atMs: 1000 });
    recorder.recordSwitch({
      deviceId: 'cam-2',
      deviceName: 'Xiaomi 15 Ultra',
      transition: 'dissolve',
      transitionFrames: 15,
      atMs: 4000,
    });
    const session = recorder.stop(8000);

    expect(session.events).toHaveLength(2);
    expect(formatSmpteTimecode(3000, 30)).toBe('00:00:03:00');

    const edl = exportCmx3600Edl(session);
    expect(edl).toContain('TITLE: CINELAN TAKE 01');
    expect(edl).toContain('001  IPHONE16');
    expect(edl).toContain('002  XIAOMI15 V     D    015');
    expect(edl).toContain('* FROM CLIP NAME: Xiaomi 15 Ultra (cam-2)');
  });

  it('grades device beauty tiers and downgrades under thermal throttling', () => {
    const flagship = evaluateBeautyTier({
      platform: 'ios',
      cpuCores: 6,
      memoryGB: 8,
      hasDedicatedNpuOrAppleSilicon: true,
      hasHardwareGpu: true,
      thermalState: 'nominal',
    });
    expect(flagship.tier).toBe('T1_FLAGSHIP');
    expect(flagship.canLiveVideoBodyReshape).toBe(true);

    const mainstream = evaluateBeautyTier({
      platform: 'android',
      cpuCores: 8,
      memoryGB: 6,
      hasDedicatedNpuOrAppleSilicon: false,
      hasHardwareGpu: true,
      thermalState: 'nominal',
    });
    expect(mainstream.tier).toBe('T2_MAINSTREAM');
    expect(mainstream.canPhotoBodyReshape).toBe(true);
    expect(mainstream.canLiveVideoSkinWhitening).toBe(true);
    expect(mainstream.canLiveVideoBodyReshape).toBe(false);

    const hotDevice = evaluateBeautyTier({
      platform: 'ios',
      cpuCores: 6,
      memoryGB: 8,
      hasDedicatedNpuOrAppleSilicon: true,
      hasHardwareGpu: true,
      thermalState: 'serious',
    });
    expect(hotDevice.tier).toBe('T3_LIGHT');
    expect(hotDevice.canLiveVideoSkinWhitening).toBe(false);
    expect(hotDevice.canPhotoBodyReshape).toBe(true);
  });

  it('round-trips signaling messages cleanly', () => {
    const raw = serializeCineMessage({
      type: 'director:tally',
      deviceId: 'cam-1',
      tally: 'program',
    });
    const parsed = parseCineMessage(raw);
    expect(parsed).toEqual({
      type: 'director:tally',
      deviceId: 'cam-1',
      tally: 'program',
    });
    expect(parseCineMessage('not-json')).toBeNull();
  });
});
