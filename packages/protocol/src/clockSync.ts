export interface ClockSample {
  /** Estimated offset: directorTime - localTime (ms) */
  offsetMs: number;
  /** Round-trip network delay (ms) */
  rttMs: number;
  sampledAt: number;
}

/**
 * Standard NTP/PTP 4-timestamp calculation:
 *   t0: client send timestamp
 *   t1: server receive timestamp
 *   t2: server send timestamp
 *   t3: client receive timestamp
 *
 *   rtt = (t3 - t0) - (t2 - t1)
 *   offset = ((t1 - t0) + (t2 - t3)) / 2
 */
export function computeClockSample(
  t0: number,
  t1: number,
  t2: number,
  t3: number
): ClockSample {
  const rttMs = Math.max(0, t3 - t0 - (t2 - t1));
  const offsetMs = (t1 - t0 + (t2 - t3)) / 2;
  return {
    offsetMs,
    rttMs,
    sampledAt: t3,
  };
}

/**
 * Maintains a sliding window of LAN/Hotspot clock samples and discards
 * high-jitter outliers by taking the median offset of the lowest-RTT half.
 */
export class ClockSyncEstimator {
  private readonly samples: ClockSample[] = [];
  private readonly maxSamples: number;

  constructor(maxSamples = 12) {
    this.maxSamples = Math.max(3, maxSamples);
  }

  addSample(sample: ClockSample): void {
    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }
  }

  getSampleCount(): number {
    return this.samples.length;
  }

  /**
   * Median offset among the lowest-RTT 50% of samples (resistant to Wi-Fi/hotspot spikes).
   */
  getOffsetMs(): number {
    if (this.samples.length === 0) return 0;
    const byRtt = [...this.samples].sort((a, b) => a.rttMs - b.rttMs);
    const bestCount = Math.max(1, Math.ceil(byRtt.length / 2));
    const offsets = byRtt
      .slice(0, bestCount)
      .map((s) => s.offsetMs)
      .sort((a, b) => a - b);

    const mid = Math.floor(offsets.length / 2);
    if (offsets.length % 2 === 1) {
      return offsets[mid];
    }
    return (offsets[mid - 1] + offsets[mid]) / 2;
  }

  getRttMs(): number {
    if (this.samples.length === 0) return 0;
    const sorted = [...this.samples].map((s) => s.rttMs).sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  toDirectorTime(localMs: number): number {
    return localMs + this.getOffsetMs();
  }

  toLocalTime(directorMs: number): number {
    return directorMs - this.getOffsetMs();
  }
}

/**
 * Computes a safe lead time (ms) in the future so all LAN/hotspot devices
 * receive the sync-start trigger and begin recording on the same frame boundary.
 */
export function computeSyncStartLeadMs(maxRttMs: number): number {
  const clampedRtt = Math.max(0, maxRttMs);
  return Math.min(2000, Math.max(350, Math.ceil(clampedRtt * 3 + 200)));
}
