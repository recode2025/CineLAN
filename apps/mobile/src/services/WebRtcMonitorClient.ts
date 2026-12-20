import {
  RTCPeerConnection,
  RTCIceCandidate,
  RTCSessionDescription,
  type MediaStream,
} from 'react-native-webrtc';
import type { CineMessage } from '@cinelan/protocol';

export interface MonitorStreamsUpdate {
  programStreamUrl: string | null;
  multiviewStreamUrl: string | null;
}

/**
 * Pure-LAN WebRTC Receiver for the Mobile Director Console.
 * Subscribes to Desktop hub's PGM + Multiview live canvas streams (`iceServers: []`).
 */
export class WebRtcMonitorClient {
  private pc: RTCPeerConnection | null = null;
  private streams: MediaStream[] = [];
  private deviceId = '';
  private directorId = 'director-desktop';
  private expectedPgmId: string | null = null;
  private expectedMvId: string | null = null;
  private onUpdate: (update: MonitorStreamsUpdate) => void;

  constructor(onUpdate: (update: MonitorStreamsUpdate) => void) {
    this.onUpdate = onUpdate;
  }

  setExpectedStreamIds(pgmId: string | null, mvId: string | null): void {
    this.expectedPgmId = pgmId;
    this.expectedMvId = mvId;
    this.emitResolved();
  }

  requestStreams(deviceId: string, directorId: string, sendSignal: (msg: CineMessage) => void): void {
    this.deviceId = deviceId;
    this.directorId = directorId;
    sendSignal({
      type: 'monitor:request',
      fromId: deviceId,
      wantProgram: true,
      wantMultiview: true,
    });
  }

  async handleOffer(
    fromId: string,
    sdp: string,
    sendSignal: (msg: CineMessage) => void
  ): Promise<void> {
    this.stop();
    this.directorId = fromId;
    this.streams = [];

    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;

    const pcAny = pc as unknown as {
      onicecandidate:
        | ((e: {
            candidate: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null } | null;
          }) => void)
        | null;
      ontrack: ((e: { streams?: MediaStream[] }) => void) | null;
    };

    pcAny.onicecandidate = (ev) => {
      if (ev.candidate) {
        sendSignal({
          type: 'webrtc:ice',
          fromId: this.deviceId,
          toId: this.directorId,
          candidate: {
            candidate: ev.candidate.candidate,
            sdpMid: ev.candidate.sdpMid,
            sdpMLineIndex: ev.candidate.sdpMLineIndex,
          },
        });
      }
    };

    pcAny.ontrack = (ev) => {
      const incoming = ev.streams?.[0];
      if (!incoming) return;
      if (!this.streams.some((s) => s.id === incoming.id)) {
        this.streams.push(incoming);
      }
      this.emitResolved();
    };

    await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp }));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    sendSignal({
      type: 'webrtc:answer',
      fromId: this.deviceId,
      toId: this.directorId,
      sdp: answer.sdp ?? '',
    });
  }

  async handleIceCandidate(candidate: {
    candidate: string;
    sdpMid?: string | null;
    sdpMLineIndex?: number | null;
  }): Promise<void> {
    if (!this.pc) return;
    try {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // ignore stale ICE
    }
  }

  private emitResolved(): void {
    const getUrl = (s?: MediaStream | null): string | null =>
      s ? ((s as unknown as { toURL?: () => string }).toURL?.() ?? null) : null;

    let pgm = this.expectedPgmId
      ? this.streams.find((s) => s.id === this.expectedPgmId)
      : undefined;
    let mv = this.expectedMvId
      ? this.streams.find((s) => s.id === this.expectedMvId)
      : undefined;

    if (!pgm && this.streams.length >= 1) pgm = this.streams[0];
    if (!mv && this.streams.length >= 2) mv = this.streams.find((s) => s !== pgm) ?? this.streams[1];

    this.onUpdate({
      programStreamUrl: getUrl(pgm),
      multiviewStreamUrl: getUrl(mv),
    });
  }

  stop(): void {
    try {
      this.pc?.close();
    } catch {
      // ignore
    }
    this.pc = null;
    this.streams = [];
    this.onUpdate({ programStreamUrl: null, multiviewStreamUrl: null });
  }
}
