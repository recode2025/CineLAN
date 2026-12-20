import type { TransitionType } from './types.js';

export interface SwitchCutEvent {
  index: number;
  deviceId: string;
  deviceName: string;
  reelName: string;
  startMs: number;
  endMs?: number;
  transition: TransitionType;
  transitionFrames: number;
}

export interface SwitchSessionExport {
  sessionId: string;
  title: string;
  fps: number;
  startedAtMs: number;
  endedAtMs: number;
  events: SwitchCutEvent[];
}

export function formatSmpteTimecode(ms: number, fps = 30): string {
  const safeMs = Math.max(0, ms);
  const safeFps = Math.max(1, Math.round(fps));
  const totalFrames = Math.floor((safeMs / 1000) * safeFps);
  const frames = totalFrames % safeFps;
  const totalSeconds = Math.floor(totalFrames / safeFps);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);

  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}:${pad(frames)}`;
}

function sanitizeReelName(input: string): string {
  const cleaned = input.replace(/[^A-Za-z0-9_]/g, '').toUpperCase();
  return (cleaned || 'CAM01').slice(0, 8);
}

/**
 * Tracks director camera switches during Mode 1 (switch-pgm) and exports
 * DaVinci Resolve / Premiere compatible CMX 3600 EDL + JSON timeline.
 */
export class SwitchTimelineRecorder {
  private readonly sessionId: string;
  private readonly title: string;
  private readonly fps: number;
  private readonly startedAtMs: number;
  private endedAtMs: number | null = null;
  private readonly events: SwitchCutEvent[] = [];

  constructor(params: { sessionId: string; title: string; fps?: number; startedAtMs?: number }) {
    this.sessionId = params.sessionId;
    this.title = params.title;
    this.fps = params.fps ?? 30;
    this.startedAtMs = params.startedAtMs ?? Date.now();
  }

  recordSwitch(params: {
    deviceId: string;
    deviceName: string;
    transition?: TransitionType;
    transitionFrames?: number;
    atMs?: number;
  }): SwitchCutEvent {
    const now = params.atMs ?? Date.now();
    const relMs = Math.max(0, now - this.startedAtMs);

    if (this.events.length > 0) {
      const prev = this.events[this.events.length - 1];
      prev.endMs = Math.max(prev.startMs + Math.round(1000 / this.fps), relMs);
    }

    const event: SwitchCutEvent = {
      index: this.events.length + 1,
      deviceId: params.deviceId,
      deviceName: params.deviceName,
      reelName: sanitizeReelName(params.deviceName || params.deviceId),
      startMs: relMs,
      transition: params.transition ?? 'cut',
      transitionFrames: params.transition === 'dissolve' ? (params.transitionFrames ?? 12) : 0,
    };

    this.events.push(event);
    return event;
  }

  stop(endedAtMs = Date.now()): SwitchSessionExport {
    this.endedAtMs = Math.max(this.startedAtMs, endedAtMs);
    const totalRelMs = this.endedAtMs - this.startedAtMs;
    if (this.events.length > 0) {
      const last = this.events[this.events.length - 1];
      last.endMs = Math.max(last.startMs + Math.round(1000 / this.fps), totalRelMs);
    }
    return {
      sessionId: this.sessionId,
      title: this.title,
      fps: this.fps,
      startedAtMs: this.startedAtMs,
      endedAtMs: this.endedAtMs,
      events: [...this.events],
    };
  }
}

export function exportCmx3600Edl(session: SwitchSessionExport): string {
  const lines: string[] = [
    `TITLE: ${session.title.toUpperCase()}`,
    'FCM: NON-DROP FRAME',
    '',
  ];

  // Start record timeline at 01:00:00:00 (standard broadcast offset)
  const timelineOffsetMs = 3_600_000;

  for (const ev of session.events) {
    const endMs = ev.endMs ?? Math.max(ev.startMs + 1000, session.endedAtMs - session.startedAtMs);
    const editNum = String(ev.index).padStart(3, '0');
    const reel = ev.reelName.padEnd(8, ' ');
    const transCode = ev.transition === 'dissolve' ? `D    ${String(ev.transitionFrames).padStart(3, '0')}` : 'C        ';

    const srcIn = formatSmpteTimecode(ev.startMs, session.fps);
    const srcOut = formatSmpteTimecode(endMs, session.fps);
    const recIn = formatSmpteTimecode(timelineOffsetMs + ev.startMs, session.fps);
    const recOut = formatSmpteTimecode(timelineOffsetMs + endMs, session.fps);

    lines.push(`${editNum}  ${reel} V     ${transCode} ${srcIn} ${srcOut} ${recIn} ${recOut}`);
    lines.push(`* FROM CLIP NAME: ${ev.deviceName} (${ev.deviceId})`);
  }

  return `${lines.join('\n')}\n`;
}
