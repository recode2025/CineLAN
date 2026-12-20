import type { AudioChannelState } from '@cinelan/protocol';

interface ChannelNodeBundle {
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
  analyser: AnalyserNode;
  buffer: Uint8Array<ArrayBuffer>;
}

/**
 * Web Audio API Multi-Channel Broadcast Audio Mixer with Audio-Follow-Video (AFV).
 * Mixes connected camera/microphone streams into a single program audio bus for monitoring
 * and recording, smoothing AFV crossfades to eliminate clicks/pops during camera cuts.
 */
export class BroadcastAudioMixer {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private readonly channels = new Map<string, ChannelNodeBundle>();

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 1.0;
      this.destination = this.ctx.createMediaStreamDestination();
      this.masterGain.connect(this.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  attachStream(deviceId: string, stream: MediaStream | null): void {
    this.detach(deviceId);
    if (!stream || stream.getAudioTracks().length === 0) return;

    try {
      const ctx = this.ensureContext();
      const source = ctx.createMediaStreamSource(stream);
      const gain = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;

      source.connect(gain);
      gain.connect(analyser);
      analyser.connect(this.masterGain!);

      this.channels.set(deviceId, {
        source,
        gain,
        analyser,
        buffer: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
      });
    } catch {
      // ignore unsupported stream audio attachments
    }
  }

  detach(deviceId: string): void {
    const bundle = this.channels.get(deviceId);
    if (!bundle) return;
    try {
      bundle.source.disconnect();
      bundle.gain.disconnect();
      bundle.analyser.disconnect();
    } catch {
      // ignore
    }
    this.channels.delete(deviceId);
  }

  applyStates(
    states: Record<string, AudioChannelState>,
    programId: string,
    masterGainValue: number
  ): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(Math.max(0, Math.min(1.5, masterGainValue)), now, 0.025);

    for (const [deviceId, bundle] of this.channels.entries()) {
      const st = states[deviceId];
      if (!st) continue;
      const isOnAir = deviceId === programId;
      const active = !st.muted && (!st.afv || isOnAir);
      const targetGain = active ? Math.max(0, Math.min(1.5, st.gain)) : 0;
      bundle.gain.gain.setTargetAtTime(targetGain, now, 0.03);
    }
  }

  readLevelsDb(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [deviceId, bundle] of this.channels.entries()) {
      bundle.analyser.getByteTimeDomainData(bundle.buffer);
      let peak = 0;
      for (let i = 0; i < bundle.buffer.length; i++) {
        const amp = Math.abs((bundle.buffer[i] - 128) / 128);
        if (amp > peak) peak = amp;
      }
      const db = peak <= 0.001 ? -60 : Math.max(-60, Math.min(0, 20 * Math.log10(peak)));
      out[deviceId] = db;
    }
    return out;
  }

  getProgramAudioStream(): MediaStream | null {
    return this.destination?.stream ?? null;
  }

  dispose(): void {
    for (const id of Array.from(this.channels.keys())) {
      this.detach(id);
    }
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.masterGain = null;
    this.destination = null;
  }
}
