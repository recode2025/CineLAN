import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_BEAUTY_SETTINGS,
  DEFAULT_CAMERA_CAPABILITIES,
  DEFAULT_CAMERA_SETTINGS,
  MASTER_OUTPUT_PROFILES,
  SwitchTimelineRecorder,
  computeSyncStartLeadMs,
  type AudioChannelState,
  type BeautySettings,
  type CameraDeviceInfo,
  type CameraSettings,
  type CineMessage,
  type CompositeConfig,
  type CompositeLayoutPreset,
  type MasterOutputProfile,
  type MasterOutputProfileId,
  type RecordingMode,
  type TransitionType,
} from '@cinelan/protocol';
import {
  renderCompositeFrame,
  type CompositorSource,
} from '@cinelan/image-engine';
import { BroadcastAudioMixer } from '../lib/audioMixer';
import {
  createSyntheticCinemaFeed,
  createVideoElementForStream,
  type ActiveVideoFeed,
} from '../lib/localSources';
import type { DesktopSystemInfo, ReceivedPhotoEvent } from '../types/global';

export interface DirectorToast {
  id: number;
  text: string;
}

function buildCssBeautyFilter(beauty: BeautySettings): string {
  if (!beauty.enabled || !beauty.applyToVideo) return 'none';
  const bright = 1 + (beauty.skinWhitening / 100) * 0.14;
  const contrast = 1 - (beauty.skinSmoothing / 100) * 0.06;
  const saturate = 1 + (beauty.warmth / 50) * 0.1;
  return `brightness(${bright.toFixed(2)}) contrast(${contrast.toFixed(2)}) saturate(${saturate.toFixed(2)})`;
}

