import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
} from 'react-native';
import { RTCView } from 'react-native-webrtc';
import {
  DEFAULT_BEAUTY_SETTINGS,
  DEFAULT_CAMERA_CAPABILITIES,
  DEFAULT_CAMERA_SETTINGS,
  type BeautyCapabilityDecision,
  type BeautySettings,
  type CameraCapabilities,
  type CameraLens,
  type CameraSettings,
  type ColorProfile,
  type ResolutionOption,
  type TallyState,
} from '@cinelan/protocol';
import {
  CineCameraBridge,
  DEFAULT_LIVE_TELEMETRY,
  type ExtendedCameraSettingsPatch,
  type LiveCameraTelemetry,
  type RecordedClipItem,
} from '../native/CineCameraBridge';
import { CineCameraPreview } from '../native/CineCameraPreview';
import { CineLanMobileClient } from '../services/LanClient';
import { MobileWebRtcPublisher } from '../services/WebRtcPublisher';

type ActiveDial = null | 'fps' | 'shutter' | 'iso' | 'wb' | 'ev' | 'res';
type GuideMode = 'off' | 'thirds' | 'scope239' | 'crosshair' | 'vertical916';
type DrawerTab = null | 'beauty' | 'clips' | 'lan';

const SHUTTER_PRESETS = [24, 48, 50, 60, 100, 120, 250, 500, 1000, 2000];
const ISO_PRESETS = [50, 100, 200, 400, 800, 1600, 3200];
const WB_PRESETS: Array<{ k: number; label: string }> = [
  { k: 2800, label: '钨丝 2800K' },
  { k: 3200, label: '暖白 3200K' },
  { k: 4300, label: '荧光 4300K' },
  { k: 5600, label: '日光 5600K' },
  { k: 6500, label: '阴天 6500K' },
  { k: 7500, label: '阴影 7500K' },
];
const EV_PRESETS = [-2.0, -1.3, -0.7, 0.0, 0.7, 1.3, 2.0];
const ZOOM_PRESETS = [1.0, 2.0, 3.0, 5.0];
const GUIDE_ORDER: GuideMode[] = ['off', 'thirds', 'scope239', 'crosshair', 'vertical916'];
const GUIDE_LABELS: Record<GuideMode, string> = {
  off: '参考线关',
  thirds: '3×3 三分',
  scope239: '2.39:1',
  crosshair: '安全框',
  vertical916: '9:16 竖屏',
};

const LENS_LABELS: Record<CameraLens, string> = {
  'ultra-wide': '0.5x',
  wide: '1x',
  telephoto: '3x',
  front: '前置',
};

function formatTimecode(ms: number, fps: number): string {
  const safeFps = Math.max(24, fps);
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const frames = Math.floor(((ms % 1000) / 1000) * safeFps) % safeFps;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}:${pad(frames)}`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function parseDirectorQr(raw: string): { wsUrl: string; token?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. JSON payload from CineLAN Desktop ConnectModal
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as { wsUrl?: string; token?: string };
      if (obj.wsUrl && obj.wsUrl.startsWith('ws')) {
        return { wsUrl: obj.wsUrl, token: obj.token };
      }
    } catch {
      // fall through
    }
  }

  // 2. Direct ws:// or wss:// URL
  if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) {
    const tokenMatch = trimmed.match(/[?&]token=([^&]+)/i);
    return {
      wsUrl: trimmed.split('?')[0],
      token: tokenMatch ? decodeURIComponent(tokenMatch[1]) : undefined,
    };
  }

  // 3. Companion https://<ip>:9877/cam?token=... -> derive ws://<ip>:9876/ws
  const httpMatch = trimmed.match(/^https?:\/\/([^/:?#]+)(?::(\d+))?/i);
  if (httpMatch) {
    const host = httpMatch[1];
    const tokenMatch = trimmed.match(/[?&]token=([^&]+)/i);
    return {
      wsUrl: `ws://${host}:9876/ws`,
      token: tokenMatch ? decodeURIComponent(tokenMatch[1]) : undefined,
    };
  }

  return null;
}

