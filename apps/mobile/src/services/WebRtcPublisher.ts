import {
  mediaDevices,
  RTCPeerConnection,
  RTCIceCandidate,
  RTCSessionDescription,
  type MediaStream,
} from 'react-native-webrtc';
import type { CineMessage } from '@cinelan/protocol';

export interface PublisherOptions {
  deviceId: string;
  directorId: string;
  width: number;
  height: number;
  fps: number;
  facing: 'environment' | 'user';
  sendSignal: (msg: CineMessage) => void;
}

/**
 * Pure LAN / Hotspot Host-Only WebRTC 1080p/4K Low-Latency Publisher for iOS & Android.
 * Skips external STUN/TURN servers (`iceServers: []`) for 40-100ms local latency.
 */
export class MobileWebRtcPublisher {
  private pc: RTCPeerConnection | null = null;
  private stream: MediaStream | null = null;
  private directorId = 'director-desktop';
  private deviceId = '';

  async start(opts: PublisherOptions): Promise<MediaStream> {
    this.stop();
    this.deviceId = opts.deviceId;
    this.directorId = opts.directorId;

    const stream = await mediaDevices.getUserMedia({
      audio: true,
      video: {
        facingMode: opts.facing,
        width: { ideal: opts.width },
        height: { ideal: opts.height },
        frameRate: { ideal: opts.fps },
      },
    });
    this.stream = stream;

    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;

    for (const track of stream.getTracks()) {
      pc.addTrack(track, stream);
    }

    (pc as unknown as { onicecandidate: ((e: { candidate: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null } | null }) => void) | null }).onicecandidate = (ev) => {
      if (ev.candidate) {
        opts.sendSignal({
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

    const offer = await pc.createOffer({
      offerToReceiveAudio: false,
      offerToReceiveVideo: false,
    });
    await pc.setLocalDescription(offer);

    opts.sendSignal({
      type: 'webrtc:offer',
      fromId: this.deviceId,
      toId: this.directorId,
      sdp: offer.sdp ?? '',
    });

    return stream;
  }

  async handleAnswer(sdp: string): Promise<void> {
    if (!this.pc) return;
    await this.pc.setRemoteDescription(
      new RTCSessionDescription({ type: 'answer', sdp })
    );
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

  getStream(): MediaStream | null {
    return this.stream;
  }

  stop(): void {
    try {
      this.pc?.close();
    } catch {
      // ignore
    }
    this.pc = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
  }
}