export function useDirectorEngine() {
  const [systemInfo, setSystemInfo] = useState<DesktopSystemInfo | null>(null);
  const [feeds, setFeeds] = useState<ActiveVideoFeed[]>([]);
  const [programId, setProgramId] = useState<string>('');
  const [previewId, setPreviewId] = useState<string>('');
  const [selectedControlId, setSelectedControlId] = useState<string>('');
  const [recordingMode, setRecordingMode] = useState<RecordingMode>('switch-pgm');
  const [masterProfileId, setMasterProfileId] = useState<MasterOutputProfileId>('1080p30-landscape');
  const masterProfile: MasterOutputProfile =
    MASTER_OUTPUT_PROFILES.find((p) => p.id === masterProfileId) ?? MASTER_OUTPUT_PROFILES[0];
  const [composite, setComposite] = useState<CompositeConfig>({
    preset: 'pip-br',
    slotDeviceIds: [],
    pipScale: 0.28,
    borderRadius: 14,
    showOverlay: true,
  });
  const [isRecording, setIsRecording] = useState(false);
  const [recordingElapsedMs, setRecordingElapsedMs] = useState(0);
  const [activePhoto, setActivePhoto] = useState<ReceivedPhotoEvent | null>(null);
  const [statusMessage, setStatusMessage] = useState('就绪 · 等待手机扫码接入或使用本机摄像头/录屏源');
  const [audioChannels, setAudioChannels] = useState<Record<string, AudioChannelState>>({});
  const [masterGain, setMasterGain] = useState(1.0);

  const pgmCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pvwCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioMixerRef = useRef<BroadcastAudioMixer | null>(null);
  const audioChannelsRef = useRef<Record<string, AudioChannelState>>({});
  const feedsRef = useRef<ActiveVideoFeed[]>([]);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const recordersRef = useRef<Array<{ trackId: string; mr: MediaRecorder }>>([]);
  const switchTimelineRef = useRef<SwitchTimelineRecorder | null>(null);
  audioChannelsRef.current = audioChannels;
  const currentSessionNameRef = useRef<string>('');
  const recStartMsRef = useRef<number>(0);

  // Dissolve state for Mode 1 smooth transition
  const dissolveRef = useRef<{
    fromId: string | null;
    startMs: number;
    durationMs: number;
  }>({ fromId: null, startMs: 0, durationMs: 420 });

  feedsRef.current = feeds;

  const getCompositorSource = useCallback((feed: ActiveVideoFeed | undefined): CompositorSource | null => {
    if (!feed) return null;
    const { fitMode, rotation, mirrored } = feed.device.settings;
    if (feed.videoEl && feed.videoEl.videoWidth > 0) {
      return {
        id: feed.device.id,
        label: feed.device.name,
        element: feed.videoEl,
        width: feed.videoEl.videoWidth,
        height: feed.videoEl.videoHeight,
        filterCss: buildCssBeautyFilter(feed.device.beauty),
        fitMode,
        rotation,
        mirrored,
      };
    }
    if (feed.canvasEl) {
      return {
        id: feed.device.id,
        label: feed.device.name,
        element: feed.canvasEl,
        width: feed.canvasEl.width,
        height: feed.canvasEl.height,
        filterCss: buildCssBeautyFilter(feed.device.beauty),
        fitMode,
        rotation,
        mirrored,
      };
    }
    return null;
  }, []);

  // Initialize system info + 2 demo cinema feeds so user can immediately test all 3 recording modes
  useEffect(() => {
    void window.cinelan?.getSystemInfo().then((info) => {
      setSystemInfo(info);
    });

    const demoA = createSyntheticCinemaFeed({
      id: 'demo-cam-a',
      name: 'CAM A · 主机位(待机)',
      model: 'CineLAN Standby Slot',
      accentHex: '#ef4444',
      lensLabel: '24mm f/1.8',
      slotBadge: 'INPUT 1',
    });
    const demoB = createSyntheticCinemaFeed({
      id: 'demo-cam-b',
      name: 'CAM B · 副机位(待机)',
      model: 'CineLAN Standby Slot',
      accentHex: '#10b981',
      lensLabel: '77mm f/2.0',
      slotBadge: 'INPUT 2',
    });

    setFeeds([demoA, demoB]);
    setProgramId(demoA.device.id);
    setPreviewId(demoB.device.id);
    setSelectedControlId(demoA.device.id);
    setComposite((prev) => ({ ...prev, slotDeviceIds: [demoA.device.id, demoB.device.id] }));

    return () => {
      demoA.dispose();
      demoB.dispose();
      for (const pc of peersRef.current.values()) {
        pc.close();
      }
      peersRef.current.clear();
    };
  }, []);

  // Subscribe to Electron LAN signaling & remote device events
  useEffect(() => {
    const bridge = window.cinelan;
    if (!bridge) return;

    const unsubDevices = bridge.onDevicesChanged((remoteDevices) => {
      setFeeds((prev) => {
        const localFeeds = prev.filter((f) => f.isLocalSynthetic || f.device.id.startsWith('local-'));
        const existingRemote = new Map(
          prev
            .filter((f) => !f.isLocalSynthetic && !f.device.id.startsWith('local-'))
            .map((f) => [f.device.id, f])
        );

        const nextRemote: ActiveVideoFeed[] = remoteDevices.map((dev) => {
          const old = existingRemote.get(dev.id);
          if (old) {
            return { ...old, device: dev };
          }
          return {
            device: dev,
            isLocalSynthetic: false,
            stream: null,
            videoEl: null,
            canvasEl: null,
            dispose: () => {},
          };
        });

        // Clean up disconnected peers
        const activeIds = new Set(remoteDevices.map((d) => d.id));
        for (const [id, pc] of peersRef.current.entries()) {
          if (!activeIds.has(id)) {
            pc.close();
            peersRef.current.delete(id);
          }
        }

        const combined = [...nextRemote, ...localFeeds];
        return combined;
      });
    });

    const unsubSignal = bridge.onSignal(async (msg: CineMessage) => {
      if (msg.type === 'webrtc:offer') {
        const fromId = msg.fromId;
        const oldPc = peersRef.current.get(fromId);
        if (oldPc) oldPc.close();

        const pc = new RTCPeerConnection({ iceServers: [] });
        peersRef.current.set(fromId, pc);

        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            void bridge.sendToDevice(fromId, {
              type: 'webrtc:ice',
              fromId: systemInfo?.directorId ?? 'director-desktop',
              toId: fromId,
              candidate: {
                candidate: ev.candidate.candidate,
                sdpMid: ev.candidate.sdpMid,
                sdpMLineIndex: ev.candidate.sdpMLineIndex,
              },
            });
          }
        };

        pc.ontrack = (ev) => {
          const stream = ev.streams[0] ?? new MediaStream([ev.track]);
          const videoEl = createVideoElementForStream(stream);
          setFeeds((prev) =>
            prev.map((f) =>
              f.device.id === fromId
                ? {
                    ...f,
                    stream,
                    videoEl,
                  }
                : f
            )
          );
          setStatusMessage(`已接入局域网低延迟视频流：${fromId}`);
        };

        await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await bridge.sendToDevice(fromId, {
          type: 'webrtc:answer',
          fromId: systemInfo?.directorId ?? 'director-desktop',
          toId: fromId,
          sdp: answer.sdp ?? '',
        });
      } else if (msg.type === 'webrtc:ice') {
        const pc = peersRef.current.get(msg.fromId);
        if (pc) {
          try {
            await pc.addIceCandidate(msg.candidate);
          } catch {
            // ignore stale candidate
          }
        }
      }
    });

    const unsubPhoto = bridge.onPhotoReceived((photo) => {
      setActivePhoto(photo);
      setStatusMessage(`收到远程高清照片：${photo.deviceName} (${photo.width}×${photo.height})`);
    });

    const unsubIso = bridge.onIsoUploaded((info) => {
      setStatusMessage(`手机端原片已回传：${info.deviceId} (${(info.bytes / 1024 / 1024).toFixed(1)} MB)`);
    });

    return () => {
      unsubDevices();
      unsubSignal();
      unsubPhoto();
      unsubIso();
    };
  }, [systemInfo?.directorId]);

  // Keep Web Audio mixer nodes attached only when the feed list/streams change
  useEffect(() => {
    if (!audioMixerRef.current) {
      audioMixerRef.current = new BroadcastAudioMixer();
    }
    const mixer = audioMixerRef.current;
    for (const feed of feeds) {
      if (feed.stream && feed.stream.getAudioTracks().length > 0) {
        mixer.attachStream(feed.device.id, feed.stream);
      }
    }
  }, [feeds]);

  useEffect(() => {
    audioMixerRef.current?.applyStates(audioChannels, programId, masterGain);
  }, [audioChannels, programId, masterGain]);

  useEffect(() => {
    const meterTimer = window.setInterval(() => {
      const mixer = audioMixerRef.current;
      if (!mixer) return;
      const levels = mixer.readLevelsDb();
      const levelKeys = Object.keys(levels);
      if (levelKeys.length === 0) return; // 0 idle re-renders when no audio stream is attached
      setAudioChannels((prev) => {
        let changed = false;
        const next: Record<string, AudioChannelState> = { ...prev };
        for (const id of levelKeys) {
          const base: AudioChannelState = prev[id] ?? {
            deviceId: id,
            gain: 1,
            muted: false,
            afv: true,
            levelDb: -60,
          };
          const measured = levels[id];
          if (!prev[id] || Math.abs(base.levelDb - measured) > 2.5) {
            next[id] = { ...base, levelDb: measured };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 180);
    return () => {
      clearInterval(meterTimer);
    };
  }, []);

  useEffect(() => {
    return () => {
      audioMixerRef.current?.dispose();
    };
  }, []);

  const updateAudioChannel = useCallback(
    (deviceId: string, patch: Partial<AudioChannelState>) => {
      setAudioChannels((prev) => {
        const cur: AudioChannelState = prev[deviceId] ?? {
          deviceId,
          gain: 1,
          muted: false,
          afv: true,
          levelDb: -48,
        };
        return { ...prev, [deviceId]: { ...cur, ...patch } };
      });
    },
    []
  );

  // Sync Tally badges back to remote phones whenever PGM / PVW changes
  useEffect(() => {
    const bridge = window.cinelan;
    for (const f of feedsRef.current) {
      const nextTally =
        f.device.id === programId ? 'program' : f.device.id === previewId ? 'preview' : 'off';
      if (f.device.tally !== nextTally && !f.isLocalSynthetic && !f.device.id.startsWith('local-')) {
        void bridge?.sendToDevice(f.device.id, {
          type: 'director:tally',
          deviceId: f.device.id,
          tally: nextTally,
        });
      }
    }
  }, [programId, previewId]);

  // Smart demand-driven 30fps compositor loop:
  // - Idle standby slates render ONCE (nearly 0% CPU/GPU!)
  // - Live streams / active recording / dissolves pace cleanly at 30fps (33ms)
  // - Recording timecode React state updates at 4Hz instead of 60Hz!
  useEffect(() => {
    let animId = 0;
    let lastDrawMs = 0;
    let lastTimecodeUiMs = 0;
    let cancelled = false;

    const renderOnce = (now: number) => {
      const elapsed = isRecording ? now - recStartMsRef.current : 0;
      if (isRecording && now - lastTimecodeUiMs >= 250) {
        lastTimecodeUiMs = now;
        setRecordingElapsedMs(elapsed);
      }

      const byId = new Map(feedsRef.current.map((f) => [f.device.id, f]));

      // 1. Render PVW Canvas (opaque context skips alpha blending overhead)
      const pvwCanvas = pvwCanvasRef.current;
      if (pvwCanvas) {
        const ctx = pvwCanvas.getContext('2d', { alpha: false });
        if (ctx) {
          const pvwFeed = byId.get(previewId) ?? feedsRef.current[0];
          renderCompositeFrame({
            ctx,
            width: pvwCanvas.width,
            height: pvwCanvas.height,
            preset: 'single',
            sources: [getCompositorSource(pvwFeed)],
            showOverlay: false, // header already shows source; keep PVW clean
            recordingElapsedMs: elapsed,
            isRecording: false,
          });
        }
      }

      // 2. Render PGM Canvas (Mode 1 single/dissolve OR Mode 3 multi-view composite)
      const pgmCanvas = pgmCanvasRef.current;
      if (pgmCanvas) {
        const ctx = pgmCanvas.getContext('2d', { alpha: false });
        if (ctx) {
          const activePreset: CompositeLayoutPreset =
            recordingMode === 'multiview-composite' ? composite.preset : 'single';

          let slotSources: Array<CompositorSource | null>;
          if (activePreset === 'single') {
            slotSources = [getCompositorSource(byId.get(programId) ?? feedsRef.current[0])];
          } else {
            const orderedIds =
              composite.slotDeviceIds.length > 0
                ? composite.slotDeviceIds
                : feedsRef.current.map((f) => f.device.id);
            slotSources = [0, 1, 2, 3].map((idx) => {
              const id = orderedIds[idx] ?? feedsRef.current[idx]?.device.id;
              return id ? getCompositorSource(byId.get(id)) : null;
            });
          }

          let dissolveFrom: CompositorSource | null = null;
          let dissolveAlpha = 1;
          if (activePreset === 'single' && dissolveRef.current.fromId) {
            const progress =
              (now - dissolveRef.current.startMs) / Math.max(1, dissolveRef.current.durationMs);
            if (progress < 1) {
              dissolveFrom = getCompositorSource(byId.get(dissolveRef.current.fromId));
              dissolveAlpha = progress;
            } else {
              dissolveRef.current.fromId = null;
            }
          }

          renderCompositeFrame({
            ctx,
            width: pgmCanvas.width,
            height: pgmCanvas.height,
            preset: activePreset,
            sources: slotSources,
            pipScale: composite.pipScale,
            pipX: composite.pipX,
            pipY: composite.pipY,
            borderRadius: composite.borderRadius,
            showOverlay: composite.showOverlay,
            recordingElapsedMs: elapsed,
            isRecording,
            dissolveFrom,
            dissolveAlpha,
          });
        }
      }
    };

    // Always draw immediately when state changes
    renderOnce(Date.now());

    const hasLiveMotion = () =>
      isRecording ||
      dissolveRef.current.fromId !== null ||
      feedsRef.current.some((f) => f.stream !== null);

    const tick = () => {
      if (cancelled) return;
      const now = Date.now();
      const frameIntervalMs = Math.max(8, Math.floor(1000 / masterProfile.fps));
      if (hasLiveMotion() && now - lastDrawMs >= frameIntervalMs) {
        lastDrawMs = now;
        renderOnce(now);
      }
      animId = requestAnimationFrame(tick);
    };

    animId = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(animId);
    };
  }, [composite, feeds, getCompositorSource, isRecording, masterProfile.fps, masterProfile.height, masterProfile.width, previewId, programId, recordingMode]);

  // Switch PVW -> PGM (Mode 1 CUT or AUTO dissolve)
  const triggerSwitch = useCallback(
    (transition: TransitionType = 'cut', explicitTargetId?: string) => {
      const targetId = explicitTargetId ?? previewId;
      if (!targetId || targetId === programId) return;

      const prevPgm = programId;
      if (transition === 'dissolve') {
        dissolveRef.current = { fromId: prevPgm, startMs: Date.now(), durationMs: 450 };
      } else {
        dissolveRef.current.fromId = null;
      }

      setProgramId(targetId);
      if (!explicitTargetId && prevPgm) {
        setPreviewId(prevPgm);
      }

      const targetFeed = feedsRef.current.find((f) => f.device.id === targetId);
      if (isRecording && switchTimelineRef.current && targetFeed) {
        switchTimelineRef.current.recordSwitch({
          deviceId: targetFeed.device.id,
          deviceName: targetFeed.device.name,
          transition,
          transitionFrames: transition === 'dissolve' ? 14 : 0,
        });
      }
      setStatusMessage(
        `${transition === 'dissolve' ? 'AUTO 淡入切镜' : 'CUT 硬切'} → ${targetFeed?.device.name ?? targetId}`
      );
    },
    [isRecording, previewId, programId]
  );

  // Add local Mac/Windows Webcam as a camera source
  const addLocalWebcam = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
        audio: true,
      });
      const id = `local-webcam-${Date.now().toString().slice(-4)}`;
      const videoEl = createVideoElementForStream(stream);
      const trackLabel = stream.getVideoTracks()[0]?.label || '本机摄像头';
      const newFeed: ActiveVideoFeed = {
        device: {
          id,
          name: `LOCAL · ${trackLabel.slice(0, 16)}`,
          model: systemInfo?.hostname ?? 'Desktop Cam',
          platform: systemInfo?.platform === 'win32' ? 'windows' : 'macos',
          role: 'camera',
          sourceKind: 'camera',
          tally: 'off',
          beautyTier: systemInfo?.beautyTier.tier ?? 'T1_FLAGSHIP',
          capabilities: { ...DEFAULT_CAMERA_CAPABILITIES },
          settings: { ...DEFAULT_CAMERA_SETTINGS },
          beauty: { ...DEFAULT_BEAUTY_SETTINGS },
          telemetry: {
            batteryLevel: -1,
            isCharging: true,
            thermalState: 'nominal',
            freeStorageMB: 102400,
            rttMs: 0,
            clockOffsetMs: 0,
            fpsActual: 30,
            bitrateKbps: 8000,
            droppedFrames: 0,
            audioLevelDb: -18,
          },
          isLocalRecording: false,
          connectedAt: Date.now(),
        },
        isLocalSynthetic: false,
        stream,
        videoEl,
        canvasEl: null,
        dispose: () => stream.getTracks().forEach((t) => t.stop()),
      };
      setFeeds((prev) => [newFeed, ...prev]);
      setProgramId(id);
      setSelectedControlId(id);
      setStatusMessage(`已接入本机摄像头：${trackLabel}`);
    } catch (err) {
      setStatusMessage(`无法开启本机摄像头：${(err as Error).message}`);
    }
  }, [systemInfo]);

  // Add Desktop Screen Capture (录屏源) into the director switcher
  const addScreenCaptureSource = useCallback(async () => {
    try {
      const sources = await window.cinelan?.listScreenSources();
      const first = sources?.[0];
      if (!first) {
        setStatusMessage('未检测到可用的录屏源（请检查系统录屏权限）');
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: first.id,
            maxWidth: 1920,
            maxHeight: 1080,
            maxFrameRate: 30,
          },
        } as MediaTrackConstraints,
      });

      const id = `local-screen-${Date.now().toString().slice(-4)}`;
      const videoEl = createVideoElementForStream(stream);
      const newFeed: ActiveVideoFeed = {
        device: {
          id,
          name: `SCREEN · ${first.name.slice(0, 14)}`,
          model: 'Desktop Screen Capture',
          platform: systemInfo?.platform === 'win32' ? 'windows' : 'macos',
          role: 'camera',
          sourceKind: 'screen',
          tally: 'off',
          beautyTier: 'T1_FLAGSHIP',
          capabilities: { ...DEFAULT_CAMERA_CAPABILITIES, supportsManualExposure: false },
          settings: { ...DEFAULT_CAMERA_SETTINGS },
          beauty: { ...DEFAULT_BEAUTY_SETTINGS },
          telemetry: {
            batteryLevel: -1,
            isCharging: true,
            thermalState: 'nominal',
            freeStorageMB: 102400,
            rttMs: 0,
            clockOffsetMs: 0,
            fpsActual: 30,
            bitrateKbps: 8000,
            droppedFrames: 0,
            audioLevelDb: -60,
          },
          isLocalRecording: false,
          connectedAt: Date.now(),
        },
        isLocalSynthetic: false,
        stream,
        videoEl,
        canvasEl: null,
        dispose: () => stream.getTracks().forEach((t) => t.stop()),
      };
      setFeeds((prev) => [...prev, newFeed]);
      setComposite((prev) => ({
        ...prev,
        slotDeviceIds: [...prev.slotDeviceIds.slice(0, 3), id],
      }));
      setStatusMessage(`已添加录屏机位源：${first.name}`);
    } catch (err) {
      setStatusMessage(`开启录屏源失败：${(err as Error).message}`);
    }
  }, [systemInfo]);

  // Capture photo from either remote phone (ZSL command) or local feed canvas
  const capturePhotoFromDevice = useCallback(async (deviceId: string) => {
    const feed = feedsRef.current.find((f) => f.device.id === deviceId);
    if (!feed) return;

    if (!feed.isLocalSynthetic && !deviceId.startsWith('local-')) {
      const ok = await window.cinelan?.sendToDevice(deviceId, {
        type: 'camera:capture-photo',
        requestId: `photo-${Date.now()}`,
        deviceId,
        applyBeauty: feed.device.beauty.enabled && feed.device.beauty.applyToPhoto,
      });
      if (ok) {
        setStatusMessage(`已向 ${feed.device.name} 下发远程高清拍照指令…`);
        return;
      }
    }

    // Local / Synthetic snapshot into Beauty Photo Studio
    const snapCanvas = document.createElement('canvas');
    if (feed.videoEl && feed.videoEl.videoWidth > 0) {
      snapCanvas.width = feed.videoEl.videoWidth;
      snapCanvas.height = feed.videoEl.videoHeight;
      snapCanvas.getContext('2d')!.drawImage(feed.videoEl, 0, 0);
    } else if (feed.canvasEl) {
      snapCanvas.width = feed.canvasEl.width;
      snapCanvas.height = feed.canvasEl.height;
      snapCanvas.getContext('2d')!.drawImage(feed.canvasEl, 0, 0);
    } else {
      return;
    }

    const dataUrl = snapCanvas.toDataURL('image/png');
    const saved = await window.cinelan?.savePhoto({
      fileName: `SNAP_${feed.device.id}_${Date.now()}.png`,
      dataUrl,
    });
    setActivePhoto({
      id: `local-photo-${Date.now()}`,
      deviceId: feed.device.id,
      deviceName: feed.device.name,
      width: snapCanvas.width,
      height: snapCanvas.height,
      timestampMs: Date.now(),
      filePath: saved?.filePath ?? '',
      dataUrl,
    });
    setStatusMessage(`已抓拍 ${feed.device.name} 照片，可在美颜美体工坊中调整美白与瘦身瘦腿`);
  }, []);

  // One-click Match Cameras: broadcast Master Profile resolution, fps, 180° shutter, WB & Rec.709
  const syncAllCamerasToProfile = useCallback(async () => {
    const selected = feedsRef.current.find((f) => f.device.id === selectedControlId);
    const whiteBalanceKelvin = selected?.device.settings.whiteBalanceKelvin ?? 5600;
    const resolution = {
      width: masterProfile.width,
      height: masterProfile.height,
      label: masterProfile.shortLabel,
    };

    const patch: Partial<CameraSettings> = {
      resolution,
      fps: masterProfile.fps,
      shutterDenominator: masterProfile.recommendedShutterDenominator,
      whiteBalanceKelvin,
      colorProfile: 'rec709',
      autoWhiteBalance: false,
      bitrateKbps: masterProfile.bitrateKbps,
    };

    setFeeds((prev) =>
      prev.map((f) => ({
        ...f,
        device: {
          ...f.device,
          settings: { ...f.device.settings, ...patch },
        },
      }))
    );

    await window.cinelan?.broadcast({
      type: 'director:sync-profile',
      targetOrientation: masterProfile.orientation,
      resolution,
      fps: masterProfile.fps,
      shutterDenominator: masterProfile.recommendedShutterDenominator,
      whiteBalanceKelvin,
      colorProfile: 'rec709',
    });

    setStatusMessage(
      `已同步全部 ${feedsRef.current.length} 路机位 → ${masterProfile.label} · 1/${masterProfile.recommendedShutterDenominator}s · ${whiteBalanceKelvin}K · Rec.709`
    );
  }, [masterProfile, selectedControlId]);

  // Update Blackmagic camera parameters locally & over LAN
  const updateCameraSettings = useCallback(
    (deviceId: string, patch: Partial<CameraSettings>) => {
      setFeeds((prev) =>
        prev.map((f) =>
          f.device.id === deviceId
            ? { ...f, device: { ...f.device, settings: { ...f.device.settings, ...patch } } }
            : f
        )
      );
      if (!deviceId.startsWith('demo-') && !deviceId.startsWith('local-')) {
        void window.cinelan?.sendToDevice(deviceId, {
          type: 'camera:set-settings',
          deviceId,
          patch,
        });
      }
    },
    []
  );

  // Update Beauty / Body-Reshape parameters locally & over LAN
  const updateBeautySettings = useCallback(
    (deviceId: string, patch: Partial<BeautySettings>) => {
      setFeeds((prev) =>
        prev.map((f) =>
          f.device.id === deviceId
            ? { ...f, device: { ...f.device, beauty: { ...f.device.beauty, ...patch } } }
            : f
        )
      );
      if (!deviceId.startsWith('demo-') && !deviceId.startsWith('local-')) {
        void window.cinelan?.sendToDevice(deviceId, {
          type: 'camera:set-beauty',
          deviceId,
          patch,
        });
      }
    },
    []
  );

  // Start / Stop Recording across all 3 CineLAN modes
  const toggleRecording = useCallback(async () => {
    const bridge = window.cinelan;

    if (isRecording) {
      setIsRecording(false);
      setStatusMessage('正在封装硬件 H.264 MP4 与切点时间线…');

      await bridge?.broadcast({
        type: 'record:command',
        action: 'stop',
        sessionId: currentSessionNameRef.current,
        mode: recordingMode,
        takeName: currentSessionNameRef.current,
      });

      const activeRecs = [...recordersRef.current];
      recordersRef.current = [];

      const finalizedFiles: string[] = [];
      for (const item of activeRecs) {
        await new Promise<void>((resolve) => {
          item.mr.onstop = () => resolve();
          if (item.mr.state !== 'inactive') {
            item.mr.stop();
          } else {
            resolve();
          }
        });
        const res = await bridge?.finalizeRecordingTrack(item.trackId);
        if (res?.outputPath) {
          finalizedFiles.push(res.outputPath);
        }
      }

      if (recordingMode === 'switch-pgm' && switchTimelineRef.current) {
        const exported = switchTimelineRef.current.stop();
        const edlRes = await bridge?.exportSwitchEdl(currentSessionNameRef.current, exported);
        switchTimelineRef.current = null;
        setStatusMessage(
          `模式1 切机位录制完成（${finalizedFiles.length} 条 MP4` +
            (edlRes ? ' + 达芬奇 CMX3600 EDL' : '') +
            '）'
        );
      } else {
        setStatusMessage(
          `录制完成，已生成 ${finalizedFiles.length} 条视频文件（编码器：${systemInfo?.ffmpeg.preferredH264Encoder ?? 'WebM'}）`
        );
      }
      return;
    }

    // Starting a new recording session
    const now = Date.now();
    const sessionName = `CineLAN_${new Date(now).toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
    currentSessionNameRef.current = sessionName;
    recStartMsRef.current = now;
    setRecordingElapsedMs(0);

    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
      ? 'video/webm;codecs=vp9,opus'
      : 'video/webm';

    const attachRecorder = async (trackId: string, stream: MediaStream) => {
      await bridge?.startRecordingTrack({
        trackId,
        sessionName,
        mode: recordingMode,
        targetFps: masterProfile.fps,
        width: masterProfile.width,
        height: masterProfile.height,
      });
      const mr = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: masterProfile.bitrateKbps * 1000,
      });
      mr.ondataavailable = async (ev) => {
        if (ev.data && ev.data.size > 0) {
          const buf = new Uint8Array(await ev.data.arrayBuffer());
          await bridge?.appendRecordingChunk(trackId, buf);
        }
      };
      mr.start(500);
      recordersRef.current.push({ trackId, mr });
    };

    if (recordingMode === 'switch-pgm' || recordingMode === 'multiview-composite') {
      const canvas = pgmCanvasRef.current;
      if (!canvas) return;
      const pgmStream = canvas.captureStream(masterProfile.fps);
      const audioStream = audioMixerRef.current?.getProgramAudioStream();
      if (audioStream) {
        for (const track of audioStream.getAudioTracks()) {
          pgmStream.addTrack(track);
        }
      }
      await attachRecorder(
        recordingMode === 'switch-pgm' ? 'PGM_SWITCH' : `COMPOSITE_${composite.preset}`,
        pgmStream
      );

      if (recordingMode === 'switch-pgm') {
        const tl = new SwitchTimelineRecorder({
          sessionId: sessionName,
          title: sessionName,
          fps: masterProfile.fps,
          startedAtMs: now,
        });
        const pgmFeed = feedsRef.current.find((f) => f.device.id === programId);
        if (pgmFeed) {
          tl.recordSwitch({ deviceId: pgmFeed.device.id, deviceName: pgmFeed.device.name, atMs: now });
        }
        switchTimelineRef.current = tl;
      }
    } else {
      // Mode 2: Multi-ISO simultaneous recording of every active feed + synchronized LAN trigger
      const maxRtt = Math.max(0, ...feedsRef.current.map((f) => f.device.telemetry.rttMs));
      const syncStartTimestampMs = now + computeSyncStartLeadMs(maxRtt);
      await bridge?.broadcast({
        type: 'record:command',
        action: 'start',
        sessionId: sessionName,
        mode: 'multi-iso',
        takeName: sessionName,
        syncStartTimestampMs,
      });

      for (const feed of feedsRef.current) {
        const stream =
          feed.stream ??
          (feed.canvasEl && typeof feed.canvasEl.captureStream === 'function'
            ? feed.canvasEl.captureStream(30)
            : null);
        if (stream) {
          await attachRecorder(feed.device.id, stream);
        }
      }
    }

    setIsRecording(true);
    setStatusMessage(
      recordingMode === 'switch-pgm'
        ? '模式 1 · 正在录制导播切换画面（自动记录 EDL 切点）'
        : recordingMode === 'multi-iso'
          ? `模式 2 · 正在同步多机位录制（${feedsRef.current.length} 路独立 ISO）`
          : `模式 3 · 正在录制多屏/画中画合成视频（${composite.preset}）`
    );
  }, [composite.preset, isRecording, programId, recordingMode, systemInfo?.ffmpeg.preferredH264Encoder]);

  // Keyboard broadcast shortcuts (1-8 PVW, Space CUT, Shift+Space AUTO, P Photo, R Record)
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement) return;
      if (ev.code === 'Space') {
        ev.preventDefault();
        triggerSwitch(ev.shiftKey ? 'dissolve' : 'cut');
      } else if (ev.key >= '1' && ev.key <= '8') {
        const idx = Number(ev.key) - 1;
        const target = feedsRef.current[idx];
        if (target) {
          setPreviewId(target.device.id);
          setSelectedControlId(target.device.id);
        }
      } else if (ev.key.toLowerCase() === 'p' && programId) {
        void capturePhotoFromDevice(programId);
      } else if (ev.key.toLowerCase() === 'r' && !ev.metaKey && !ev.ctrlKey) {
        void toggleRecording();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [capturePhotoFromDevice, programId, toggleRecording, triggerSwitch]);

  return {
    systemInfo,
    feeds,
    programId,
    previewId,
    selectedControlId,
    recordingMode,
    masterProfile,
    composite,
    isRecording,
    recordingElapsedMs,
    activePhoto,
    statusMessage,
    audioChannels,
    masterGain,
    pgmCanvasRef,
    pvwCanvasRef,
    setProgramId,
    setPreviewId,
    setSelectedControlId,
    setRecordingMode,
    setMasterProfileId,
    syncAllCamerasToProfile,
    setComposite,
    setActivePhoto,
    setStatusMessage,
    setMasterGain,
    updateAudioChannel,
    triggerSwitch,
    addLocalWebcam,
    addScreenCaptureSource,
    capturePhotoFromDevice,
    updateCameraSettings,
    updateBeautySettings,
    toggleRecording,
  };
}