export const CameraScreen: React.FC<{ onSwitchToDirector: () => void }> = ({
  onSwitchToDirector,
}) => {
  const { width: winW, height: winH } = useWindowDimensions();
  const isLandscape = winW > winH;

  // Hardware & permission states
  const [permissionState, setPermissionState] = useState<'checking' | 'granted' | 'denied'>('checking');
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<CameraCapabilities>(DEFAULT_CAMERA_CAPABILITIES);
  const [settings, setSettings] = useState<CameraSettings>(DEFAULT_CAMERA_SETTINGS);
  const [exposureBias, setExposureBias] = useState<number>(0);
  const [wbTint, setWbTint] = useState<number>(0);
  const [codec, setCodec] = useState<'h264' | 'hevc'>('h264');
  const [beauty, setBeauty] = useState<BeautySettings>(DEFAULT_BEAUTY_SETTINGS);
  const [tierDecision, setTierDecision] = useState<BeautyCapabilityDecision | null>(null);
  const [telemetry, setTelemetry] = useState<LiveCameraTelemetry>(DEFAULT_LIVE_TELEMETRY);

  // Blackmagic HUD interaction state
  const [activeDial, setActiveDial] = useState<ActiveDial>(null);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>(null);
  const [guideMode, setGuideMode] = useState<GuideMode>('thirds');
  const [showMfBar, setShowMfBar] = useState<boolean>(false);
  const [qrScanMode, setQrScanMode] = useState<boolean>(false);
  const [focusReticle, setFocusReticle] = useState<{ x: number; y: number } | null>(null);
  const [shutterFlash, setShutterFlash] = useState<boolean>(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [clips, setClips] = useState<RecordedClipItem[]>([]);

  // LAN Director & WebRTC state
  const [wsUrl, setWsUrl] = useState('ws://192.168.1.100:9876/ws');
  const [lanToken, setLanToken] = useState('');
  const [camName, setCamName] = useState(Platform.OS === 'ios' ? 'iPhone A-Cam' : 'Android A-Cam');
  const [lanStatus, setLanStatus] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const [tally, setTally] = useState<TallyState>('off');
  const [rttMs, setRttMs] = useState<number>(0);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recElapsedMs, setRecElapsedMs] = useState<number>(0);
  const [webrtcStreamUrl, setWebrtcStreamUrl] = useState<string | null>(null);

  const clientRef = useRef<CineLanMobileClient | null>(null);
  const publisherRef = useRef<MobileWebRtcPublisher>(new MobileWebRtcPublisher());
  const settingsRef = useRef<CameraSettings>(settings);
  const beautyRef = useRef<BeautySettings>(beauty);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reticleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recStartLocalRef = useRef<number>(0);
  const viewfinderSizeRef = useRef<{ w: number; h: number }>({ w: winW, h: winH });

  settingsRef.current = settings;
  beautyRef.current = beauty;

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2600);
  }, []);

  const refreshClips = useCallback(async () => {
    const list = await CineCameraBridge.getRecordedClips();
    setClips(list);
  }, []);

  const applyCameraPatch = useCallback(
    (patch: ExtendedCameraSettingsPatch) => {
      setSettings((prev) => ({
        ...prev,
        ...(patch as Partial<CameraSettings>),
      }));
      if (typeof patch.exposureBias === 'number') setExposureBias(patch.exposureBias);
      if (typeof patch.whiteBalanceTint === 'number') setWbTint(patch.whiteBalanceTint);
      if (patch.codec) setCodec(patch.codec);
      void CineCameraBridge.applySettings(patch);
    },
    []
  );

  const applyBeautyPatch = useCallback((patch: Partial<BeautySettings>) => {
    setBeauty((prev) => {
      const next = { ...prev, ...patch };
      void CineCameraBridge.applyBeauty(next);
      return next;
    });
  }, []);

  const bootstrapCamera = useCallback(async () => {
    setPermissionState('checking');
    setSessionError(null);
    const perms = await CineCameraBridge.requestPermissions();
    if (perms.camera !== 'granted') {
      setPermissionState('denied');
      setSessionError('需要相机权限才能启用取景器与拍摄功能');
      return;
    }
    setPermissionState('granted');

    const res = await CineCameraBridge.startSession({
      lens: settingsRef.current.lens,
      width: settingsRef.current.resolution.width,
      height: settingsRef.current.resolution.height,
      fps: settingsRef.current.fps,
      colorProfile: settingsRef.current.colorProfile,
    });
    if (!res.ok) {
      setSessionError(res.error || '相机硬件启动失败');
      return;
    }

    const [caps, tier] = await Promise.all([
      CineCameraBridge.probeCapabilities(),
      CineCameraBridge.evaluateDeviceBeautyTier(),
    ]);
    setCapabilities(caps);
    setTierDecision(tier);
    void refreshClips();
  }, [refreshClips]);

  // Boot native camera hardware on mount
  useEffect(() => {
    void bootstrapCamera();
    return () => {
      void CineCameraBridge.setQrScanning(false);
    };
  }, [bootstrapCamera]);

  // Live hardware telemetry polling (250ms for smooth audio VU & live ISO/shutter/timecode)
  useEffect(() => {
    const timer = setInterval(() => {
      void CineCameraBridge.getLiveTelemetry().then((t) => {
        setTelemetry(t);
        if (t.isRecording) {
          setIsRecording(true);
          setRecElapsedMs(t.recordingDurationMs);
        }
      });
    }, 250);
    return () => clearInterval(timer);
  }, []);

  // Local high-frequency timecode ticker while recording
  useEffect(() => {
    if (!isRecording) {
      setRecElapsedMs(0);
      return;
    }
    if (!recStartLocalRef.current) {
      recStartLocalRef.current = Date.now();
    }
    const timer = setInterval(() => {
      setRecElapsedMs(Date.now() - recStartLocalRef.current);
    }, 80);
    return () => clearInterval(timer);
  }, [isRecording]);

  // Subscribe to native QR scan & recording finished events
  useEffect(() => {
    const unsubRec = CineCameraBridge.subscribeRecordingFinished((info) => {
      setIsRecording(false);
      recStartLocalRef.current = 0;
      void refreshClips();
      if (info.error) {
        showToast(`录制提示: ${info.error}`);
      } else {
        showToast(
          info.savedToPhotos
            ? `已保存原片至相册 (${formatBytes(info.sizeBytes ?? 0)})`
            : `已保存至本地素材库 (${info.fileName ?? 'clip.mov'})`
        );
      }
    });
    return () => {
      unsubRec();
    };
  }, [refreshClips, showToast]);

  const stopLanConnection = useCallback(async () => {
    publisherRef.current.stop();
    setWebrtcStreamUrl(null);
    clientRef.current?.disconnect();
    setLanStatus('disconnected');
    setTally('off');
    await CineCameraBridge.resumeSessionAfterWebRtc();
  }, []);

  const connectToDirector = useCallback(
    (targetUrl: string, tokenOverride?: string) => {
      const cleanUrl = targetUrl.trim();
      if (!cleanUrl.startsWith('ws://') && !cleanUrl.startsWith('wss://')) {
        showToast('请输入有效的 ws:// 导播台地址');
        return;
      }
      setWsUrl(cleanUrl);
      const effectiveToken = tokenOverride !== undefined ? tokenOverride : lanToken;
      if (tokenOverride !== undefined) setLanToken(tokenOverride);

      clientRef.current?.connect({
        wsUrl: cleanUrl,
        name: camName.trim() || 'CineLAN Cam',
        model: Platform.OS === 'ios' ? 'iPhone AVFoundation Pro' : 'Android Camera2 Pro',
        role: 'camera',
        token: effectiveToken.trim() || undefined,
        capabilities,
        settings: settingsRef.current,
        beauty: beautyRef.current,
      });
      setDrawerTab(null);
      showToast(`正在连接导播台 ${cleanUrl}`);
    },
    [camName, capabilities, lanToken, showToast]
  );

  // Subscribe QR code scan -> auto parse & connect!
  useEffect(() => {
    const unsub = CineCameraBridge.subscribeQrScanned((value) => {
      const parsed = parseDirectorQr(value);
      if (!parsed) {
        showToast('已识别二维码，但不是 CineLAN 导播台地址');
        return;
      }
      setQrScanMode(false);
      void CineCameraBridge.setQrScanning(false);
      showToast(`扫码成功，连接 ${parsed.wsUrl}`);
      connectToDirector(parsed.wsUrl, parsed.token ?? '');
    });
    return () => unsub();
  }, [connectToDirector, showToast]);

  // Setup LAN WebSocket client
  useEffect(() => {
    const deviceId = `${Platform.OS}-${Math.random().toString(36).slice(2, 8)}`;
    const client = new CineLanMobileClient(deviceId, {
      onStatusChange: (st) => {
        setLanStatus(st);
        if (st === 'disconnected') {
          publisherRef.current.stop();
          setWebrtcStreamUrl(null);
          void CineCameraBridge.resumeSessionAfterWebRtc();
        }
      },
      onTallyChange: setTally,
      onRemoteSettings: (patch) => {
        applyCameraPatch(patch);
      },
      onRemoteBeauty: (patch) => {
        applyBeautyPatch(patch);
      },
      onRemoteCapturePhoto: (requestId, applyBeautyFlag) => {
        void CineCameraBridge.captureZslPhoto(applyBeautyFlag).then((photo) => {
          if (photo) {
            client.send({
              type: 'camera:photo-result',
              requestId,
              deviceId,
              width: photo.width,
              height: photo.height,
              mimeType: 'image/jpeg',
              base64Data: photo.base64Jpeg,
              timestampMs: Date.now(),
            });
            showToast('已完成远程抓拍并回传导播台');
          }
        });
      },
      onRemoteRecordCommand: (cmd, scheduledLocalStartMs) => {
        if (cmd.action === 'start') {
          const delay = Math.max(0, scheduledLocalStartMs - Date.now());
          setTimeout(() => {
            void CineCameraBridge.startLocalIsoRecording(`${cmd.takeName}_${deviceId}`).then(
              (res) => {
                if (res.ok !== false) {
                  recStartLocalRef.current = Date.now();
                  setIsRecording(true);
                }
                client.send({
                  type: 'record:ack',
                  deviceId,
                  sessionId: cmd.sessionId,
                  action: 'start',
                  ok: res.ok !== false,
                  actualStartMs: Date.now(),
                  filePath: res.filePath,
                  error: res.error,
                });
              }
            );
          }, delay);
        } else {
          void CineCameraBridge.stopLocalIsoRecording().then((info) => {
            setIsRecording(false);
            recStartLocalRef.current = 0;
            void refreshClips();
            client.send({
              type: 'record:ack',
              deviceId,
              sessionId: cmd.sessionId,
              action: 'stop',
              ok: true,
              filePath: info.filePath,
            });
          });
        }
      },
      onDeviceListUpdate: () => {},
      onLatencyUpdate: (rtt) => setRttMs(rtt),
      onWelcome: (directorId) => {
        // Yield native AVCaptureSession cleanly to WebRTC publisher so stream never conflicts
        void (async () => {
          try {
            await CineCameraBridge.pauseSessionForWebRtc();
            const stream = await publisherRef.current.start({
              deviceId,
              directorId,
              width: settingsRef.current.resolution.width,
              height: settingsRef.current.resolution.height,
              fps: Math.min(60, settingsRef.current.fps),
              facing: settingsRef.current.lens === 'front' ? 'user' : 'environment',
              sendSignal: (msg) => client.send(msg),
            });
            const url = (stream as unknown as { toURL?: () => string }).toURL?.() ?? null;
            setWebrtcStreamUrl(url);
            showToast('已接入桌面导播台并开始低延迟推流');
          } catch {
            showToast('WebRTC 推流初始化失败，已恢复本地取景');
            await CineCameraBridge.resumeSessionAfterWebRtc();
          }
        })();
      },
      onWebRtcAnswer: (sdp) => {
        void publisherRef.current.handleAnswer(sdp);
      },
      onWebRtcIce: (candidate) => {
        void publisherRef.current.handleIceCandidate(candidate);
      },
    });
    clientRef.current = client;

    return () => {
      publisherRef.current.stop();
      client.disconnect();
    };
  }, [applyBeautyPatch, applyCameraPatch, refreshClips, showToast]);

  // Tap-to-focus & exposure metering on live viewfinder
  const handleViewfinderPress = (e: GestureResponderEvent) => {
    if (activeDial) {
      setActiveDial(null);
      return;
    }
    const { locationX, locationY } = e.nativeEvent;
    const { w, h } = viewfinderSizeRef.current;
    if (w <= 0 || h <= 0) return;

    const normX = Math.max(0, Math.min(1, locationX / w));
    const normY = Math.max(0, Math.min(1, locationY / h));
    setFocusReticle({ x: locationX, y: locationY });
    if (reticleTimerRef.current) clearTimeout(reticleTimerRef.current);
    reticleTimerRef.current = setTimeout(() => setFocusReticle(null), 1600);

    setSettings((prev) => ({ ...prev, autoFocus: true }));
    void CineCameraBridge.focusAtPoint(normX, normY);
  };

  // Start / Stop real native recording
  const handleToggleRecord = async () => {
    if (webrtcStreamUrl) {
      showToast('当前正在向导播台推流，请在电脑端导播台点击录制或先断开推流');
      return;
    }
    if (isRecording) {
      const res = await CineCameraBridge.stopLocalIsoRecording();
      setIsRecording(false);
      recStartLocalRef.current = 0;
      void refreshClips();
      if (res.error) {
        showToast(`停止录制提示: ${res.error}`);
      } else {
        showToast(res.savedToPhotos ? '视频已保存到系统相册与素材库' : '视频已保存到素材库');
      }
      return;
    }
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    const res = await CineCameraBridge.startLocalIsoRecording(`CINELAN_${stamp}`);
    if (res.ok === false) {
      showToast(res.error || '无法启动录制');
    } else {
      recStartLocalRef.current = Date.now();
      setIsRecording(true);
    }
  };

  // Capture real full-res photo (with Metal beauty when enabled)
  const handleCapturePhoto = async () => {
    if (webrtcStreamUrl) {
      showToast('推流模式下请从电脑导播台触发抓拍');
      return;
    }
    setShutterFlash(true);
    setTimeout(() => setShutterFlash(false), 120);
    const photo = await CineCameraBridge.captureZslPhoto(beauty.enabled);
    if (!photo) {
      showToast('拍照失败：请确认相机已就绪');
      return;
    }
    void refreshClips();
    showToast(
      photo.savedToPhotos
        ? `已拍 ${photo.width}×${photo.height} 并存入相册${beauty.enabled ? ' (Metal美颜)' : ''}`
        : `已拍 ${photo.width}×${photo.height} (${photo.fileName ?? 'photo.jpg'})`
    );
  };

  const handleToggleQrScan = () => {
    const next = !qrScanMode;
    setQrScanMode(next);
    setDrawerTab(null);
    setActiveDial(null);
    void CineCameraBridge.setQrScanning(next);
    if (next) {
      showToast('请将取景框对准电脑导播台的二维码');
    }
  };

  const cycleGuideMode = () => {
    const idx = GUIDE_ORDER.indexOf(guideMode);
    const next = GUIDE_ORDER[(idx + 1) % GUIDE_ORDER.length];
    setGuideMode(next);
    showToast(`构图参考线: ${GUIDE_LABELS[next]}`);
  };

  const displayedIso = settings.autoExposure ? telemetry.iso : settings.iso;
  const displayedShutter = settings.autoExposure
    ? telemetry.shutterDenominator
    : settings.shutterDenominator;
  const displayedWb = settings.autoWhiteBalance
    ? telemetry.whiteBalanceKelvin
    : settings.whiteBalanceKelvin;
  const displayedFocus = settings.autoFocus ? telemetry.lensPosition : settings.focusDistance;

  // Audio VU bar ratio (0..1) from -60dBFS .. 0dBFS
  const vuRatio = Math.max(0.04, Math.min(1, (telemetry.audioLevelDb + 60) / 60));

  const tallyBorderColor =
    tally === 'program'
      ? '#ef4444'
      : tally === 'preview'
        ? '#22c55e'
        : isRecording
          ? '#dc2626'
          : 'transparent';

  const availableLenses = useMemo<CameraLens[]>(
    () => (capabilities.lenses.length ? capabilities.lenses : ['ultra-wide', 'wide', 'telephoto', 'front']),
    [capabilities.lenses]
  );

  const toggleDial = (d: ActiveDial) => {
    setDrawerTab(null);
    setActiveDial((prev) => (prev === d ? null : d));
  };

  return (
    <View style={[styles.root, { borderColor: tallyBorderColor }]}>
      {/* 1. FULL-BLEED LIVE NATIVE CAMERA VIEWFINDER */}
      <Pressable
        style={StyleSheet.absoluteFill}
        onLayout={(e) => {
          viewfinderSizeRef.current = {
            w: e.nativeEvent.layout.width,
            h: e.nativeEvent.layout.height,
          };
        }}
        onPress={handleViewfinderPress}
      >
        {webrtcStreamUrl ? (
          <RTCView
            streamURL={webrtcStreamUrl}
            style={StyleSheet.absoluteFill}
            objectFit="cover"
            mirror={settings.lens === 'front'}
          />
        ) : (
          <CineCameraPreview style={StyleSheet.absoluteFill} resizeMode="cover" />
        )}

        {/* Frame Guides Overlay */}
        {guideMode === 'thirds' && (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <View style={[styles.gridLineH, { top: '33.33%' }]} />
            <View style={[styles.gridLineH, { top: '66.66%' }]} />
            <View style={[styles.gridLineV, { left: '33.33%' }]} />
            <View style={[styles.gridLineV, { left: '66.66%' }]} />
          </View>
        )}
        {guideMode === 'crosshair' && (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.centerBox]}>
            <View style={styles.safeAreaBox} />
            <View style={styles.crosshairH} />
            <View style={styles.crosshairV} />
          </View>
        )}
        {guideMode === 'scope239' && (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <View style={[styles.scopeBar, { top: 0, height: isLandscape ? '12%' : '22%' }]} />
            <View style={[styles.scopeBar, { bottom: 0, height: isLandscape ? '12%' : '22%' }]} />
          </View>
        )}
        {guideMode === 'vertical916' && (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.centerBox]}>
            <View style={styles.verticalGuideFrame} />
          </View>
        )}

        {/* Tap-to-Focus Blackmagic Amber Corner Reticle */}
        {focusReticle && (
          <View
            pointerEvents="none"
            style={[
              styles.focusReticle,
              { left: focusReticle.x - 34, top: focusReticle.y - 34 },
            ]}
          >
            <View style={[styles.reticleCorner, styles.rcTL]} />
            <View style={[styles.reticleCorner, styles.rcTR]} />
            <View style={[styles.reticleCorner, styles.rcBL]} />
            <View style={[styles.reticleCorner, styles.rcBR]} />
            <Text style={styles.reticleText}>AF</Text>
          </View>
        )}

        {/* QR Code Scanner Target Overlay */}
        {qrScanMode && (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.centerBox]}>
            <View style={styles.qrFrame}>
              <View style={[styles.reticleCorner, styles.rcTL]} />
              <View style={[styles.reticleCorner, styles.rcTR]} />
              <View style={[styles.reticleCorner, styles.rcBL]} />
              <View style={[styles.reticleCorner, styles.rcBR]} />
            </View>
            <Text style={styles.qrHint}>对准电脑导播台二维码自动配对连接</Text>
          </View>
        )}

        {/* Shutter Flash Feedback */}
        {shutterFlash && <View pointerEvents="none" style={styles.shutterFlashOverlay} />}
      </Pressable>

      {/* Permission / Hardware Error Overlay */}
      {permissionState !== 'granted' && (
        <View style={styles.permissionOverlay}>
          {permissionState === 'checking' ? (
            <>
              <ActivityIndicator size="large" color="#f59e0b" />
              <Text style={styles.permissionTitle}>正在初始化原生电影机硬件…</Text>
            </>
          ) : (
            <>
              <Text style={styles.permissionTitle}>需要相机与麦克风权限</Text>
              <Text style={styles.permissionSub}>
                {sessionError ?? '请授权访问相机以启用实时取景、手动曝光控制和本地录制。'}
              </Text>
              <Pressable style={styles.permissionBtn} onPress={() => void bootstrapCamera()}>
                <Text style={styles.permissionBtnText}>重新请求权限</Text>
              </Pressable>
            </>
          )}
        </View>
      )}

      {/* 2. BLACKMAGIC TOP CINEMA TELEMETRY & PARAMETER STRIP */}
      <View style={styles.topHudWrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.topHudBar}
        >
          <Pressable
            style={[styles.paramCell, activeDial === 'fps' && styles.paramCellActive]}
            onPress={() => toggleDial('fps')}
          >
            <Text style={styles.paramLabel}>FPS</Text>
            <Text style={styles.paramValue}>{settings.fps}</Text>
          </Pressable>

          <Pressable
            style={[styles.paramCell, activeDial === 'shutter' && styles.paramCellActive]}
            onPress={() => toggleDial('shutter')}
          >
            <Text style={styles.paramLabel}>
              SHUTTER {settings.autoExposure ? 'A' : 'M'}
            </Text>
            <Text style={[styles.paramValue, !settings.autoExposure && styles.paramManual]}>
              1/{displayedShutter}
            </Text>
          </Pressable>

          <Pressable
            style={[styles.paramCell, activeDial === 'iso' && styles.paramCellActive]}
            onPress={() => toggleDial('iso')}
          >
            <Text style={styles.paramLabel}>ISO {settings.autoExposure ? 'A' : 'M'}</Text>
            <Text style={[styles.paramValue, !settings.autoExposure && styles.paramManual]}>
              {displayedIso}
            </Text>
          </Pressable>

          <Pressable
            style={[styles.paramCell, activeDial === 'wb' && styles.paramCellActive]}
            onPress={() => toggleDial('wb')}
          >
            <Text style={styles.paramLabel}>
              WB {settings.autoWhiteBalance ? 'A' : 'M'}
            </Text>
            <Text style={[styles.paramValue, !settings.autoWhiteBalance && styles.paramManual]}>
              {displayedWb}K
            </Text>
          </Pressable>

          <Pressable
            style={[styles.paramCell, activeDial === 'ev' && styles.paramCellActive]}
            onPress={() => toggleDial('ev')}
          >
            <Text style={styles.paramLabel}>EV</Text>
            <Text style={styles.paramValue}>
              {exposureBias >= 0 ? `+${exposureBias.toFixed(1)}` : exposureBias.toFixed(1)}
            </Text>
          </Pressable>

          <Pressable
            style={[styles.paramCell, activeDial === 'res' && styles.paramCellActive]}
            onPress={() => toggleDial('res')}
          >
            <Text style={styles.paramLabel}>
              {settings.colorProfile === 'apple-log' ? 'APPLE LOG' : codec.toUpperCase()}
            </Text>
            <Text style={styles.paramValue}>
              {settings.resolution.width >= 3840
                ? '4K'
                : settings.resolution.width >= 1920
                  ? '1080P'
                  : '720P'}
            </Text>
          </Pressable>
        </ScrollView>

        {/* Second slim status row: SMPTE Timecode + Audio VU + Storage + Battery + Tally/LAN */}
        <View style={styles.subStatusRow}>
          <View style={[styles.tcBadge, isRecording && styles.tcBadgeRec]}>
            <View style={[styles.recDot, isRecording && styles.recDotLive]} />
            <Text style={[styles.tcText, isRecording && styles.tcTextRec]}>
              {formatTimecode(recElapsedMs, settings.fps)}
            </Text>
          </View>

          {/* Real-time Audio dBFS Meter */}
          <View style={styles.vuWrap}>
            <Text style={styles.vuLabel}>CH1/2</Text>
            <View style={styles.vuTrack}>
              <View
                style={[
                  styles.vuFill,
                  {
                    width: `${Math.round(vuRatio * 100)}%`,
                    backgroundColor:
                      vuRatio > 0.88 ? '#ef4444' : vuRatio > 0.72 ? '#f59e0b' : '#22c55e',
                  },
                ]}
              />
            </View>
          </View>

          <View style={styles.sysBadges}>
            {tally !== 'off' && (
              <View
                style={[
                  styles.tallyPill,
                  tally === 'program' ? styles.tallyPgm : styles.tallyPvw,
                ]}
              >
                <Text style={styles.tallyPillText}>
                  {tally === 'program' ? 'PGM' : 'PVW'}
                </Text>
              </View>
            )}
            {lanStatus === 'connected' && (
              <Text style={styles.sysTextCyan}>LAN {rttMs}ms</Text>
            )}
            <Text style={styles.sysText}>{telemetry.freeStorageGB.toFixed(1)}GB</Text>
            <Text
              style={[
                styles.sysText,
                telemetry.batteryPercent <= 20 && { color: '#ef4444' },
              ]}
            >
              {telemetry.batteryPercent}%
            </Text>
          </View>
        </View>

        {/* 3. CONTEXTUAL BLACKMAGIC DIAL TRAY (Expands under top bar on tap) */}
        {activeDial && (
          <View style={styles.dialTray}>
            {activeDial === 'fps' && (
              <View style={styles.dialRow}>
                {(capabilities.fpsOptions.length ? capabilities.fpsOptions : [24, 25, 30, 60]).map(
                  (fpsOpt) => (
                    <Pressable
                      key={fpsOpt}
                      style={[styles.dialChip, settings.fps === fpsOpt && styles.dialChipActive]}
                      onPress={() => applyCameraPatch({ fps: fpsOpt })}
                    >
                      <Text style={styles.dialChipText}>{fpsOpt} fps</Text>
                    </Pressable>
                  )
                )}
              </View>
            )}

            {activeDial === 'shutter' && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dialRow}>
                <Pressable
                  style={[styles.dialChip, settings.autoExposure && styles.dialChipActive]}
                  onPress={() => applyCameraPatch({ autoExposure: true })}
                >
                  <Text style={styles.dialChipText}>AUTO</Text>
                </Pressable>
                <Pressable
                  style={styles.dialChip}
                  onPress={() =>
                    applyCameraPatch({
                      autoExposure: false,
                      shutterDenominator: settings.fps * 2,
                      iso: displayedIso,
                    })
                  }
                >
                  <Text style={[styles.dialChipText, { color: '#38bdf8' }]}>
                    180° (1/{settings.fps * 2})
                  </Text>
                </Pressable>
                {SHUTTER_PRESETS.map((denom) => (
                  <Pressable
                    key={denom}
                    style={[
                      styles.dialChip,
                      !settings.autoExposure && settings.shutterDenominator === denom && styles.dialChipActive,
                    ]}
                    onPress={() =>
                      applyCameraPatch({
                        autoExposure: false,
                        shutterDenominator: denom,
                        iso: displayedIso,
                      })
                    }
                  >
                    <Text style={styles.dialChipText}>1/{denom}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}

            {activeDial === 'iso' && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dialRow}>
                <Pressable
                  style={[styles.dialChip, settings.autoExposure && styles.dialChipActive]}
                  onPress={() => applyCameraPatch({ autoExposure: true })}
                >
                  <Text style={styles.dialChipText}>AUTO</Text>
                </Pressable>
                <Pressable
                  style={styles.dialChip}
                  onPress={() =>
                    applyCameraPatch({
                      autoExposure: false,
                      iso: Math.max(capabilities.isoRange[0], displayedIso - 50),
                      shutterDenominator: displayedShutter,
                    })
                  }
                >
                  <Text style={styles.dialChipText}>-50</Text>
                </Pressable>
                {ISO_PRESETS.filter(
                  (v) => v >= capabilities.isoRange[0] && v <= capabilities.isoRange[1]
                ).map((isoVal) => (
                  <Pressable
                    key={isoVal}
                    style={[
                      styles.dialChip,
                      !settings.autoExposure && Math.abs(settings.iso - isoVal) < 25 && styles.dialChipActive,
                    ]}
                    onPress={() =>
                      applyCameraPatch({
                        autoExposure: false,
                        iso: isoVal,
                        shutterDenominator: displayedShutter,
                      })
                    }
                  >
                    <Text style={styles.dialChipText}>{isoVal}</Text>
                  </Pressable>
                ))}
                <Pressable
                  style={styles.dialChip}
                  onPress={() =>
                    applyCameraPatch({
                      autoExposure: false,
                      iso: Math.min(capabilities.isoRange[1], displayedIso + 50),
                      shutterDenominator: displayedShutter,
                    })
                  }
                >
                  <Text style={styles.dialChipText}>+50</Text>
                </Pressable>
              </ScrollView>
            )}

            {activeDial === 'wb' && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dialRow}>
                <Pressable
                  style={[styles.dialChip, settings.autoWhiteBalance && styles.dialChipActive]}
                  onPress={() => applyCameraPatch({ autoWhiteBalance: true })}
                >
                  <Text style={styles.dialChipText}>AWB</Text>
                </Pressable>
                {WB_PRESETS.map((item) => (
                  <Pressable
                    key={item.k}
                    style={[
                      styles.dialChip,
                      !settings.autoWhiteBalance &&
                        Math.abs(settings.whiteBalanceKelvin - item.k) < 150 &&
                        styles.dialChipActive,
                    ]}
                    onPress={() =>
                      applyCameraPatch({
                        autoWhiteBalance: false,
                        whiteBalanceKelvin: item.k,
                        whiteBalanceTint: wbTint,
                      })
                    }
                  >
                    <Text style={styles.dialChipText}>{item.label}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}

            {activeDial === 'ev' && (
              <View style={styles.dialRow}>
                {EV_PRESETS.map((val) => (
                  <Pressable
                    key={val}
                    style={[
                      styles.dialChip,
                      Math.abs(exposureBias - val) < 0.15 && styles.dialChipActive,
                    ]}
                    onPress={() => applyCameraPatch({ exposureBias: val })}
                  >
                    <Text style={styles.dialChipText}>
                      {val > 0 ? `+${val.toFixed(1)}` : val.toFixed(1)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}

            {activeDial === 'res' && (
              <View style={{ gap: 8 }}>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dialRow}>
                  {capabilities.resolutions.map((r: ResolutionOption) => (
                    <Pressable
                      key={r.label}
                      style={[
                        styles.dialChip,
                        settings.resolution.width === r.width && styles.dialChipActive,
                      ]}
                      onPress={() => applyCameraPatch({ resolution: r })}
                    >
                      <Text style={styles.dialChipText}>{r.label}</Text>
                    </Pressable>
                  ))}
                  {(['h264', 'hevc'] as const).map((c) => (
                    <Pressable
                      key={c}
                      style={[styles.dialChip, codec === c && styles.dialChipActive]}
                      onPress={() => applyCameraPatch({ codec: c })}
                    >
                      <Text style={styles.dialChipText}>{c.toUpperCase()}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.dialRow}>
                  {(
                    [
                      { id: 'rec709', label: 'Rec.709' },
                      { id: 'hdr10', label: 'HLG HDR' },
                      ...(capabilities.supportsAppleLog
                        ? [{ id: 'apple-log' as ColorProfile, label: 'Apple Log' }]
                        : []),
                    ] as Array<{ id: ColorProfile; label: string }>
                  ).map((cp) => (
                    <Pressable
                      key={cp.id}
                      style={[
                        styles.dialChip,
                        settings.colorProfile === cp.id && styles.dialChipActive,
                      ]}
                      onPress={() => applyCameraPatch({ colorProfile: cp.id })}
                    >
                      <Text style={styles.dialChipText}>{cp.label}</Text>
                    </Pressable>
                  ))}
                  {(
                    [
                      { id: 'off', label: '防抖关' },
                      { id: 'standard', label: '标准防抖' },
                      { id: 'cinematic', label: '电影级防抖' },
                    ] as const
                  ).map((st) => (
                    <Pressable
                      key={st.id}
                      style={[
                        styles.dialChip,
                        settings.stabilization === st.id && styles.dialChipActive,
                      ]}
                      onPress={() => applyCameraPatch({ stabilization: st.id })}
                    >
                      <Text style={styles.dialChipText}>{st.label}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            )}
          </View>
        )}
      </View>

      {/* Floating Toast Notification */}
      {toastMsg && (
        <View pointerEvents="none" style={styles.toastBanner}>
          <Text style={styles.toastText}>{toastMsg}</Text>
        </View>
      )}

      {/* 4. BLACKMAGIC BOTTOM CINEMA CONTROL DECK */}
      <View style={styles.bottomDeck}>
        {/* Manual Focus Rack Strip (toggled by MF button) */}
        {showMfBar && (
          <View style={styles.mfBar}>
            <Text style={styles.mfLabel}>MF {Math.round(displayedFocus * 100)}%</Text>
            <View style={styles.mfSteps}>
              {[0.0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1.0].map((pos) => (
                <Pressable
                  key={pos}
                  style={[
                    styles.mfTick,
                    !settings.autoFocus && Math.abs(settings.focusDistance - pos) < 0.08 && styles.mfTickActive,
                  ]}
                  onPress={() => applyCameraPatch({ autoFocus: false, focusDistance: pos })}
                >
                  <Text style={styles.mfTickText}>
                    {pos === 0 ? '近' : pos === 1 ? '∞' : `${Math.round(pos * 10)}`}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Pressable
              style={[styles.mfAutoBtn, settings.autoFocus && styles.mfAutoBtnActive]}
              onPress={() => applyCameraPatch({ autoFocus: true })}
            >
              <Text style={styles.mfAutoText}>AF</Text>
            </Pressable>
          </View>
        )}

        {/* Lens & Zoom Switcher Row */}
        <View style={styles.lensZoomRow}>
          <View style={styles.lensGroup}>
            {availableLenses.map((l) => (
              <Pressable
                key={l}
                style={[styles.lensPill, settings.lens === l && styles.lensPillActive]}
                onPress={() => applyCameraPatch({ lens: l, zoom: 1.0 })}
              >
                <Text
                  style={[
                    styles.lensPillText,
                    settings.lens === l && styles.lensPillTextActive,
                  ]}
                >
                  {LENS_LABELS[l] ?? l}
                </Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.zoomGroup}>
            {ZOOM_PRESETS.map((z) => (
              <Pressable
                key={z}
                style={[
                  styles.zoomPill,
                  Math.abs(telemetry.zoom - z) < 0.25 && styles.zoomPillActive,
                ]}
                onPress={() => {
                  void CineCameraBridge.setZoom(z);
                  setSettings((prev) => ({ ...prev, zoom: z }));
                }}
              >
                <Text style={styles.zoomPillText}>{z}x</Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* Primary Cinema Transport & Pro Tools Row */}
        <View style={styles.transportRow}>
          {/* Left Quick Cinema Controls */}
          <View style={styles.toolGroup}>
            <Pressable
              style={[styles.toolBtn, showMfBar && styles.toolBtnAmber]}
              onPress={() => setShowMfBar((v) => !v)}
            >
              <Text style={styles.toolBtnText}>{settings.autoFocus ? 'AF' : 'MF'}</Text>
            </Pressable>
            <Pressable
              style={[styles.toolBtn, settings.torch && styles.toolBtnAmber]}
              onPress={() => applyCameraPatch({ torch: !settings.torch })}
            >
              <Text style={styles.toolBtnText}>补光</Text>
            </Pressable>
            <Pressable
              style={[styles.toolBtn, guideMode !== 'off' && styles.toolBtnAmber]}
              onPress={cycleGuideMode}
            >
              <Text style={styles.toolBtnText}>参考线</Text>
            </Pressable>
            <Pressable
              style={[styles.toolBtn, beauty.enabled && styles.toolBtnCyan]}
              onPress={() => {
                setActiveDial(null);
                setDrawerTab('beauty');
              }}
            >
              <Text style={styles.toolBtnText}>美颜</Text>
            </Pressable>
          </View>

          {/* Center Record + Photo Shutter */}
          <View style={styles.shutterCluster}>
            <Pressable style={styles.photoBtn} onPress={() => void handleCapturePhoto()}>
              <Text style={styles.photoBtnText}>拍照</Text>
            </Pressable>

            <Pressable
              style={[styles.recRing, isRecording && styles.recRingActive]}
              onPress={() => void handleToggleRecord()}
            >
              <View style={[styles.recCore, isRecording && styles.recCoreStop]} />
            </Pressable>
          </View>

          {/* Right Clips / QR / LAN / Director Switch */}
          <View style={styles.toolGroup}>
            <Pressable
              style={styles.toolBtn}
              onPress={() => {
                setActiveDial(null);
                void refreshClips();
                setDrawerTab('clips');
              }}
            >
              <Text style={styles.toolBtnText}>素材({clips.length})</Text>
            </Pressable>
            <Pressable
              style={[styles.toolBtn, qrScanMode && styles.toolBtnAmber]}
              onPress={handleToggleQrScan}
            >
              <Text style={styles.toolBtnText}>{qrScanMode ? '取消扫' : '扫码连'}</Text>
            </Pressable>
            <Pressable
              style={[
                styles.toolBtn,
                lanStatus === 'connected' ? styles.toolBtnGreen : styles.toolBtnBlue,
              ]}
              onPress={() => {
                setActiveDial(null);
                setDrawerTab('lan');
              }}
            >
              <Text style={styles.toolBtnText}>
                {lanStatus === 'connected' ? '已联机' : '联机'}
              </Text>
            </Pressable>
            <Pressable
              style={styles.toolBtnDirector}
              onPress={() => {
                void stopLanConnection();
                onSwitchToDirector();
              }}
            >
              <Text style={styles.toolBtnText}>导播台</Text>
            </Pressable>
          </View>
        </View>
      </View>

      {/* 5. DRAWER MODALS: METAL BEAUTY / CLIPS LIBRARY / LAN DIRECTOR CONNECTION */}
      <Modal
        visible={drawerTab !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setDrawerTab(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {drawerTab === 'beauty'
                  ? `人像美颜引擎 (${tierDecision?.tier ?? 'T1'} · Metal GPU)`
                  : drawerTab === 'clips'
                    ? `本机素材库 (${clips.length})`
                    : '局域网 / 热点连接电脑导播台'}
              </Text>
              <Pressable style={styles.modalCloseBtn} onPress={() => setDrawerTab(null)}>
                <Text style={styles.modalCloseText}>完成</Text>
              </Pressable>
            </View>

            {drawerTab === 'beauty' && (
              <ScrollView contentContainerStyle={styles.modalBody}>
                <View style={styles.switchRow}>
                  <Text style={styles.fieldLabel}>启用 Metal 美颜管线（拍照即刻生效）</Text>
                  <Pressable
                    style={[styles.togglePill, beauty.enabled && styles.togglePillOn]}
                    onPress={() => applyBeautyPatch({ enabled: !beauty.enabled })}
                  >
                    <Text style={styles.togglePillText}>{beauty.enabled ? '已开启' : '已关闭'}</Text>
                  </Pressable>
                </View>

                <View style={styles.stepperBlock}>
                  <Text style={styles.fieldLabel}>皮肤美白: {beauty.skinWhitening}</Text>
                  <View style={styles.dialRow}>
                    {[0, 20, 40, 60, 80, 100].map((v) => (
                      <Pressable
                        key={v}
                        style={[
                          styles.dialChip,
                          beauty.skinWhitening === v && styles.dialChipActive,
                        ]}
                        onPress={() => applyBeautyPatch({ enabled: true, skinWhitening: v })}
                      >
                        <Text style={styles.dialChipText}>{v}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.stepperBlock}>
                  <Text style={styles.fieldLabel}>保边磨皮: {beauty.skinSmoothing}</Text>
                  <View style={styles.dialRow}>
                    {[0, 20, 40, 60, 80, 100].map((v) => (
                      <Pressable
                        key={v}
                        style={[
                          styles.dialChip,
                          beauty.skinSmoothing === v && styles.dialChipActive,
                        ]}
                        onPress={() => applyBeautyPatch({ enabled: true, skinSmoothing: v })}
                      >
                        <Text style={styles.dialChipText}>{v}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={styles.stepperBlock}>
                  <Text style={styles.fieldLabel}>肤色冷暖: {beauty.warmth}</Text>
                  <View style={styles.dialRow}>
                    {[-20, -10, 0, 10, 20, 35].map((v) => (
                      <Pressable
                        key={v}
                        style={[styles.dialChip, beauty.warmth === v && styles.dialChipActive]}
                        onPress={() => applyBeautyPatch({ enabled: true, warmth: v })}
                      >
                        <Text style={styles.dialChipText}>{v > 0 ? `+${v}` : `${v}`}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              </ScrollView>
            )}

            {drawerTab === 'clips' && (
              <ScrollView contentContainerStyle={styles.modalBody}>
                {clips.length === 0 ? (
                  <Text style={styles.emptyText}>
                    暂无录制素材。关闭面板后点击红色 REC 键录像或「拍照」键，素材会自动保存至系统相册与此处。
                  </Text>
                ) : (
                  clips.map((clip) => (
                    <View key={clip.filePath} style={styles.clipCard}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={styles.clipName}>
                          [{clip.type === 'video' ? '视频' : '照片'}] {clip.fileName}
                        </Text>
                        <Text style={styles.clipMeta}>
                          {formatBytes(clip.sizeBytes)}
                          {clip.type === 'video' && clip.durationSec > 0
                            ? ` · ${clip.durationSec.toFixed(1)}s`
                            : ''}
                        </Text>
                      </View>
                      <Pressable
                        style={styles.deleteBtn}
                        onPress={() => {
                          Alert.alert('删除素材', `确认删除 ${clip.fileName}？`, [
                            { text: '取消', style: 'cancel' },
                            {
                              text: '删除',
                              style: 'destructive',
                              onPress: () => {
                                void CineCameraBridge.deleteRecordedClip(clip.filePath).then(() =>
                                  refreshClips()
                                );
                              },
                            },
                          ]);
                        }}
                      >
                        <Text style={styles.deleteBtnText}>删除</Text>
                      </Pressable>
                    </View>
                  ))
                )}
              </ScrollView>
            )}

            {drawerTab === 'lan' && (
              <ScrollView contentContainerStyle={styles.modalBody}>
                <Text style={styles.fieldHint}>
                  确保手机与电脑连接同一 Wi-Fi 或同一手机热点。可直接点击下方「扫码连接」扫描桌面导播台二维码。
                </Text>

                <Text style={styles.fieldLabel}>导播台信令地址 (WebSocket)</Text>
                <TextInput
                  style={styles.input}
                  value={wsUrl}
                  onChangeText={setWsUrl}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="ws://192.168.x.x:9876/ws"
                  placeholderTextColor="#64748b"
                />

                <View style={styles.inputPair}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.fieldLabel}>本机位名称</Text>
                    <TextInput
                      style={styles.input}
                      value={camName}
                      onChangeText={setCamName}
                      placeholder="iPhone A-Cam"
                      placeholderTextColor="#64748b"
                    />
                  </View>
                  <View style={{ width: 120 }}>
                    <Text style={styles.fieldLabel}>配对 Token (可选)</Text>
                    <TextInput
                      style={styles.input}
                      value={lanToken}
                      onChangeText={setLanToken}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder="留空或扫码"
                      placeholderTextColor="#64748b"
                    />
                  </View>
                </View>

                <View style={styles.lanActionRow}>
                  <Pressable style={styles.qrLaunchBtn} onPress={handleToggleQrScan}>
                    <Text style={styles.lanBtnText}>扫码自动连接</Text>
                  </Pressable>
                  <Pressable
                    style={[
                      styles.lanConnectBtn,
                      lanStatus === 'connected' && styles.lanDisconnectBtn,
                    ]}
                    onPress={() => {
                      if (lanStatus === 'connected' || lanStatus === 'connecting') {
                        void stopLanConnection();
                      } else {
                        connectToDirector(wsUrl);
                      }
                    }}
                  >
                    <Text style={styles.lanBtnText}>
                      {lanStatus === 'connected'
                        ? '断开导播台'
                        : lanStatus === 'connecting'
                          ? '连接中…'
                          : '立即连接推流'}
                    </Text>
                  </Pressable>
                </View>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
    borderWidth: 3,
  },
  centerBox: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridLineH: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  gridLineV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  safeAreaBox: {
    width: '80%',
    height: '76%',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
  },
  crosshairH: {
    position: 'absolute',
    width: 28,
    height: 1.5,
    backgroundColor: 'rgba(245,158,11,0.85)',
  },
  crosshairV: {
    position: 'absolute',
    width: 1.5,
    height: 28,
    backgroundColor: 'rgba(245,158,11,0.85)',
  },
  scopeBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    backgroundColor: 'rgba(0,0,0,0.68)',
  },
  verticalGuideFrame: {
    width: '48%',
    height: '82%',
    borderWidth: 1.5,
    borderColor: 'rgba(56,189,248,0.65)',
  },
  focusReticle: {
    position: 'absolute',
    width: 68,
    height: 68,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reticleCorner: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderColor: '#f59e0b',
  },
  rcTL: { top: 0, left: 0, borderTopWidth: 2, borderLeftWidth: 2 },
  rcTR: { top: 0, right: 0, borderTopWidth: 2, borderRightWidth: 2 },
  rcBL: { bottom: 0, left: 0, borderBottomWidth: 2, borderLeftWidth: 2 },
  rcBR: { bottom: 0, right: 0, borderBottomWidth: 2, borderRightWidth: 2 },
  reticleText: {
    color: '#f59e0b',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  qrFrame: {
    width: 220,
    height: 220,
    backgroundColor: 'rgba(0,0,0,0.12)',
  },
  qrHint: {
    marginTop: 14,
    color: '#f8fafc',
    fontSize: 13,
    fontWeight: '700',
    backgroundColor: 'rgba(7,9,13,0.78)',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    overflow: 'hidden',
  },
  shutterFlashOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(255,255,255,0.65)',
  },
  permissionOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(7,9,13,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    gap: 12,
    zIndex: 50,
  },
  permissionTitle: {
    color: '#f8fafc',
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'center',
  },
  permissionSub: {
    color: '#94a3b8',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 20,
  },
  permissionBtn: {
    marginTop: 8,
    backgroundColor: '#f59e0b',
    paddingHorizontal: 22,
    paddingVertical: 11,
    borderRadius: 10,
  },
  permissionBtnText: {
    color: '#07090d',
    fontSize: 14,
    fontWeight: '800',
  },
  topHudWrap: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 46 : 12,
    left: 10,
    right: 10,
    gap: 6,
    zIndex: 20,
  },
  topHudBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 4,
    paddingHorizontal: 6,
    backgroundColor: 'rgba(7,9,13,0.78)',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.22)',
  },
  paramCell: {
    minWidth: 62,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 7,
    alignItems: 'center',
    backgroundColor: 'rgba(15,23,42,0.55)',
  },
  paramCellActive: {
    backgroundColor: 'rgba(245,158,11,0.24)',
    borderWidth: 1,
    borderColor: '#f59e0b',
  },
  paramLabel: {
    color: '#94a3b8',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  paramValue: {
    color: '#f8fafc',
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  paramManual: {
    color: '#fbbf24',
  },
  subStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    backgroundColor: 'rgba(7,9,13,0.7)',
    borderRadius: 8,
  },
  tcBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: 'rgba(15,23,42,0.85)',
  },
  tcBadgeRec: {
    backgroundColor: 'rgba(153,27,27,0.88)',
  },
  recDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#64748b',
  },
  recDotLive: {
    backgroundColor: '#ef4444',
  },
  tcText: {
    color: '#e2e8f0',
    fontSize: 12,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    letterSpacing: 0.5,
  },
  tcTextRec: {
    color: '#ffffff',
  },
  vuWrap: {
    flex: 1,
    maxWidth: 120,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  vuLabel: {
    color: '#94a3b8',
    fontSize: 9,
    fontWeight: '800',
  },
  vuTrack: {
    flex: 1,
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(51,65,85,0.8)',
    overflow: 'hidden',
  },
  vuFill: {
    height: '100%',
    borderRadius: 3,
  },
  sysBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  tallyPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  tallyPgm: {
    backgroundColor: '#dc2626',
  },
  tallyPvw: {
    backgroundColor: '#16a34a',
  },
  tallyPillText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '900',
  },
  sysText: {
    color: '#cbd5e1',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  sysTextCyan: {
    color: '#38bdf8',
    fontSize: 11,
    fontWeight: '800',
  },
  dialTray: {
    backgroundColor: 'rgba(7,9,13,0.88)',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.45)',
    padding: 8,
  },
  dialRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dialChip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 7,
    backgroundColor: '#161e2e',
    borderWidth: 1,
    borderColor: '#334155',
  },
  dialChipActive: {
    backgroundColor: '#78350f',
    borderColor: '#f59e0b',
  },
  dialChipText: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  toastBanner: {
    position: 'absolute',
    alignSelf: 'center',
    top: '44%',
    backgroundColor: 'rgba(7,9,13,0.86)',
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.55)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    zIndex: 30,
  },
  toastText: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '700',
  },
  bottomDeck: {
    position: 'absolute',
    left: 10,
    right: 10,
    bottom: Platform.OS === 'ios' ? 24 : 12,
    gap: 8,
    zIndex: 20,
  },
  mfBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(7,9,13,0.82)',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.45)',
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  mfLabel: {
    color: '#fbbf24',
    fontSize: 11,
    fontWeight: '800',
    minWidth: 54,
    fontVariant: ['tabular-nums'],
  },
  mfSteps: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 4,
  },
  mfTick: {
    flex: 1,
    paddingVertical: 5,
    borderRadius: 5,
    alignItems: 'center',
    backgroundColor: '#1e293b',
  },
  mfTickActive: {
    backgroundColor: '#f59e0b',
  },
  mfTickText: {
    color: '#f8fafc',
    fontSize: 10,
    fontWeight: '800',
  },
  mfAutoBtn: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: '#1e293b',
  },
  mfAutoBtnActive: {
    backgroundColor: '#2563eb',
  },
  mfAutoText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '800',
  },
  lensZoomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  lensGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(7,9,13,0.75)',
    padding: 4,
    borderRadius: 999,
  },
  lensPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
  },
  lensPillActive: {
    backgroundColor: '#f59e0b',
  },
  lensPillText: {
    color: '#cbd5e1',
    fontSize: 11,
    fontWeight: '800',
  },
  lensPillTextActive: {
    color: '#07090d',
  },
  zoomGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(7,9,13,0.75)',
    padding: 4,
    borderRadius: 999,
  },
  zoomPill: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 999,
  },
  zoomPillActive: {
    backgroundColor: 'rgba(248,250,252,0.22)',
  },
  zoomPillText: {
    color: '#e2e8f0',
    fontSize: 10,
    fontWeight: '800',
  },
  transportRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: 'rgba(7,9,13,0.82)',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.2)',
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  toolGroup: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    justifyContent: 'center',
  },
  toolBtn: {
    backgroundColor: 'rgba(30,41,59,0.9)',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 7,
  },
  toolBtnAmber: {
    backgroundColor: '#78350f',
    borderColor: '#f59e0b',
  },
  toolBtnCyan: {
    backgroundColor: '#0369a1',
    borderColor: '#38bdf8',
  },
  toolBtnBlue: {
    backgroundColor: '#1e3a8a',
    borderColor: '#3b82f6',
  },
  toolBtnGreen: {
    backgroundColor: '#14532d',
    borderColor: '#22c55e',
  },
  toolBtnDirector: {
    backgroundColor: '#312e81',
    borderWidth: 1,
    borderColor: '#6366f1',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 7,
  },
  toolBtnText: {
    color: '#f8fafc',
    fontSize: 10,
    fontWeight: '800',
  },
  shutterCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  photoBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 2,
    borderColor: '#e2e8f0',
    backgroundColor: 'rgba(15,23,42,0.85)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoBtnText: {
    color: '#f8fafc',
    fontSize: 11,
    fontWeight: '800',
  },
  recRing: {
    width: 66,
    height: 66,
    borderRadius: 33,
    borderWidth: 3.5,
    borderColor: '#f8fafc',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  recRingActive: {
    borderColor: '#ef4444',
  },
  recCore: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#dc2626',
  },
  recCoreStop: {
    width: 26,
    height: 26,
    borderRadius: 6,
    backgroundColor: '#ef4444',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    maxHeight: '72%',
    backgroundColor: '#0c1018',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: '#263248',
    paddingBottom: Platform.OS === 'ios' ? 28 : 16,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderColor: '#1e293b',
  },
  modalTitle: {
    color: '#f8fafc',
    fontSize: 14,
    fontWeight: '800',
  },
  modalCloseBtn: {
    backgroundColor: '#1e293b',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  modalCloseText: {
    color: '#fbbf24',
    fontSize: 12,
    fontWeight: '800',
  },
  modalBody: {
    padding: 16,
    gap: 14,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  togglePill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
  },
  togglePillOn: {
    backgroundColor: '#0369a1',
    borderColor: '#38bdf8',
  },
  togglePillText: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '800',
  },
  stepperBlock: {
    gap: 8,
  },
  fieldLabel: {
    color: '#cbd5e1',
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 4,
  },
  fieldHint: {
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 18,
  },
  emptyText: {
    color: '#94a3b8',
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
    paddingVertical: 20,
  },
  clipCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#131a27',
    borderWidth: 1,
    borderColor: '#233047',
    borderRadius: 10,
    padding: 12,
  },
  clipName: {
    color: '#f8fafc',
    fontSize: 12,
    fontWeight: '700',
  },
  clipMeta: {
    color: '#94a3b8',
    fontSize: 11,
  },
  deleteBtn: {
    backgroundColor: '#7f1d1d',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  deleteBtnText: {
    color: '#fecaca',
    fontSize: 11,
    fontWeight: '700',
  },
  input: {
    backgroundColor: '#070a10',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 8,
    color: '#f8fafc',
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  inputPair: {
    flexDirection: 'row',
    gap: 10,
  },
  lanActionRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  qrLaunchBtn: {
    flex: 1,
    backgroundColor: '#b45309',
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  lanConnectBtn: {
    flex: 1,
    backgroundColor: '#2563eb',
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  lanDisconnectBtn: {
    backgroundColor: '#dc2626',
  },
  lanBtnText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '800',
  },
});
