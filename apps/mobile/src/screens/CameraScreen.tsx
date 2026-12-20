import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Image,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
} from 'react-native';
import Slider from '@react-native-community/slider';
import {
  Button,
  Switch,
  TextInput,
} from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Aperture,
  Battery,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Film,
  Focus,
  Grid3X3,
  Lock,
  MonitorPlay,
  QrCode,
  RefreshCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wifi,
  X,
  Zap,
  ZapOff,
} from 'lucide-react-native';
import { RTCView } from 'react-native-webrtc';
import {
  DEFAULT_BEAUTY_SETTINGS,
  DEFAULT_CAMERA_CAPABILITIES,
  DEFAULT_CAMERA_SETTINGS,
  type BeautyCapabilityDecision,
  type BeautySettings,
  type CameraCapabilities,
  type CameraSettings,
  type ColorProfile,
  type ResolutionOption,
  type TallyState,
} from '@cinelan/protocol';
import { OrientationRotator } from '../components/OrientationRotator';
import { ZoomRulerControl } from '../components/ZoomRulerControl';
import {
  CineCameraBridge,
  DEFAULT_LIVE_TELEMETRY,
  type DevicePhysicalOrientation,
  type ExtendedCameraSettingsPatch,
  type LiveCameraTelemetry,
  type RecordedClipItem,
} from '../native/CineCameraBridge';
import { CineCameraPreview } from '../native/CineCameraPreview';
import { CineLanMobileClient } from '../services/LanClient';
import { MobileWebRtcPublisher } from '../services/WebRtcPublisher';
import { COLORS } from '../theme';

type CaptureMode = 'photo' | 'video';
type ActiveDial = null | 'fps' | 'shutter' | 'iso' | 'wb' | 'ev' | 'res';
type GuideMode = 'off' | 'thirds' | 'scope239' | 'crosshair' | 'vertical916';
type SheetTab = null | 'pro' | 'beauty' | 'clips' | 'lan';

const SHUTTER_PRESETS = [24, 48, 50, 60, 100, 120, 250, 500, 1000, 2000];
const WB_PRESETS = [
  { k: 2800, label: '钨丝' },
  { k: 3200, label: '暖白' },
  { k: 4300, label: '荧光' },
  { k: 5600, label: '日光' },
  { k: 6500, label: '阴天' },
  { k: 7500, label: '阴影' },
];
const GUIDE_OPTIONS: Array<{ id: GuideMode; label: string }> = [
  { id: 'off', label: '关闭' },
  { id: 'thirds', label: '三分线' },
  { id: 'scope239', label: '2.39:1' },
  { id: 'crosshair', label: '安全框' },
  { id: 'vertical916', label: '9:16' },
];
const LENS_ZH: Record<string, string> = {
  'ultra-wide': '超广角',
  wide: '广角主摄',
  telephoto: '长焦',
  front: '前置',
};

function formatTimecode(ms: number, fps: number): string {
  const safeFps = Math.max(24, fps);
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const f = Math.floor(((ms % 1000) / 1000) * safeFps) % safeFps;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(f)}`;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const BASE_FOCAL_MM = 24;

function parseDirectorQr(raw: string): { wsUrl: string; token?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed) as { wsUrl?: string; token?: string };
      if (obj.wsUrl && obj.wsUrl.startsWith('ws')) return { wsUrl: obj.wsUrl, token: obj.token };
    } catch {
      // fall through
    }
  }
  if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) {
    const tokenMatch = trimmed.match(/[?&]token=([^&]+)/i);
    return {
      wsUrl: trimmed.split('?')[0],
      token: tokenMatch ? decodeURIComponent(tokenMatch[1]) : undefined,
    };
  }
  const httpMatch = trimmed.match(/^https?:\/\/([^/:?#]+)/i);
  if (httpMatch) {
    const tokenMatch = trimmed.match(/[?&]token=([^&]+)/i);
    return {
      wsUrl: `ws://${httpMatch[1]}:9876/ws`,
      token: tokenMatch ? decodeURIComponent(tokenMatch[1]) : undefined,
    };
  }
  return null;
}

function touchDistance(e: GestureResponderEvent): number {
  const t = e.nativeEvent.touches;
  if (!t || t.length < 2) return 0;
  const dx = t[0].pageX - t[1].pageX;
  const dy = t[0].pageY - t[1].pageY;
  return Math.sqrt(dx * dx + dy * dy);
}

export const CameraScreen: React.FC<{ onSwitchToDirector: () => void }> = ({
  onSwitchToDirector,
}) => {
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();

  // Hardware & camera state
  const [permissionState, setPermissionState] = useState<'checking' | 'granted' | 'denied'>('checking');
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [captureMode, setCaptureMode] = useState<CaptureMode>('video');
  const [position, setPosition] = useState<'back' | 'front'>('back');
  const [capabilities, setCapabilities] = useState<CameraCapabilities>(DEFAULT_CAMERA_CAPABILITIES);
  const [settings, setSettings] = useState<CameraSettings>(DEFAULT_CAMERA_SETTINGS);
  const [exposureBias, setExposureBias] = useState<number>(0);
  const [codec, setCodec] = useState<'h264' | 'hevc'>('h264');
  const [beauty, setBeauty] = useState<BeautySettings>(DEFAULT_BEAUTY_SETTINGS);
  const [tierDecision, setTierDecision] = useState<BeautyCapabilityDecision | null>(null);
  const [telemetry, setTelemetry] = useState<LiveCameraTelemetry>(DEFAULT_LIVE_TELEMETRY);
  const [orientation, setOrientation] = useState<DevicePhysicalOrientation>('portrait');

  // UI state
  const [showProBar, setShowProBar] = useState<boolean>(true);
  const [activeDial, setActiveDial] = useState<ActiveDial>(null);
  const [sheetTab, setSheetTab] = useState<SheetTab>(null);
  const [guideMode, setGuideMode] = useState<GuideMode>('thirds');
  const [qrScanMode, setQrScanMode] = useState<boolean>(false);
  const [focusReticle, setFocusReticle] = useState<{ x: number; y: number; locked: boolean } | null>(null);
  const [pinchZoomBadge, setPinchZoomBadge] = useState<number | null>(null);
  const [rulerPinchActive, setRulerPinchActive] = useState<boolean>(false);
  const [shutterFlash, setShutterFlash] = useState<boolean>(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [clips, setClips] = useState<RecordedClipItem[]>([]);
  const [thumbMap, setThumbMap] = useState<Record<string, string>>({});

  // LAN Director & WebRTC
  const [wsUrl, setWsUrl] = useState('ws://192.168.1.100:9876/ws');
  const [lanToken, setLanToken] = useState('');
  const [camName, setCamName] = useState(Platform.OS === 'ios' ? 'iPhone 机位' : 'Android 机位');
  const [lanStatus, setLanStatus] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const [tally, setTally] = useState<TallyState>('off');
  const [rttMs, setRttMs] = useState<number>(0);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recElapsedMs, setRecElapsedMs] = useState<number>(0);
  const [webrtcStreamUrl, setWebrtcStreamUrl] = useState<string | null>(null);

  // Refs for gesture handlers & signaling callbacks
  const clientRef = useRef<CineLanMobileClient | null>(null);
  const publisherRef = useRef<MobileWebRtcPublisher>(new MobileWebRtcPublisher());
  const settingsRef = useRef<CameraSettings>(settings);
  const beautyRef = useRef<BeautySettings>(beauty);
  const capsRef = useRef<CameraCapabilities>(capabilities);
  const telemetryRef = useRef<LiveCameraTelemetry>(telemetry);
  const positionRef = useRef<'back' | 'front'>(position);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reticleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zoomBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rulerPinchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recStartLocalRef = useRef<number>(0);
  const viewfinderSizeRef = useRef<{ w: number; h: number }>({ w: 390, h: 700 });
  const pinchStartDistRef = useRef<number>(0);
  const pinchStartZoomRef = useRef<number>(1.0);
  const lastZoomPushRef = useRef<number>(0);
  const isPinchingRef = useRef<boolean>(false);
  const tapStartPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const didLongPressRef = useRef<boolean>(false);
  const shutterScale = useRef(new Animated.Value(1)).current;
  const hudFade = useRef(new Animated.Value(1)).current;

  settingsRef.current = settings;
  beautyRef.current = beauty;
  capsRef.current = capabilities;
  telemetryRef.current = telemetry;
  positionRef.current = position;

  // Smooth fade transition whenever physical orientation repositions HUD bars
  useEffect(() => {
    hudFade.setValue(0.35);
    Animated.timing(hudFade, {
      toValue: 1,
      duration: 180,
      useNativeDriver: true,
    }).start();
  }, [hudFade, orientation]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2400);
  }, []);

  const refreshClips = useCallback(async () => {
    const list = await CineCameraBridge.getRecordedClips();
    setClips(list);
    // Load thumbnails for latest 12 clips
    const top = list.slice(0, 12);
    const updates: Record<string, string> = {};
    await Promise.all(
      top.map(async (c) => {
        const uri = await CineCameraBridge.getClipThumbnail(c.filePath);
        if (uri) updates[c.filePath] = uri;
      })
    );
    if (Object.keys(updates).length > 0) {
      setThumbMap((prev) => ({ ...prev, ...updates }));
    }
  }, []);

  const applyCameraPatch = useCallback((patch: ExtendedCameraSettingsPatch) => {
    setSettings((prev) => ({ ...prev, ...(patch as Partial<CameraSettings>) }));
    if (typeof patch.position === 'string') setPosition(patch.position);
    if (typeof patch.exposureBias === 'number') setExposureBias(patch.exposureBias);
    if (patch.codec) setCodec(patch.codec);
    void CineCameraBridge.applySettings(patch);
  }, []);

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
    void CineCameraBridge.setKeepAwake(true);

    const perms = await CineCameraBridge.requestPermissions();
    if (perms.camera !== 'granted') {
      setPermissionState('denied');
      setSessionError('需要相机权限以启用实时取景、手动曝光控制与高清拍摄');
      return;
    }
    setPermissionState('granted');

    const res = await CineCameraBridge.startSession({
      position: 'back',
      mode: 'video',
      width: settingsRef.current.resolution.width,
      height: settingsRef.current.resolution.height,
      fps: settingsRef.current.fps,
      colorProfile: settingsRef.current.colorProfile,
    });
    if (!res.ok) {
      setSessionError(res.error || '相机启动失败');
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

  useEffect(() => {
    void bootstrapCamera();
    const unsubOrient = CineCameraBridge.subscribeOrientationChanged((o) => {
      setOrientation(o);
    });
    return () => {
      unsubOrient();
      void CineCameraBridge.setQrScanning(false);
    };
  }, [bootstrapCamera]);

  // Poll hardware telemetry only after camera permission is granted
  useEffect(() => {
    if (permissionState !== 'granted') return;
    const timer = setInterval(() => {
      void CineCameraBridge.getLiveTelemetry().then((t) => {
        setTelemetry(t);
        if (t.orientation) setOrientation(t.orientation);
        if (t.isRecording) {
          setIsRecording(true);
          setRecElapsedMs(t.recordingDurationMs);
        }
      });
    }, 250);
    return () => clearInterval(timer);
  }, [permissionState]);

  // High-frequency timecode ticker while recording
  useEffect(() => {
    if (!isRecording) {
      setRecElapsedMs(0);
      return;
    }
    if (!recStartLocalRef.current) recStartLocalRef.current = Date.now();
    const timer = setInterval(() => {
      setRecElapsedMs(Date.now() - recStartLocalRef.current);
    }, 80);
    return () => clearInterval(timer);
  }, [isRecording]);

  useEffect(() => {
    const unsub = CineCameraBridge.subscribeRecordingFinished((info) => {
      setIsRecording(false);
      recStartLocalRef.current = 0;
      void refreshClips();
      if (info.error) {
        showToast(`录制提示: ${info.error}`);
      } else {
        showToast(
          info.savedToPhotos
            ? `已保存原片至相册 (${formatBytes(info.sizeBytes ?? 0)})`
            : `已保存至素材库 (${info.fileName ?? 'clip.mov'})`
        );
      }
    });
    return () => unsub();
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
        capabilities: capsRef.current,
        settings: settingsRef.current,
        beauty: beautyRef.current,
      });
      setSheetTab(null);
      showToast(`正在接入导播台…`);
    },
    [camName, lanToken, showToast]
  );

  // QR scan auto-connect
  useEffect(() => {
    const unsub = CineCameraBridge.subscribeQrScanned((value) => {
      const parsed = parseDirectorQr(value);
      if (!parsed) {
        showToast('未识别为 CineLAN 二维码');
        return;
      }
      setQrScanMode(false);
      void CineCameraBridge.setQrScanning(false);
      connectToDirector(parsed.wsUrl, parsed.token ?? '');
    });
    return () => unsub();
  }, [connectToDirector, showToast]);

  // LAN signaling client setup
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
      onRemoteSettings: (patch) => applyCameraPatch(patch),
      onRemoteBeauty: (patch) => applyBeautyPatch(patch),
      onRemoteCapturePhoto: (requestId, applyBeautyFlag) => {
        void CineCameraBridge.captureZslPhoto(applyBeautyFlag, true).then((photo) => {
          if (photo && photo.base64Jpeg) {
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
            void CineCameraBridge.startLocalIsoRecording(`${cmd.takeName}_${deviceId}`).then((res) => {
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
            });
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
        void (async () => {
          try {
            await CineCameraBridge.pauseSessionForWebRtc();
            const stream = await publisherRef.current.start({
              deviceId,
              directorId,
              width: settingsRef.current.resolution.width,
              height: settingsRef.current.resolution.height,
              fps: Math.min(60, settingsRef.current.fps),
              facing: positionRef.current === 'front' ? 'user' : 'environment',
              sendSignal: (msg) => client.send(msg),
            });
            const url = (stream as unknown as { toURL?: () => string }).toURL?.() ?? null;
            setWebrtcStreamUrl(url);
            showToast('已接入桌面导播台，正在低延迟推流');
          } catch {
            showToast('推流失败，已恢复本地相机取景');
            await CineCameraBridge.resumeSessionAfterWebRtc();
          }
        })();
      },
      onWebRtcAnswer: (sdp) => void publisherRef.current.handleAnswer(sdp),
      onWebRtcIce: (candidate) => void publisherRef.current.handleIceCandidate(candidate),
    });
    clientRef.current = client;
    return () => {
      publisherRef.current.stop();
      client.disconnect();
    };
  }, [applyBeautyPatch, applyCameraPatch, refreshClips, showToast]);

  const showFocusAt = useCallback((lx: number, ly: number, lock: boolean) => {
    const { w, h } = viewfinderSizeRef.current;
    if (w <= 0 || h <= 0) return;
    const nx = Math.max(0, Math.min(1, lx / w));
    const ny = Math.max(0, Math.min(1, ly / h));
    setFocusReticle({ x: lx, y: ly, locked: lock });
    if (reticleTimerRef.current) clearTimeout(reticleTimerRef.current);
    reticleTimerRef.current = setTimeout(() => setFocusReticle(null), lock ? 2600 : 1500);
    setSettings((prev) => ({ ...prev, autoFocus: true }));
    void CineCameraBridge.focusAtPoint(nx, ny, lock);
    if (lock) showToast('AE/AF 自动曝光对焦已锁定');
  }, [showToast]);

  const showTransientZoomBadge = useCallback((z: number, expandRuler = false) => {
    setPinchZoomBadge(z);
    if (zoomBadgeTimerRef.current) clearTimeout(zoomBadgeTimerRef.current);
    zoomBadgeTimerRef.current = setTimeout(() => setPinchZoomBadge(null), 1100);
    if (expandRuler) {
      setRulerPinchActive(true);
      if (rulerPinchTimerRef.current) clearTimeout(rulerPinchTimerRef.current);
      rulerPinchTimerRef.current = setTimeout(() => setRulerPinchActive(false), 1500);
    }
  }, []);

  // Native two-finger pinch-to-zoom + single-tap focus + long-press AE/AF lock!
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (evt) => {
          didLongPressRef.current = false;
          if (evt.nativeEvent.touches.length >= 2) {
            isPinchingRef.current = true;
            pinchStartDistRef.current = touchDistance(evt);
            pinchStartZoomRef.current = telemetryRef.current.zoom || 1.0;
            if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
            return;
          }
          isPinchingRef.current = false;
          const { locationX, locationY } = evt.nativeEvent;
          tapStartPosRef.current = { x: locationX, y: locationY };
          if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
          longPressTimerRef.current = setTimeout(() => {
            if (!isPinchingRef.current) {
              didLongPressRef.current = true;
              showFocusAt(locationX, locationY, true);
            }
          }, 480);
        },
        onPanResponderMove: (evt) => {
          if (evt.nativeEvent.touches.length >= 2) {
            if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
            if (!isPinchingRef.current) {
              isPinchingRef.current = true;
              pinchStartDistRef.current = touchDistance(evt);
              pinchStartZoomRef.current = telemetryRef.current.zoom || 1.0;
              return;
            }
            const curDist = touchDistance(evt);
            if (pinchStartDistRef.current > 10 && curDist > 10) {
              const [minZ, maxZ] = capsRef.current.zoomRange;
              const raw = pinchStartZoomRef.current * (curDist / pinchStartDistRef.current);
              const clamped = Math.max(minZ, Math.min(maxZ, raw));
              showTransientZoomBadge(clamped, true);
              const now = Date.now();
              if (now - lastZoomPushRef.current >= 22) {
                lastZoomPushRef.current = now;
                void CineCameraBridge.setZoom(clamped, false);
                setSettings((prev) => ({ ...prev, zoom: clamped }));
              }
            }
          } else {
            const dx = Math.abs(evt.nativeEvent.locationX - tapStartPosRef.current.x);
            const dy = Math.abs(evt.nativeEvent.locationY - tapStartPosRef.current.y);
            if (dx > 12 || dy > 12) {
              if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
            }
          }
        },
        onPanResponderRelease: (evt) => {
          if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
          if (isPinchingRef.current) {
            isPinchingRef.current = false;
            return;
          }
          if (didLongPressRef.current) return;
          if (activeDial) {
            setActiveDial(null);
            return;
          }
          const dx = Math.abs(evt.nativeEvent.locationX - tapStartPosRef.current.x);
          const dy = Math.abs(evt.nativeEvent.locationY - tapStartPosRef.current.y);
          if (dx < 14 && dy < 14) {
            showFocusAt(tapStartPosRef.current.x, tapStartPosRef.current.y, false);
          }
        },
        onPanResponderTerminate: () => {
          if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
          isPinchingRef.current = false;
        },
      }),
    [activeDial, showFocusAt, showTransientZoomBadge]
  );

  const switchMode = async (next: CaptureMode) => {
    if (next === captureMode) return;
    if (isRecording) {
      showToast('录制中无法切换模式');
      return;
    }
    setCaptureMode(next);
    setActiveDial(null);
    await CineCameraBridge.setCaptureMode(next);
  };

  const handleFlipCamera = () => {
    if (isRecording) {
      showToast('录制中无法翻转摄像头');
      return;
    }
    const nextPos = position === 'back' ? 'front' : 'back';
    setPosition(nextPos);
    setSettings((prev) => ({
      ...prev,
      position: nextPos,
      lens: nextPos === 'front' ? 'front' : 'wide',
      zoom: 1.0,
    }));
    void CineCameraBridge.applySettings({ position: nextPos, zoom: 1.0 });
  };

  const handleZoomChange = useCallback(
    (z: number, animated: boolean) => {
      void CineCameraBridge.setZoom(z, animated);
      setSettings((prev) => ({ ...prev, zoom: z }));
      if (animated) showTransientZoomBadge(z, false);
    },
    [showTransientZoomBadge]
  );

  const handleShutterPress = async () => {
    Animated.sequence([
      Animated.timing(shutterScale, { toValue: 0.88, duration: 75, useNativeDriver: true }),
      Animated.timing(shutterScale, { toValue: 1, duration: 90, useNativeDriver: true }),
    ]).start();

    if (captureMode === 'photo') {
      if (webrtcStreamUrl) {
        showToast('推流模式下请从电脑端触发抓拍');
        return;
      }
      setShutterFlash(true);
      setTimeout(() => setShutterFlash(false), 110);
      const photo = await CineCameraBridge.captureZslPhoto(beauty.enabled, false);
      if (!photo) {
        showToast('拍照失败，请确认相机就绪');
        return;
      }
      void refreshClips();
      showToast(
        photo.savedToPhotos
          ? `已保存 ${photo.width}×${photo.height} 至相册${beauty.enabled ? ' · 美颜' : ''}`
          : `已保存 ${photo.fileName ?? 'photo.jpg'}`
      );
      return;
    }

    // Video mode REC toggle
    if (webrtcStreamUrl) {
      showToast('当前推流中，请在电脑端导播台控制录制');
      return;
    }
    if (isRecording) {
      const res = await CineCameraBridge.stopLocalIsoRecording();
      setIsRecording(false);
      recStartLocalRef.current = 0;
      void refreshClips();
      if (res.error) showToast(`停止录制提示: ${res.error}`);
      else showToast(res.savedToPhotos ? '视频已保存至系统相册' : '视频已保存至素材库');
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

  const handleToggleQrScan = () => {
    const next = !qrScanMode;
    setQrScanMode(next);
    setSheetTab(null);
    setActiveDial(null);
    void CineCameraBridge.setQrScanning(next);
    if (next) showToast('对准电脑端导播台二维码即可自动配对');
  };

  const displayedIso = settings.autoExposure ? telemetry.iso : settings.iso;
  const displayedShutter = settings.autoExposure
    ? telemetry.shutterDenominator
    : settings.shutterDenominator;
  const displayedWb = settings.autoWhiteBalance
    ? telemetry.whiteBalanceKelvin
    : settings.whiteBalanceKelvin;
  const displayedZoom = telemetry.zoom || settings.zoom || 1.0;
  const zoomPresets = useMemo<number[]>(
    () =>
      position === 'front'
        ? [1]
        : capabilities.zoomPresets && capabilities.zoomPresets.length > 0
          ? capabilities.zoomPresets
          : [1, 2],
    [capabilities.zoomPresets, position]
  );

  const vuRatio = Math.max(0.03, Math.min(1, (telemetry.audioLevelDb + 60) / 60));
  const latestClip = clips[0] ?? null;
  const latestThumb = latestClip ? thumbMap[latestClip.filePath] : null;
  const tallyBorder =
    tally === 'program' ? COLORS.red : tally === 'preview' ? COLORS.green : 'transparent';

  // On iPad, UIWindow rotates natively across all 4 orientations; keep chrome upright with no double-rotation.
  // On iPhone, UIWindow stays portrait-locked for zero flicker while icons/bars follow CoreMotion gravity.
  const isTablet = Math.min(winW, winH) >= 600;
  const uiOrientation: DevicePhysicalOrientation = isTablet ? 'portrait' : orientation;
  const isLandscapeLeft = uiOrientation === 'landscapeLeft';
  const isLandscapeRight = uiOrientation === 'landscapeRight';
  const isLandscape = isLandscapeLeft || isLandscapeRight;
  const isUpsideDown = uiOrientation === 'portraitUpsideDown';
  const safeTop = Math.max(insets.top, 10);
  const safeBottom = Math.max(insets.bottom, 12);
  const usableTop = isLandscape ? safeTop + 88 : safeTop + 54;
  const bottomDeckReserve = isLandscape ? safeBottom + 128 : safeBottom + 150;
  const usableBottom = winH - bottomDeckReserve - 8;
  const usableSpan = Math.max(260, usableBottom - usableTop);
  const midY = usableTop + usableSpan / 2;
  const edgeMargin = 10;

  // Landscape Pro Strip sits along the user's physical TOP long edge
  const landscapeStripW = Math.min(usableSpan, 560);
  const landscapeStripH = 44;
  const landscapeStripStyle = isLandscapeLeft
    ? {
        position: 'absolute' as const,
        width: landscapeStripW,
        height: landscapeStripH,
        left: winW - edgeMargin - landscapeStripH / 2 - landscapeStripW / 2,
        top: midY - landscapeStripH / 2,
        transform: [{ rotate: '90deg' }],
        zIndex: 24,
      }
    : {
        position: 'absolute' as const,
        width: landscapeStripW,
        height: landscapeStripH,
        left: edgeMargin + landscapeStripH / 2 - landscapeStripW / 2,
        top: midY - landscapeStripH / 2,
        transform: [{ rotate: '-90deg' }],
        zIndex: 24,
      };

  // Landscape Zoom Ruler sits along the user's physical BOTTOM long edge
  const landscapeRulerW = Math.min(usableSpan, 332);
  const landscapeRulerH = 84;

  // Sheet geometry: flush bottom on iPhone portrait, upright centered card on iPhone landscape & iPad
  const sheetCardW = isTablet
    ? Math.min(winW - 48, 520)
    : isLandscape
      ? Math.min(winH - 72, 460)
      : winW;
  const sheetMaxH = isTablet
    ? Math.min(winH - 96, 620)
    : isLandscape
      ? Math.min(winW - 44, 340)
      : Math.round(winH * 0.72);
  const sheetInnerW = sheetCardW - 36;
  const clipTileW = Math.floor((sheetInnerW - 10) / 2);
  const sheetWrapperStyle =
    isLandscape || isTablet
      ? [
          styles.sheetCardLandscape,
          {
            width: sheetCardW,
            maxHeight: sheetMaxH,
            transform: isLandscape
              ? [{ rotate: isLandscapeLeft ? '90deg' : '-90deg' }]
              : [],
          },
        ]
      : [
          styles.sheet,
          {
            width: '100%' as const,
            maxHeight: sheetMaxH,
            paddingBottom: Math.max(insets.bottom, 16),
          },
        ];

  const renderPillOption = (
    key: string | number,
    label: string,
    selected: boolean,
    onPress: () => void
  ) => (
    <Pressable
      key={key}
      style={[styles.optionPill, selected && styles.optionPillSelected]}
      onPress={onPress}
    >
      <Text style={[styles.optionPillText, selected && styles.optionPillTextSelected]}>
        {label}
      </Text>
    </Pressable>
  );
  const landscapeRulerStyle = isLandscapeLeft
    ? {
        position: 'absolute' as const,
        width: landscapeRulerW,
        height: landscapeRulerH,
        left: edgeMargin + landscapeRulerH / 2 - landscapeRulerW / 2,
        top: midY - landscapeRulerH / 2,
        transform: [{ rotate: '90deg' }],
        justifyContent: 'flex-end' as const,
        alignItems: 'center' as const,
        zIndex: 24,
      }
    : {
        position: 'absolute' as const,
        width: landscapeRulerW,
        height: landscapeRulerH,
        left: winW - edgeMargin - landscapeRulerH / 2 - landscapeRulerW / 2,
        top: midY - landscapeRulerH / 2,
        transform: [{ rotate: '-90deg' }],
        justifyContent: 'flex-end' as const,
        alignItems: 'center' as const,
        zIndex: 24,
      };

  const activeLensLabel = LENS_ZH[telemetry.activeLens] ?? '广角主摄';

  const renderStatusPill = () => (
    <>
      {tally !== 'off' && (
        <View style={[styles.badgePill, { backgroundColor: tally === 'program' ? COLORS.redDark : '#16a34a' }]}>
          <Text style={styles.badgePillText}>{tally === 'program' ? 'PGM 直播' : 'PVW 预监'}</Text>
        </View>
      )}
      {telemetry.afLocked && tally === 'off' && (
        <View style={[styles.badgePill, { backgroundColor: COLORS.amber }]}>
          <Lock size={10} color="#000" />
          <Text style={[styles.badgePillText, { color: '#000' }]}>AE/AF 锁定</Text>
        </View>
      )}
      {lanStatus === 'connected' && !telemetry.afLocked && tally === 'off' && (
        <View style={[styles.badgePill, { backgroundColor: 'rgba(14,116,144,0.85)' }]}>
          <Wifi size={10} color="#fff" />
          <Text style={styles.badgePillText}>{rttMs}ms</Text>
        </View>
      )}
    </>
  );

  const formatBadgeLabel =
    captureMode === 'photo'
      ? '4:3'
      : `${settings.resolution.width >= 3840 ? '4K' : settings.resolution.width >= 1920 ? 'HD' : '720'} ${settings.fps}`;

  const renderProStripInner = (includeFormatChip: boolean) => (
    <View style={styles.proStripWrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.proStrip}
      >
        {includeFormatChip &&
          (isRecording ? (
            <View style={styles.recInlinePill}>
              <View style={styles.recDotLive} />
              <Text style={styles.recPillText}>{formatTimecode(recElapsedMs, settings.fps)}</Text>
            </View>
          ) : (
            <Pressable
              style={styles.formatInlineChip}
              onPress={() => setShowProBar((v) => !v)}
            >
              <Text style={styles.formatInlineText}>
                {captureMode === 'photo'
                  ? '4:3'
                  : `${settings.resolution.width >= 3840 ? '4K' : settings.resolution.width >= 1920 ? 'HD' : '720'} ${settings.fps}`}
              </Text>
            </Pressable>
          ))}

        {captureMode === 'video' && (
          <Pressable
            style={[styles.proCell, activeDial === 'fps' && styles.proCellActive]}
            onPress={() => setActiveDial((p) => (p === 'fps' ? null : 'fps'))}
          >
            <Text style={styles.proLabel}>FPS</Text>
            <Text style={styles.proVal}>{settings.fps}</Text>
          </Pressable>
        )}

        <Pressable
          style={[styles.proCell, activeDial === 'shutter' && styles.proCellActive]}
          onPress={() => setActiveDial((p) => (p === 'shutter' ? null : 'shutter'))}
        >
          <Text style={styles.proLabel}>快门</Text>
          <Text style={[styles.proVal, !settings.autoExposure && styles.proValManual]}>
            1/{displayedShutter}
          </Text>
        </Pressable>

        <Pressable
          style={[styles.proCell, activeDial === 'iso' && styles.proCellActive]}
          onPress={() => setActiveDial((p) => (p === 'iso' ? null : 'iso'))}
        >
          <Text style={styles.proLabel}>ISO</Text>
          <Text style={[styles.proVal, !settings.autoExposure && styles.proValManual]}>
            {displayedIso}
          </Text>
        </Pressable>

        <Pressable
          style={[styles.proCell, activeDial === 'wb' && styles.proCellActive]}
          onPress={() => setActiveDial((p) => (p === 'wb' ? null : 'wb'))}
        >
          <Text style={styles.proLabel}>色温</Text>
          <Text style={[styles.proVal, !settings.autoWhiteBalance && styles.proValManual]}>
            {displayedWb}K
          </Text>
        </Pressable>

        <Pressable
          style={[styles.proCell, activeDial === 'ev' && styles.proCellActive]}
          onPress={() => setActiveDial((p) => (p === 'ev' ? null : 'ev'))}
        >
          <Text style={styles.proLabel}>EV</Text>
          <Text style={styles.proVal}>
            {exposureBias >= 0 ? `+${exposureBias.toFixed(1)}` : exposureBias.toFixed(1)}
          </Text>
        </Pressable>

        {captureMode === 'video' && (
          <Pressable
            style={[styles.proCell, activeDial === 'res' && styles.proCellActive]}
            onPress={() => setActiveDial((p) => (p === 'res' ? null : 'res'))}
          >
            <Text style={styles.proLabel}>
              {settings.colorProfile === 'apple-log' ? 'LOG' : codec.toUpperCase()}
            </Text>
            <Text style={styles.proVal}>
              {settings.resolution.width >= 3840 ? '4K' : settings.resolution.width >= 1920 ? '1080P' : '720P'}
            </Text>
          </Pressable>
        )}

        <View style={styles.metaDivider} />
        <View style={styles.sysMini}>
          <Battery size={12} color={telemetry.batteryPercent <= 20 ? COLORS.red : COLORS.textMuted} />
          <Text style={styles.sysMiniText}>{telemetry.batteryPercent}%</Text>
        </View>
        <Text style={styles.sysMiniText}>{telemetry.freeStorageGB.toFixed(0)}G</Text>
      </ScrollView>

      {/* Hairline live audio meter in video mode */}
      {captureMode === 'video' && (
        <View style={styles.vuSlimTrack}>
          <View
            style={[
              styles.vuSlimFill,
              {
                width: `${Math.round(vuRatio * 100)}%`,
                backgroundColor:
                  vuRatio > 0.88 ? COLORS.red : vuRatio > 0.72 ? COLORS.amber : COLORS.green,
              },
            ]}
          />
        </View>
      )}
    </View>
  );

  return (
    <View style={[styles.root, { borderColor: tallyBorder }]}>
      {/* 1. FULL-BLEED NATIVE VIEWFINDER + PINCH ZOOM + TAP/LONG-PRESS FOCUS */}
      <View
        style={StyleSheet.absoluteFill}
        onLayout={(e) => {
          viewfinderSizeRef.current = {
            w: e.nativeEvent.layout.width,
            h: e.nativeEvent.layout.height,
          };
        }}
        {...panResponder.panHandlers}
      >
        {webrtcStreamUrl ? (
          <RTCView
            streamURL={webrtcStreamUrl}
            style={StyleSheet.absoluteFill}
            objectFit="cover"
            mirror={position === 'front'}
          />
        ) : permissionState === 'granted' ? (
          <CineCameraPreview style={StyleSheet.absoluteFill} resizeMode="cover" />
        ) : (
          <View style={[StyleSheet.absoluteFill, { backgroundColor: '#000' }]} />
        )}

        {/* Frame Guides */}
        {guideMode === 'thirds' && (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <View style={[styles.gridH, { top: '33.33%' }]} />
            <View style={[styles.gridH, { top: '66.66%' }]} />
            <View style={[styles.gridV, { left: '33.33%' }]} />
            <View style={[styles.gridV, { left: '66.66%' }]} />
          </View>
        )}
        {guideMode === 'crosshair' && (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
            <View style={styles.safeFrame} />
            <View style={styles.crossH} />
            <View style={styles.crossV} />
          </View>
        )}
        {guideMode === 'scope239' && (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <View style={[styles.scopeMask, { top: 0, height: '22%' }]} />
            <View style={[styles.scopeMask, { bottom: 0, height: '22%' }]} />
          </View>
        )}
        {guideMode === 'vertical916' && (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
            <View style={styles.vertFrame} />
          </View>
        )}

        {/* Focus / AE-AF Lock Reticle */}
        {focusReticle && (
          <View
            pointerEvents="none"
            style={[
              styles.reticle,
              { left: focusReticle.x - 34, top: focusReticle.y - 34 },
            ]}
          >
            <View style={[styles.rc, styles.rcTL, focusReticle.locked && styles.rcLocked]} />
            <View style={[styles.rc, styles.rcTR, focusReticle.locked && styles.rcLocked]} />
            <View style={[styles.rc, styles.rcBL, focusReticle.locked && styles.rcLocked]} />
            <View style={[styles.rc, styles.rcBR, focusReticle.locked && styles.rcLocked]} />
          </View>
        )}

        {/* QR Scan Overlay */}
        {qrScanMode && (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
            <View style={styles.qrFrame}>
              <View style={[styles.rc, styles.rcTL]} />
              <View style={[styles.rc, styles.rcTR]} />
              <View style={[styles.rc, styles.rcBL]} />
              <View style={[styles.rc, styles.rcBR]} />
            </View>
            <Text style={styles.qrTip}>对准电脑端导播台二维码</Text>
          </View>
        )}

        {shutterFlash && <View pointerEvents="none" style={styles.flashOverlay} />}
      </View>

      {/* Permission Overlay */}
      {permissionState !== 'granted' && (
        <View style={styles.permOverlay}>
          {permissionState === 'checking' ? (
            <>
              <ActivityIndicator size="large" color={COLORS.amber} />
              <Text style={styles.permTitle}>正在启动原生相机…</Text>
            </>
          ) : (
            <>
              <Camera size={40} color={COLORS.amber} />
              <Text style={styles.permTitle}>需要相机与麦克风权限</Text>
              <Text style={styles.permSub}>{sessionError}</Text>
              <Button mode="contained" onPress={() => void bootstrapCamera()} style={{ marginTop: 8 }}>
                重新授权
              </Button>
            </>
          )}
        </View>
      )}

      {/* 2. CLEAN MINIMAL TOP BAR (iPhone Camera / Blackmagic style) */}
      <View
        style={[
          styles.topArea,
          { paddingTop: safeTop + 4 },
          isTablet && {
            left: Math.max(20, (winW - 960) / 2),
            right: Math.max(20, (winW - 960) / 2),
          },
        ]}
        pointerEvents="box-none"
      >
        <View style={[styles.topBar, isLandscape && { alignItems: 'flex-start' }]}>
          {/* Left: REC Timer OR Compact Resolution/FPS/Pro Toggle (ENTIRE pill rotates as one unit!) */}
          {isRecording ? (
            isLandscape ? (
              <Pressable
                style={styles.recDotCircle}
                onPress={() => setShowProBar((v) => !v)}
              >
                <View style={styles.recDotLive} />
              </Pressable>
            ) : (
              <OrientationRotator orientation={uiOrientation}>
                <Pressable style={styles.recPill} onPress={() => {}}>
                  <View style={styles.recDotLive} />
                  <Text style={styles.recPillText}>{formatTimecode(recElapsedMs, settings.fps)}</Text>
                </Pressable>
              </OrientationRotator>
            )
          ) : (
            <View style={isLandscape ? styles.topChipLandscapeSlot : undefined}>
              <OrientationRotator
                orientation={uiOrientation}
                style={isLandscape ? styles.topChipRotatorLandscape : undefined}
              >
                <Pressable
                  style={styles.topChip}
                  onPress={() => setShowProBar((v) => !v)}
                >
                  <Text numberOfLines={1} style={styles.topChipText}>{formatBadgeLabel}</Text>
                  {showProBar ? (
                    <ChevronUp size={13} color={COLORS.amber} />
                  ) : (
                    <ChevronDown size={13} color={COLORS.textMuted} />
                  )}
                </Pressable>
              </OrientationRotator>
            </View>
          )}

          {/* Center: Tally / AE-AF Lock / LAN badge (pill rotates WITH text!) */}
          <View style={styles.topCenter} pointerEvents="none">
            {!isLandscape && (
              <OrientationRotator orientation={uiOrientation}>
                {renderStatusPill()}
              </OrientationRotator>
            )}
          </View>

          {/* Right: Crisp Rotating Lucide Icon Actions */}
          <View style={styles.topIcons}>
            <Pressable
              style={[styles.iconCircle, settings.torch && styles.iconCircleAmber]}
              onPress={() => applyCameraPatch({ torch: !settings.torch })}
            >
              <OrientationRotator orientation={uiOrientation}>
                {settings.torch ? (
                  <Zap size={16} color="#000" />
                ) : (
                  <ZapOff size={16} color={COLORS.text} />
                )}
              </OrientationRotator>
            </Pressable>

            <Pressable
              style={[styles.iconCircle, qrScanMode && styles.iconCircleAmber]}
              onPress={handleToggleQrScan}
            >
              <OrientationRotator orientation={uiOrientation}>
                <QrCode size={16} color={qrScanMode ? '#000' : COLORS.text} />
              </OrientationRotator>
            </Pressable>

            <Pressable
              style={[styles.iconCircle, sheetTab === 'lan' && styles.iconCircleCyan]}
              onPress={() => setSheetTab('lan')}
            >
              <OrientationRotator orientation={uiOrientation}>
                <Wifi size={16} color={lanStatus === 'connected' ? COLORS.green : COLORS.text} />
              </OrientationRotator>
            </Pressable>

            <Pressable
              style={[styles.iconCircle, sheetTab === 'pro' && styles.iconCircleAmber]}
              onPress={() => setSheetTab('pro')}
            >
              <OrientationRotator orientation={uiOrientation}>
                <SlidersHorizontal size={16} color={COLORS.text} />
              </OrientationRotator>
            </Pressable>

            <Pressable
              style={styles.directorIconBtn}
              onPress={() => {
                void stopLanConnection();
                onSwitchToDirector();
              }}
            >
              <OrientationRotator orientation={uiOrientation}>
                <MonitorPlay size={16} color="#fff" />
              </OrientationRotator>
            </Pressable>
          </View>
        </View>

        {/* Portrait Pro Parameter Strip (stays at top short edge when upright) */}
        {showProBar && !isLandscape && (
          <Animated.View
            style={[
              { opacity: hudFade },
              isUpsideDown && { transform: [{ rotate: '180deg' }] },
            ]}
          >
            {renderProStripInner(false)}
          </Animated.View>
        )}
      </View>

      {/* Landscape Pro Parameter Strip (moves cleanly to the user's PHYSICAL TOP long edge!) */}
      {showProBar && isLandscape && (
        <Animated.View
          pointerEvents="box-none"
          style={[landscapeStripStyle, { opacity: hudFade }]}
        >
          {renderProStripInner(isRecording)}
        </Animated.View>
      )}

      {/* Landscape Status Badge (AE/AF Lock, Tally, RTT) sits cleanly right below Pro Strip */}
      {isLandscape && (tally !== 'off' || telemetry.afLocked || lanStatus === 'connected') && (
        <Animated.View
          pointerEvents="none"
          style={[
            {
              position: 'absolute',
              width: 140,
              height: 24,
              left: isLandscapeLeft
                ? winW - edgeMargin - landscapeStripH - 18 - 70
                : edgeMargin + landscapeStripH + 18 - 70,
              top: midY - 12,
              alignItems: 'center',
              justifyContent: 'center',
              transform: [{ rotate: isLandscapeLeft ? '90deg' : '-90deg' }],
              opacity: hudFade,
              zIndex: 23,
            },
          ]}
        >
          {renderStatusPill()}
        </Animated.View>
      )}

      {/* Landscape Apple-Style Sliding Zoom Ruler (sits along the user's PHYSICAL BOTTOM long edge!) */}
      {position === 'back' && zoomPresets.length > 0 && isLandscape && (
        <Animated.View
          pointerEvents="box-none"
          style={[landscapeRulerStyle, { opacity: hudFade }]}
        >
          <ZoomRulerControl
            zoom={displayedZoom}
            minZoom={capabilities.zoomRange[0]}
            maxZoom={capabilities.zoomRange[1]}
            presets={zoomPresets}
            activeLensLabel={activeLensLabel}
            orientation={uiOrientation}
            externalExpanded={rulerPinchActive}
            maxWidth={landscapeRulerW}
            onZoomChange={handleZoomChange}
          />
        </Animated.View>
      )}

      {/* Transient Pinch-Zoom & Active Physical Lens Badge (ENTIRE pill rotates with gyro!) */}
      {pinchZoomBadge !== null && (
        <View
          pointerEvents="none"
          style={[styles.centerFloatWrap, { top: midY - 20 }]}
        >
          <OrientationRotator orientation={uiOrientation}>
            <View style={styles.zoomFloatBadge}>
              <Text style={styles.zoomFloatText}>
                {pinchZoomBadge.toFixed(1)}× · {Math.round(pinchZoomBadge * BASE_FOCAL_MM)}mm · {activeLensLabel}
              </Text>
            </View>
          </OrientationRotator>
        </View>
      )}

      {/* Toast Notification (ENTIRE pill rotates with gyro!) */}
      {toastMsg && (
        <View
          pointerEvents="none"
          style={[styles.centerFloatWrap, { top: midY + 26, zIndex: 40 }]}
        >
          <OrientationRotator orientation={uiOrientation}>
            <View style={styles.toast}>
              <Text style={styles.toastText}>{toastMsg}</Text>
            </View>
          </OrientationRotator>
        </View>
      )}

      {/* 3. BOTTOM CAMERA DECK (Exact iPhone Camera / Blackmagic Rhythm) */}
      <View
        style={[
          styles.bottomArea,
          { paddingBottom: safeBottom + 6 },
          isLandscape && { paddingTop: 6, gap: 6 },
        ]}
      >
        <View style={isTablet ? { width: '100%', maxWidth: 720, alignSelf: 'center', gap: 10 } : { gap: isLandscape ? 6 : 10 }}>
        {/* Portrait Apple-Style Sliding Zoom Ruler (sits right above PHOTO | VIDEO) */}
        {position === 'back' && zoomPresets.length > 0 && !isLandscape && (
          <Animated.View
            style={[
              styles.zoomRow,
              { opacity: hudFade },
              isUpsideDown && { transform: [{ rotate: '180deg' }] },
            ]}
          >
            <ZoomRulerControl
              zoom={displayedZoom}
              minZoom={capabilities.zoomRange[0]}
              maxZoom={capabilities.zoomRange[1]}
              presets={zoomPresets}
              activeLensLabel={activeLensLabel}
              orientation={uiOrientation}
              externalExpanded={rulerPinchActive}
              maxWidth={Math.min(winW - 36, 332)}
              onZoomChange={handleZoomChange}
            />
          </Animated.View>
        )}

        {/* Mode Switcher: PHOTO | VIDEO */}
        <View style={styles.modeRow}>
          <Pressable
            style={styles.modeBtn}
            onPress={() => void switchMode('photo')}
          >
            <OrientationRotator orientation={uiOrientation} style={styles.modeBtnInner}>
              <Text style={[styles.modeText, captureMode === 'photo' && styles.modeTextActive]}>
                拍照
              </Text>
              <View style={[styles.modeDot, captureMode !== 'photo' && { opacity: 0 }]} />
            </OrientationRotator>
          </Pressable>
          <Pressable
            style={styles.modeBtn}
            onPress={() => void switchMode('video')}
          >
            <OrientationRotator orientation={uiOrientation} style={styles.modeBtnInner}>
              <Text style={[styles.modeText, captureMode === 'video' && styles.modeTextActive]}>
                录像
              </Text>
              <View style={[styles.modeDot, captureMode !== 'video' && { opacity: 0 }]} />
            </OrientationRotator>
          </Pressable>
        </View>

        {/* Primary Shutter Row: Thumbnail (94px slot) | Shutter (exact center!) | Beauty + Flip (94px slot) */}
        <View style={styles.shutterRow}>
          {/* Left slot matches rightCluster width so shutter stays dead-center */}
          <View style={styles.leftCluster}>
            <Pressable
              style={styles.thumbBtn}
              onPress={() => {
                void refreshClips();
                setSheetTab('clips');
              }}
            >
              <OrientationRotator orientation={uiOrientation} style={styles.thumbInner}>
                {latestThumb ? (
                  <Image source={{ uri: latestThumb }} style={styles.thumbImg} />
                ) : (
                  <Film size={20} color={COLORS.textMuted} />
                )}
              </OrientationRotator>
              {clips.length > 0 && (
                <View style={styles.thumbCount}>
                  <Text style={styles.thumbCountText}>{clips.length}</Text>
                </View>
              )}
            </Pressable>
          </View>

          {/* Center: Adaptive Shutter Button */}
          <Pressable onPress={() => void handleShutterPress()}>
            <Animated.View style={[styles.shutterOuter, { transform: [{ scale: shutterScale }] }]}>
              <View
                style={[
                  styles.shutterInner,
                  captureMode === 'photo' ? styles.shutterPhoto : styles.shutterVideo,
                  isRecording && styles.shutterRecording,
                ]}
              />
            </Animated.View>
          </Pressable>

          {/* Right: Beauty + Flip Camera */}
          <View style={styles.rightCluster}>
            <Pressable
              style={[styles.miniCircle, beauty.enabled && styles.miniCircleCyan]}
              onPress={() => setSheetTab('beauty')}
            >
              <OrientationRotator orientation={uiOrientation}>
                <Sparkles size={17} color={beauty.enabled ? '#000' : COLORS.text} />
              </OrientationRotator>
            </Pressable>
            <Pressable style={styles.flipBtn} onPress={handleFlipCamera}>
              <OrientationRotator orientation={uiOrientation}>
                <RefreshCcw size={21} color={COLORS.text} />
              </OrientationRotator>
            </Pressable>
          </View>
        </View>
        </View>
      </View>

      {/* 4. PARAMETER DIAL BOTTOM SHEET (Pixel-aligned dark sheet, upright in landscape!) */}
      <Modal
        visible={activeDial !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setActiveDial(null)}
      >
        <View style={[styles.sheetOverlay, (isLandscape || isTablet) && styles.sheetOverlayLandscape]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setActiveDial(null)}
          />
          <View style={sheetWrapperStyle}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>
                {activeDial === 'fps' && '帧率 (FPS)'}
                {activeDial === 'shutter' && '快门速度'}
                {activeDial === 'iso' && `ISO 感光度 · ${displayedIso}`}
                {activeDial === 'wb' && `白平衡色温 · ${displayedWb}K`}
                {activeDial === 'ev' && `曝光补偿 · ${exposureBias >= 0 ? `+${exposureBias.toFixed(1)}` : exposureBias.toFixed(1)} EV`}
                {activeDial === 'res' && '分辨率 / 编码 / 色彩 / 防抖'}
              </Text>
              <Pressable hitSlop={10} onPress={() => setActiveDial(null)}>
                <X size={20} color={COLORS.textMuted} />
              </Pressable>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.sheetBody}
              bounces={false}
            >
              {activeDial === 'fps' && (
                <View style={styles.chipWrap}>
                  {(capabilities.fpsOptions.length ? capabilities.fpsOptions : [24, 25, 30, 60]).map((fps) =>
                    renderPillOption(fps, `${fps} fps`, settings.fps === fps, () =>
                      applyCameraPatch({ fps })
                    )
                  )}
                </View>
              )}

              {activeDial === 'shutter' && (
                <View style={{ gap: 12 }}>
                  <View style={styles.switchRow}>
                    <Text style={styles.rowLabel}>自动曝光 (AE)</Text>
                    <Switch
                      value={settings.autoExposure}
                      onValueChange={(v) => applyCameraPatch({ autoExposure: v })}
                      style={styles.compactSwitch}
                    />
                  </View>
                  <View style={styles.chipWrap}>
                    {renderPillOption(
                      '180deg',
                      `180° 电影 (1/${settings.fps * 2})`,
                      !settings.autoExposure && settings.shutterDenominator === settings.fps * 2,
                      () =>
                        applyCameraPatch({
                          autoExposure: false,
                          shutterDenominator: settings.fps * 2,
                          iso: displayedIso,
                        })
                    )}
                    {SHUTTER_PRESETS.map((d) =>
                      renderPillOption(
                        d,
                        `1/${d}`,
                        !settings.autoExposure && settings.shutterDenominator === d,
                        () =>
                          applyCameraPatch({
                            autoExposure: false,
                            shutterDenominator: d,
                            iso: displayedIso,
                          })
                      )
                    )}
                  </View>
                </View>
              )}

              {activeDial === 'iso' && (
                <View style={{ gap: 12 }}>
                  <View style={styles.switchRow}>
                    <Text style={styles.rowLabel}>自动曝光 (AE)</Text>
                    <Switch
                      value={settings.autoExposure}
                      onValueChange={(v) => applyCameraPatch({ autoExposure: v })}
                      style={styles.compactSwitch}
                    />
                  </View>
                  <Slider
                    style={styles.sheetSlider}
                    minimumValue={Math.max(25, Math.round(capabilities.isoRange[0]))}
                    maximumValue={Math.min(6400, Math.round(capabilities.isoRange[1]))}
                    step={25}
                    value={displayedIso}
                    minimumTrackTintColor={COLORS.amber}
                    maximumTrackTintColor="#334155"
                    thumbTintColor={COLORS.amber}
                    onValueChange={(val) =>
                      applyCameraPatch({
                        autoExposure: false,
                        iso: Math.round(val),
                        shutterDenominator: displayedShutter,
                      })
                    }
                  />
                  <View style={styles.chipWrap}>
                    {[50, 100, 200, 400, 800, 1600, 3200]
                      .filter((v) => v >= capabilities.isoRange[0] && v <= capabilities.isoRange[1])
                      .map((v) =>
                        renderPillOption(
                          v,
                          String(v),
                          !settings.autoExposure && Math.abs(settings.iso - v) < 25,
                          () =>
                            applyCameraPatch({
                              autoExposure: false,
                              iso: v,
                              shutterDenominator: displayedShutter,
                            })
                        )
                      )}
                  </View>
                </View>
              )}

              {activeDial === 'wb' && (
                <View style={{ gap: 12 }}>
                  <View style={styles.switchRow}>
                    <Text style={styles.rowLabel}>自动白平衡 (AWB)</Text>
                    <Switch
                      value={settings.autoWhiteBalance}
                      onValueChange={(v) => applyCameraPatch({ autoWhiteBalance: v })}
                      style={styles.compactSwitch}
                    />
                  </View>
                  <Slider
                    style={styles.sheetSlider}
                    minimumValue={2500}
                    maximumValue={8000}
                    step={100}
                    value={displayedWb}
                    minimumTrackTintColor={COLORS.amber}
                    maximumTrackTintColor="#334155"
                    thumbTintColor={COLORS.amber}
                    onValueChange={(val) =>
                      applyCameraPatch({
                        autoWhiteBalance: false,
                        whiteBalanceKelvin: Math.round(val),
                      })
                    }
                  />
                  <View style={styles.chipWrap}>
                    {WB_PRESETS.map((item) =>
                      renderPillOption(
                        item.k,
                        `${item.label} ${item.k}K`,
                        !settings.autoWhiteBalance &&
                          Math.abs(settings.whiteBalanceKelvin - item.k) < 150,
                        () =>
                          applyCameraPatch({ autoWhiteBalance: false, whiteBalanceKelvin: item.k })
                      )
                    )}
                  </View>
                </View>
              )}

              {activeDial === 'ev' && (
                <Slider
                  style={styles.sheetSlider}
                  minimumValue={-3.0}
                  maximumValue={3.0}
                  step={0.1}
                  value={exposureBias}
                  minimumTrackTintColor={COLORS.amber}
                  maximumTrackTintColor="#334155"
                  thumbTintColor={COLORS.amber}
                  onValueChange={(v) => applyCameraPatch({ exposureBias: Number(v.toFixed(1)) })}
                />
              )}

              {activeDial === 'res' && (
                <View style={{ gap: 12 }}>
                  <View style={styles.chipWrap}>
                    {capabilities.resolutions.map((r: ResolutionOption) =>
                      renderPillOption(
                        r.label,
                        r.label,
                        settings.resolution.width === r.width,
                        () => applyCameraPatch({ resolution: r })
                      )
                    )}
                    {(['h264', 'hevc'] as const).map((c) =>
                      renderPillOption(c, c.toUpperCase(), codec === c, () =>
                        applyCameraPatch({ codec: c })
                      )
                    )}
                  </View>
                  <View style={styles.chipWrap}>
                    {(
                      [
                        { id: 'rec709', label: 'Rec.709' },
                        { id: 'hdr10', label: 'HLG HDR' },
                        ...(capabilities.supportsAppleLog
                          ? [{ id: 'apple-log' as ColorProfile, label: 'Apple Log' }]
                          : []),
                      ] as Array<{ id: ColorProfile; label: string }>
                    ).map((cp) =>
                      renderPillOption(cp.id, cp.label, settings.colorProfile === cp.id, () =>
                        applyCameraPatch({ colorProfile: cp.id })
                      )
                    )}
                  </View>
                  <View style={styles.chipWrap}>
                    {(
                      [
                        { id: 'off', label: '防抖关' },
                        { id: 'standard', label: '标准防抖' },
                        { id: 'cinematic', label: '电影级防抖' },
                      ] as const
                    ).map((s) =>
                      renderPillOption(s.id, s.label, settings.stabilization === s.id, () =>
                        applyCameraPatch({ stabilization: s.id })
                      )
                    )}
                  </View>
                </View>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* 5. TOOL SHEETS: PRO SETTINGS / BEAUTY / CLIPS / LAN */}
      <Modal
        visible={sheetTab !== null}
        transparent
        animationType={isLandscape || isTablet ? 'fade' : 'slide'}
        onRequestClose={() => setSheetTab(null)}
      >
        <View style={[styles.sheetOverlay, (isLandscape || isTablet) && styles.sheetOverlayLandscape]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setSheetTab(null)}
          />
          <View style={sheetWrapperStyle}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>
                {sheetTab === 'pro' && '专业设置与辅助工具'}
                {sheetTab === 'beauty' && `人像美颜 (${tierDecision?.tier ?? 'T1'} · Metal GPU)`}
                {sheetTab === 'clips' && `本地素材库 (${clips.length})`}
                {sheetTab === 'lan' && '接入桌面导播台'}
              </Text>
              <Pressable hitSlop={10} onPress={() => setSheetTab(null)}>
                <X size={20} color={COLORS.textMuted} />
              </Pressable>
            </View>

            {sheetTab === 'pro' && (
              <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.sheetBody}>
                <View style={styles.section}>
                  <View style={styles.sectionHead}>
                    <Focus size={15} color={COLORS.amber} />
                    <Text style={styles.rowLabel}>
                      手动对焦 (MF) · {Math.round((settings.autoFocus ? telemetry.lensPosition : settings.focusDistance) * 100)}%
                    </Text>
                    <Switch
                      value={!settings.autoFocus}
                      onValueChange={(manual) =>
                        applyCameraPatch({
                          autoFocus: !manual,
                          focusDistance: telemetry.lensPosition,
                        })
                      }
                      style={styles.compactSwitch}
                    />
                  </View>
                  <Slider
                    style={styles.sheetSlider}
                    minimumValue={0}
                    maximumValue={1}
                    step={0.01}
                    value={settings.autoFocus ? telemetry.lensPosition : settings.focusDistance}
                    minimumTrackTintColor={COLORS.amber}
                    maximumTrackTintColor="#334155"
                    thumbTintColor={COLORS.amber}
                    onValueChange={(v) =>
                      applyCameraPatch({ autoFocus: false, focusDistance: Number(v.toFixed(2)) })
                    }
                  />
                </View>

                <View style={styles.section}>
                  <View style={styles.sectionHead}>
                    <Grid3X3 size={15} color={COLORS.amber} />
                    <Text style={styles.rowLabel}>构图参考线</Text>
                  </View>
                  <View style={styles.chipWrap}>
                    {GUIDE_OPTIONS.map((g) =>
                      renderPillOption(g.id, g.label, guideMode === g.id, () => setGuideMode(g.id))
                    )}
                  </View>
                </View>

                <View style={styles.section}>
                  <View style={styles.sectionHead}>
                    <Aperture size={15} color={COLORS.cyan} />
                    <Text style={styles.rowLabel}>当前物理镜头：{activeLensLabel}</Text>
                  </View>
                  <Text style={styles.helperText}>
                    设备支持变焦范围 {capabilities.zoomRange[0]}× – {capabilities.zoomRange[1]}× · 左右滑动焦距条或双指捏合无极切换物理镜头 · 长按画面锁定 AE/AF · 常亮防息屏已开启。
                  </Text>
                </View>

                <Button
                  mode="outlined"
                  icon={() => <Clapperboard size={16} color={COLORS.amber} />}
                  onPress={() => {
                    setSheetTab(null);
                    void stopLanConnection();
                    onSwitchToDirector();
                  }}
                >
                  切换至无线移动导播台
                </Button>
              </ScrollView>
            )}

            {sheetTab === 'beauty' && (
              <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.sheetBody}>
                <View style={styles.switchRow}>
                  <Text style={styles.rowLabel}>启用 Metal 美颜（拍照生效）</Text>
                  <Switch
                    value={beauty.enabled}
                    onValueChange={(v) => applyBeautyPatch({ enabled: v })}
                    style={styles.compactSwitch}
                  />
                </View>
                <View style={styles.section}>
                  <Text style={styles.rowLabel}>皮肤美白：{beauty.skinWhitening}</Text>
                  <Slider
                    style={styles.sheetSlider}
                    minimumValue={0}
                    maximumValue={100}
                    step={1}
                    value={beauty.skinWhitening}
                    minimumTrackTintColor={COLORS.cyan}
                    maximumTrackTintColor="#334155"
                    thumbTintColor={COLORS.cyan}
                    onValueChange={(v) => applyBeautyPatch({ enabled: true, skinWhitening: Math.round(v) })}
                  />
                </View>
                <View style={styles.section}>
                  <Text style={styles.rowLabel}>保边磨皮：{beauty.skinSmoothing}</Text>
                  <Slider
                    style={styles.sheetSlider}
                    minimumValue={0}
                    maximumValue={100}
                    step={1}
                    value={beauty.skinSmoothing}
                    minimumTrackTintColor={COLORS.cyan}
                    maximumTrackTintColor="#334155"
                    thumbTintColor={COLORS.cyan}
                    onValueChange={(v) => applyBeautyPatch({ enabled: true, skinSmoothing: Math.round(v) })}
                  />
                </View>
                <View style={styles.section}>
                  <Text style={styles.rowLabel}>肤色冷暖：{beauty.warmth > 0 ? `+${beauty.warmth}` : beauty.warmth}</Text>
                  <Slider
                    style={styles.sheetSlider}
                    minimumValue={-30}
                    maximumValue={40}
                    step={1}
                    value={beauty.warmth}
                    minimumTrackTintColor={COLORS.amber}
                    maximumTrackTintColor="#334155"
                    thumbTintColor={COLORS.amber}
                    onValueChange={(v) => applyBeautyPatch({ enabled: true, warmth: Math.round(v) })}
                  />
                </View>
              </ScrollView>
            )}

            {sheetTab === 'clips' && (
              <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.sheetBody}>
                {clips.length === 0 ? (
                  <Text style={styles.emptyText}>暂无素材，拍照或录像后会同时存入系统相册和此处。</Text>
                ) : (
                  <View style={styles.clipGrid}>
                    {clips.map((c) => (
                      <View key={c.filePath} style={[styles.clipTile, { width: clipTileW }]}>
                        {thumbMap[c.filePath] ? (
                          <Image source={{ uri: thumbMap[c.filePath] }} style={styles.clipThumb} />
                        ) : (
                          <View style={[styles.clipThumb, styles.center]}>
                            <Film size={24} color={COLORS.textDim} />
                          </View>
                        )}
                        <View style={styles.clipFooter}>
                          <Text style={styles.clipLabel} numberOfLines={1}>
                            {c.type === 'video' ? `${c.durationSec.toFixed(1)}s` : '照片'} · {formatBytes(c.sizeBytes)}
                          </Text>
                          <Pressable
                            hitSlop={6}
                            onPress={() =>
                              Alert.alert('删除素材', `确定删除 ${c.fileName}？`, [
                                { text: '取消', style: 'cancel' },
                                {
                                  text: '删除',
                                  style: 'destructive',
                                  onPress: () =>
                                    void CineCameraBridge.deleteRecordedClip(c.filePath).then(refreshClips),
                                },
                              ])
                            }
                          >
                            <Trash2 size={15} color={COLORS.red} />
                          </Pressable>
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </ScrollView>
            )}

            {sheetTab === 'lan' && (
              <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.sheetBody}>
                <Text style={styles.helperText}>
                  手机与电脑连接同一 Wi-Fi 或热点。点击「扫码配对」直接扫描桌面导播台二维码即可一键接入低延迟推流。
                </Text>
                <TextInput
                  mode="outlined"
                  label="桌面导播台地址 (WebSocket)"
                  value={wsUrl}
                  onChangeText={setWsUrl}
                  autoCapitalize="none"
                  autoCorrect={false}
                  dense
                />
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <TextInput
                    mode="outlined"
                    label="机位名称"
                    value={camName}
                    onChangeText={setCamName}
                    style={{ flex: 1 }}
                    dense
                  />
                  <TextInput
                    mode="outlined"
                    label="Token"
                    value={lanToken}
                    onChangeText={setLanToken}
                    autoCapitalize="none"
                    style={{ width: 116 }}
                    dense
                  />
                </View>
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
                  <Button
                    mode="outlined"
                    icon={() => <QrCode size={16} color={COLORS.amber} />}
                    onPress={handleToggleQrScan}
                    style={{ flex: 1 }}
                  >
                    扫码配对
                  </Button>
                  <Button
                    mode="contained"
                    buttonColor={lanStatus === 'connected' ? COLORS.redDark : COLORS.amber}
                    textColor={lanStatus === 'connected' ? '#fff' : '#000'}
                    icon={() =>
                      lanStatus === 'connected' ? (
                        <X size={16} color="#fff" />
                      ) : (
                        <Check size={16} color="#000" />
                      )
                    }
                    onPress={() => {
                      if (lanStatus === 'connected' || lanStatus === 'connecting') {
                        void stopLanConnection();
                      } else {
                        connectToDirector(wsUrl);
                      }
                    }}
                    style={{ flex: 1 }}
                  >
                    {lanStatus === 'connected' ? '断开连接' : '连接推流'}
                  </Button>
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
  root: { flex: 1, backgroundColor: '#000', borderWidth: 3 },
  center: { alignItems: 'center', justifyContent: 'center' },
  gridH: { position: 'absolute', left: 0, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: 'rgba(255,255,255,0.32)' },
  gridV: { position: 'absolute', top: 0, bottom: 0, width: StyleSheet.hairlineWidth, backgroundColor: 'rgba(255,255,255,0.32)' },
  safeFrame: { width: '80%', height: '76%', borderWidth: 1, borderColor: 'rgba(255,255,255,0.3)' },
  crossH: { position: 'absolute', width: 24, height: 1.5, backgroundColor: 'rgba(245,158,11,0.8)' },
  crossV: { position: 'absolute', width: 1.5, height: 24, backgroundColor: 'rgba(245,158,11,0.8)' },
  scopeMask: { position: 'absolute', left: 0, right: 0, backgroundColor: 'rgba(0,0,0,0.68)' },
  vertFrame: { width: '50%', height: '82%', borderWidth: 1.5, borderColor: 'rgba(56,189,248,0.65)' },
  reticle: { position: 'absolute', width: 68, height: 68 },
  rc: { position: 'absolute', width: 14, height: 14, borderColor: COLORS.amber },
  rcLocked: { borderColor: '#fbbf24' },
  rcTL: { top: 0, left: 0, borderTopWidth: 2, borderLeftWidth: 2 },
  rcTR: { top: 0, right: 0, borderTopWidth: 2, borderRightWidth: 2 },
  rcBL: { bottom: 0, left: 0, borderBottomWidth: 2, borderLeftWidth: 2 },
  rcBR: { bottom: 0, right: 0, borderBottomWidth: 2, borderRightWidth: 2 },
  qrFrame: { width: 220, height: 220, backgroundColor: 'rgba(0,0,0,0.1)' },
  qrTip: { marginTop: 14, color: '#fff', fontSize: 13, fontWeight: '700', backgroundColor: 'rgba(0,0,0,0.75)', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 999, overflow: 'hidden' },
  flashOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(255,255,255,0.65)' },
  permOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(7,9,13,0.94)', alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12, zIndex: 50 },
  permTitle: { color: COLORS.text, fontSize: 18, fontWeight: '700' },
  permSub: { color: COLORS.textMuted, fontSize: 13, textAlign: 'center', lineHeight: 20 },

  topArea: { position: 'absolute', top: 0, left: 10, right: 10, gap: 8, zIndex: 20 },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  topChipLandscapeSlot: { width: 34, height: 80, alignItems: 'center', justifyContent: 'center' },
  topChipRotatorLandscape: { width: 82, height: 32, alignItems: 'center', justifyContent: 'center' },
  topChip: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, backgroundColor: 'rgba(12,12,14,0.76)', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.16)' },
  topChipText: { color: COLORS.text, fontSize: 11.5, fontWeight: '700', fontVariant: ['tabular-nums'], flexShrink: 0 },
  recPill: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(185,28,28,0.92)', paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999 },
  recDotCircle: { width: 33, height: 33, borderRadius: 17, backgroundColor: 'rgba(185,28,28,0.92)', alignItems: 'center', justifyContent: 'center' },
  recInlinePill: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(185,28,28,0.92)', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, marginRight: 4 },
  formatInlineChip: { backgroundColor: 'rgba(255,255,255,0.1)', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, marginRight: 4 },
  formatInlineText: { color: COLORS.text, fontSize: 10.5, fontWeight: '700', fontVariant: ['tabular-nums'] },
  recDotLive: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#fff' },
  recPillText: { color: '#fff', fontSize: 12, fontWeight: '800', fontVariant: ['tabular-nums'] },
  topCenter: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  badgePill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  badgePillText: { color: '#fff', fontSize: 10, fontWeight: '800' },
  topIcons: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  iconCircle: { width: 33, height: 33, borderRadius: 17, backgroundColor: 'rgba(12,12,14,0.76)', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  iconCircleAmber: { backgroundColor: COLORS.amber, borderColor: COLORS.amber },
  iconCircleCyan: { borderColor: 'rgba(255,255,255,0.45)', backgroundColor: 'rgba(38,38,42,0.9)' },
  directorIconBtn: { width: 33, height: 33, borderRadius: 17, backgroundColor: 'rgba(24,24,27,0.92)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.28)', alignItems: 'center', justifyContent: 'center' },

  proStripWrap: { backgroundColor: COLORS.surfaceGlass, borderRadius: 12, borderWidth: 1, borderColor: COLORS.border, overflow: 'hidden' },
  proStrip: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, paddingVertical: 5, gap: 4 },
  proCell: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: 8, alignItems: 'center' },
  proCellActive: { backgroundColor: COLORS.amberSoft },
  proLabel: { color: COLORS.textMuted, fontSize: 9, fontWeight: '700', letterSpacing: 0.4 },
  proVal: { color: COLORS.text, fontSize: 12, fontWeight: '800', fontVariant: ['tabular-nums'] },
  proValManual: { color: COLORS.amber },
  metaDivider: { width: 1, height: 22, backgroundColor: COLORS.border, marginHorizontal: 4 },
  sysMini: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 4 },
  sysMiniText: { color: COLORS.textMuted, fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  vuSlimTrack: { height: 2.5, backgroundColor: 'rgba(255,255,255,0.08)' },
  vuSlimFill: { height: '100%' },

  centerFloatWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 35 },
  zoomFloatBadge: { backgroundColor: 'rgba(10,12,16,0.78)', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: 'rgba(245,158,11,0.55)' },
  zoomFloatText: { color: COLORS.amber, fontSize: 13, fontWeight: '800', fontVariant: ['tabular-nums'] },
  toast: { backgroundColor: 'rgba(14,17,22,0.92)', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: COLORS.border },
  toastText: { color: COLORS.text, fontSize: 12, fontWeight: '700' },

  bottomArea: { position: 'absolute', left: 0, right: 0, bottom: 0, gap: 10, paddingHorizontal: 18, zIndex: 20, backgroundColor: 'rgba(0,0,0,0.34)', paddingTop: 10 },
  zoomRow: { alignItems: 'center' },

  modeRow: { flexDirection: 'row', justifyContent: 'center', gap: 28 },
  modeBtn: { alignItems: 'center', justifyContent: 'center', paddingVertical: 2, minWidth: 42 },
  modeBtnInner: { alignItems: 'center', gap: 4 },
  modeText: { color: COLORS.textMuted, fontSize: 13, fontWeight: '700', letterSpacing: 1 },
  modeTextActive: { color: COLORS.amber },
  modeDot: { width: 5, height: 5, borderRadius: 2.5, backgroundColor: COLORS.amber },

  shutterRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 6 },
  leftCluster: { width: 94, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start' },
  thumbBtn: { width: 50, height: 50, borderRadius: 12, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.12)', borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.28)' },
  thumbInner: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
  thumbImg: { width: '100%', height: '100%' },
  thumbCount: { position: 'absolute', right: 3, bottom: 3, backgroundColor: 'rgba(0,0,0,0.75)', borderRadius: 99, paddingHorizontal: 5, paddingVertical: 1 },
  thumbCountText: { color: '#fff', fontSize: 9, fontWeight: '800' },
  shutterOuter: { width: 76, height: 76, borderRadius: 38, borderWidth: 4, borderColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  shutterInner: { width: 60, height: 60, borderRadius: 30 },
  shutterPhoto: { backgroundColor: '#fff' },
  shutterVideo: { backgroundColor: COLORS.redDark },
  shutterRecording: { width: 30, height: 30, borderRadius: 7, backgroundColor: COLORS.red },
  rightCluster: { width: 94, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 },
  miniCircle: { width: 36, height: 36, borderRadius: 18, backgroundColor: COLORS.surfaceGlass, borderWidth: 1, borderColor: COLORS.border, alignItems: 'center', justifyContent: 'center' },
  miniCircleCyan: { backgroundColor: COLORS.cyan, borderColor: COLORS.cyan },
  flipBtn: { width: 50, height: 50, borderRadius: 25, backgroundColor: 'rgba(255,255,255,0.14)', borderWidth: 1, borderColor: COLORS.border, alignItems: 'center', justifyContent: 'center' },

  sheetOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.58)', justifyContent: 'flex-end' },
  sheetOverlayLandscape: { justifyContent: 'center', alignItems: 'center' },
  sheet: { backgroundColor: COLORS.surface, borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 18, paddingTop: 10, borderTopWidth: 1, borderColor: COLORS.border },
  sheetCardLandscape: { backgroundColor: COLORS.surface, borderRadius: 20, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 14, borderWidth: 1, borderColor: COLORS.border },
  sheetHandle: { width: 38, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.22)', alignSelf: 'center', marginBottom: 10 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  sheetTitle: { color: COLORS.text, fontSize: 15, fontWeight: '800', flex: 1, paddingRight: 10 },
  sheetBody: { gap: 14, paddingBottom: 12 },
  section: { gap: 8 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32 },
  rowLabel: { color: COLORS.text, fontSize: 13, fontWeight: '600', flex: 1 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 34 },
  compactSwitch: { transform: [{ scale: 0.9 }] },
  sheetSlider: { width: '100%', height: 34 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  optionPill: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 999, backgroundColor: COLORS.surfaceHigh, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  optionPillSelected: { backgroundColor: COLORS.amberSoft, borderColor: COLORS.amber },
  optionPillText: { color: COLORS.text, fontSize: 12.5, fontWeight: '700', fontVariant: ['tabular-nums'] },
  optionPillTextSelected: { color: COLORS.amber, fontWeight: '800' },
  helperText: { color: COLORS.textMuted, fontSize: 12, lineHeight: 18 },
  emptyText: { color: COLORS.textMuted, fontSize: 13, textAlign: 'center', paddingVertical: 24 },
  clipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  clipTile: { backgroundColor: COLORS.surfaceHigh, borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: COLORS.border },
  clipThumb: { width: '100%', height: 112, backgroundColor: '#090c12' },
  clipFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 8, paddingVertical: 7 },
  clipLabel: { color: COLORS.textMuted, fontSize: 11, fontWeight: '600', flex: 1 },
});
