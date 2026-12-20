import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Slider from '@react-native-community/slider';
import {
  Button,
  Chip,
  SegmentedButtons,
  Surface,
  Switch,
  TextInput,
} from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Camera,
  Check,
  Circle,
  Grid2X2,
  Monitor,
  MonitorPlay,
  RefreshCw,
  Scissors,
  Smartphone,
  Sparkles,
  Square,
  Tv,
  Video,
  Wand2,
  Wifi,
  X,
  Zap,
} from 'lucide-react-native';
import { RTCView } from 'react-native-webrtc';
import type {
  CameraDeviceInfo,
  CompositeLayoutPreset,
  DirectorStateMessage,
  RecordingMode,
} from '@cinelan/protocol';
import { CineLanMobileClient } from '../services/LanClient';
import { WebRtcMonitorClient } from '../services/WebRtcMonitorClient';
import { COLORS } from '../theme';

interface MobileDirectorScreenProps {
  onSwitchToCamera: () => void;
}

const COMPOSITE_PRESETS: Array<{ id: CompositeLayoutPreset; label: string }> = [
  { id: 'pip-br', label: '画中画(右下)' },
  { id: 'pip-bl', label: '画中画(左下)' },
  { id: 'split-h', label: '左右二分' },
  { id: 'split-v', label: '上下二分' },
  { id: 'triple', label: '一大两小' },
  { id: 'quad', label: '四宫格' },
];

function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

/**
 * Rebuilt ATEM-style Wireless Switcher & Live Monitor for CineLAN Mobile.
 * Desktop Electron Hub is the single source of truth:
 * - Receives live WebRTC PGM + Multiview video streams directly from desktop canvases.
 * - Tap any multiview tile to preview, double-tap to CUT-TO live!
 * - Big tactile CUT / AUTO / REC / Photo / Sync buttons dispatch `director:command`.
 * - Full remote camera control (ISO / Shutter / WB / Torch / Beauty / Capture) for phone sources.
 */
export const MobileDirectorScreen: React.FC<MobileDirectorScreenProps> = ({
  onSwitchToCamera,
}) => {
  const insets = useSafeAreaInsets();
  const [wsUrl, setWsUrl] = useState('ws://192.168.1.100:9876/ws');
  const [token, setToken] = useState('');
  const [status, setStatus] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const [rttMs, setRttMs] = useState(0);
  const [monitorView, setMonitorView] = useState<'pgm' | 'mv' | 'split'>('split');
  const [dirState, setDirState] = useState<DirectorStateMessage | null>(null);
  const [allDevices, setAllDevices] = useState<CameraDeviceInfo[]>([]);
  const [pgmStreamUrl, setPgmStreamUrl] = useState<string | null>(null);
  const [mvStreamUrl, setMvStreamUrl] = useState<string | null>(null);
  const [clockTick, setClockTick] = useState(0);

  const clientRef = useRef<CineLanMobileClient | null>(null);
  const monitorRef = useRef<WebRtcMonitorClient | null>(null);
  const lastTileTapRef = useRef<{ id: string; at: number }>({ id: '', at: 0 });

  useEffect(() => {
    const id = `mobile-director-${Math.random().toString(36).slice(2, 7)}`;
    const monitor = new WebRtcMonitorClient(({ programStreamUrl, multiviewStreamUrl }) => {
      setPgmStreamUrl(programStreamUrl);
      setMvStreamUrl(multiviewStreamUrl);
    });
    monitorRef.current = monitor;

    const client = new CineLanMobileClient(id, {
      onStatusChange: (st) => {
        setStatus(st);
        if (st === 'disconnected') {
          monitor.stop();
          setDirState(null);
        }
      },
      onTallyChange: () => {},
      onRemoteSettings: () => {},
      onRemoteBeauty: () => {},
      onRemoteCapturePhoto: () => {},
      onRemoteRecordCommand: () => {},
      onDeviceListUpdate: (devices) => setAllDevices(devices),
      onLatencyUpdate: (rtt) => setRttMs(rtt),
      onWelcome: (directorId) => {
        monitor.requestStreams(id, directorId, (msg) => client.send(msg));
      },
      onDirectorState: (state) => {
        setDirState(state);
        monitor.setExpectedStreamIds(
          state.monitor.programStreamId,
          state.monitor.multiviewStreamId
        );
      },
      onWebRtcOffer: (fromId, sdp) => {
        void monitor.handleOffer(fromId, sdp, (msg) => client.send(msg));
      },
      onWebRtcIce: (candidate) => {
        void monitor.handleIceCandidate(candidate);
      },
    });
    clientRef.current = client;

    return () => {
      monitor.stop();
      client.disconnect();
    };
  }, []);

  // Refresh live recording timer every 250ms while recording
  useEffect(() => {
    if (!dirState?.isRecording) return;
    const t = setInterval(() => setClockTick((c) => c + 1), 250);
    return () => clearInterval(t);
  }, [dirState?.isRecording]);

  const sendCommand = (
    action:
      | 'set-preview'
      | 'cut'
      | 'auto'
      | 'cut-to'
      | 'set-mode'
      | 'set-composite'
      | 'record-start'
      | 'record-stop'
      | 'capture-photo'
      | 'sync-profile',
    extra?: { deviceId?: string; mode?: RecordingMode; compositePreset?: CompositeLayoutPreset }
  ) => {
    const client = clientRef.current;
    if (!client) return;
    client.send({
      type: 'director:command',
      fromId: client.deviceId,
      action,
      ...extra,
    });
  };

  const handleToggleConnect = () => {
    if (status === 'connected' || status === 'connecting') {
      monitorRef.current?.stop();
      clientRef.current?.disconnect();
      return;
    }
    clientRef.current?.connect({
      wsUrl: wsUrl.trim(),
      name: Platform.OS === 'ios' ? 'iPhone 导播台' : 'Android 导播台',
      model: Platform.OS === 'ios' ? 'iOS ATEM Switcher' : 'Android ATEM Switcher',
      role: 'director',
      token: token.trim() || undefined,
    });
  };

  const handleMultiviewTap = (slotId: string) => {
    const now = Date.now();
    if (lastTileTapRef.current.id === slotId && now - lastTileTapRef.current.at < 360) {
      sendCommand('cut-to', { deviceId: slotId });
      lastTileTapRef.current = { id: '', at: 0 };
    } else {
      sendCommand('set-preview', { deviceId: slotId });
      lastTileTapRef.current = { id: slotId, at: now };
    }
  };

  const elapsedMs = useMemo(() => {
    if (!dirState?.isRecording || !dirState.recordingStartedAtMs) return 0;
    const estServerNow = Date.now() - (clientRef.current?.getOffsetMs() ?? 0);
    return Math.max(0, estServerNow - dirState.recordingStartedAtMs + clockTick * 0);
  }, [clockTick, dirState?.isRecording, dirState?.recordingStartedAtMs]);

  const sources = dirState?.sources ?? [];
  const selectedId = dirState?.previewId || dirState?.programId || '';
  const selectedCamera = allDevices.find((d) => d.id === selectedId && d.role !== 'director');

  const sendCameraPatch = (deviceId: string, patch: Record<string, unknown>) => {
    clientRef.current?.send({
      type: 'camera:set-settings',
      deviceId,
      patch,
    });
  };

  const sendBeautyPatch = (deviceId: string, patch: Record<string, unknown>) => {
    clientRef.current?.send({
      type: 'camera:set-beauty',
      deviceId,
      patch,
    });
  };

  const sourceKindIcon = (kind: string, color: string) => {
    switch (kind) {
      case 'phone':
        return <Smartphone size={13} color={color} />;
      case 'local':
        return <Camera size={13} color={color} />;
      case 'screen':
        return <Monitor size={13} color={color} />;
      default:
        return <Tv size={13} color={color} />;
    }
  };

  return (
    <View style={[styles.root, { paddingTop: Math.max(insets.top, 8) }]}>
      {/* HEADER */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <View style={styles.headerTitleRow}>
            <View
              style={[
                styles.statusDot,
                {
                  backgroundColor:
                    status === 'connected'
                      ? COLORS.green
                      : status === 'connecting'
                        ? COLORS.amber
                        : COLORS.textDim,
                },
              ]}
            />
            <Text style={styles.title}>
              {dirState?.directorName ?? 'CineLAN 无线导播台'}
            </Text>
          </View>
          <Text style={styles.subtitle}>
            {status === 'connected'
              ? `${dirState?.masterProfileLabel || '在线'} · RTT ${rttMs}ms · ${sources.length} 路输入`
              : '连接桌面导播台以开启实时监看与无线切换'}
          </Text>
        </View>
        <Button
          mode="outlined"
          compact
          icon={() => <Camera size={14} color={COLORS.amber} />}
          onPress={() => {
            monitorRef.current?.stop();
            clientRef.current?.disconnect();
            onSwitchToCamera();
          }}
        >
          回相机
        </Button>
      </View>

      {/* DISCONNECTED VIEW */}
      {status !== 'connected' ? (
        <ScrollView contentContainerStyle={styles.body}>
          <Surface style={styles.card} elevation={2}>
            <View style={styles.cardTitleRow}>
              <Wifi size={16} color={COLORS.cyan} />
              <Text style={styles.cardTitle}>接入电脑端导播中心</Text>
            </View>
            <Text style={styles.hint}>
              打开 macOS / Windows 上的 CineLAN Director，查看顶栏 IP 与 Token 后在下方填入。连接后本机将接收实时 PGM 主监看与多机位画面墙，并可直接执行切换与同步录制。
            </Text>
            <TextInput
              mode="outlined"
              label="导播台 WebSocket 地址"
              value={wsUrl}
              onChangeText={setWsUrl}
              autoCapitalize="none"
              autoCorrect={false}
              dense
            />
            <TextInput
              mode="outlined"
              label="配对 Token (可选)"
              value={token}
              onChangeText={setToken}
              autoCapitalize="none"
              autoCorrect={false}
              dense
            />
            <Button
              mode="contained"
              loading={status === 'connecting'}
              onPress={handleToggleConnect}
              icon={() => <MonitorPlay size={16} color="#000" />}
            >
              {status === 'connecting' ? '正在连接…' : '连接并开启实时监看'}
            </Button>
          </Surface>
        </ScrollView>
      ) : (
        <ScrollView contentContainerStyle={[styles.body, { paddingBottom: Math.max(insets.bottom, 16) + 12 }]}>
          {/* 1. LIVE MONITOR SWITCHER */}
          <View style={styles.monitorBar}>
            <SegmentedButtons
              value={monitorView}
              onValueChange={(v) => setMonitorView(v as 'pgm' | 'mv' | 'split')}
              density="small"
              buttons={[
                { value: 'split', label: '双监看' },
                { value: 'pgm', label: 'PGM 主画' },
                { value: 'mv', label: '多机墙' },
              ]}
              style={{ flex: 1 }}
            />
            <Pressable
              style={styles.disconnectChip}
              onPress={handleToggleConnect}
            >
              <X size={14} color={COLORS.red} />
              <Text style={{ color: COLORS.red, fontSize: 11, fontWeight: '700' }}>断开</Text>
            </Pressable>
          </View>

          {(monitorView === 'pgm' || monitorView === 'split') && (
            <View style={[styles.monitorBox, dirState?.isRecording && styles.monitorRecBorder]}>
              {pgmStreamUrl ? (
                <RTCView streamURL={pgmStreamUrl} style={styles.monitorVideo} objectFit="contain" />
              ) : (
                <View style={styles.monitorPlaceholder}>
                  <Tv size={28} color={COLORS.textDim} />
                  <Text style={styles.placeholderText}>等待桌面 PGM 视频流…</Text>
                </View>
              )}
              <View style={styles.monitorLabelTL}>
                <Text style={styles.monitorTagText}>PGM 播出</Text>
              </View>
              {dirState?.isRecording && (
                <View style={styles.monitorRecTR}>
                  <View style={styles.recBlinkDot} />
                  <Text style={styles.monitorTagText}>REC {formatElapsed(elapsedMs)}</Text>
                </View>
              )}
            </View>
          )}

          {(monitorView === 'mv' || monitorView === 'split') && (
            <View style={styles.monitorBox}>
              {mvStreamUrl ? (
                <RTCView streamURL={mvStreamUrl} style={styles.monitorVideo} objectFit="contain" />
              ) : (
                <View style={styles.monitorPlaceholder}>
                  <Grid2X2 size={28} color={COLORS.textDim} />
                  <Text style={styles.placeholderText}>等待多机位画面墙…</Text>
                </View>
              )}
              {/* Invisible clickable tile overlay mapped to exact multiview grid */}
              {dirState && dirState.multiview.slotIds.length > 0 && (
                <View style={styles.mvTouchOverlay}>
                  {Array.from({ length: dirState.multiview.rows }).map((_, r) => (
                    <View key={r} style={styles.mvRow}>
                      {Array.from({ length: dirState.multiview.cols }).map((__, c) => {
                        const idx = r * dirState.multiview.cols + c;
                        const slotId = dirState.multiview.slotIds[idx];
                        return (
                          <Pressable
                            key={c}
                            style={styles.mvCell}
                            onPress={() => slotId && handleMultiviewTap(slotId)}
                          />
                        );
                      })}
                    </View>
                  ))}
                </View>
              )}
              <View style={[styles.monitorLabelTL, { backgroundColor: 'rgba(15,23,42,0.82)' }]}>
                <Text style={styles.monitorTagText}>多机位墙 · 单击预监 / 双击直切</Text>
              </View>
            </View>
          )}

          {/* 2. ATEM-STYLE SOURCE BUS */}
          <Surface style={styles.card} elevation={1}>
            <Text style={styles.cardTitle}>信号源总线 ({sources.length})</Text>
            <View style={styles.sourceGrid}>
              {sources.map((src, idx) => {
                const isPgm = src.id === dirState?.programId;
                const isPvw = src.id === dirState?.previewId && !isPgm;
                return (
                  <Pressable
                    key={src.id}
                    style={[
                      styles.srcKey,
                      isPgm && styles.srcKeyPgm,
                      isPvw && styles.srcKeyPvw,
                    ]}
                    onPress={() => handleMultiviewTap(src.id)}
                  >
                    <View style={styles.srcKeyTop}>
                      <Text style={styles.srcIndex}>{idx + 1}</Text>
                      {sourceKindIcon(
                        src.kind,
                        isPgm ? '#fecaca' : isPvw ? '#bbf7d0' : COLORS.textMuted
                      )}
                      {src.hasLiveVideo && <View style={styles.liveDot} />}
                    </View>
                    <Text style={styles.srcName} numberOfLines={1}>
                      {src.name}
                    </Text>
                    <Text
                      style={[
                        styles.srcTally,
                        isPgm && { color: '#fecaca' },
                        isPvw && { color: '#bbf7d0' },
                      ]}
                    >
                      {isPgm ? 'PGM' : isPvw ? 'PVW' : src.isLocalRecording ? 'ISO REC' : 'STBY'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </Surface>

          {/* 3. BIG TACTILE SWITCHER & RECORD TRANSPORT */}
          <Surface style={styles.card} elevation={2}>
            <View style={styles.transportGrid}>
              <Pressable
                style={[styles.bigBtn, { backgroundColor: COLORS.redDark }]}
                onPress={() => sendCommand('cut')}
              >
                <Scissors size={20} color="#fff" />
                <Text style={styles.bigBtnText}>CUT 硬切</Text>
              </Pressable>

              <Pressable
                style={[styles.bigBtn, { backgroundColor: '#b45309' }]}
                onPress={() => sendCommand('auto')}
              >
                <Wand2 size={20} color="#fff" />
                <Text style={styles.bigBtnText}>AUTO 淡入</Text>
              </Pressable>

              <Pressable
                style={[
                  styles.bigBtn,
                  { backgroundColor: dirState?.isRecording ? COLORS.red : '#7f1d1d', borderWidth: 1.5, borderColor: COLORS.red },
                ]}
                onPress={() =>
                  sendCommand(dirState?.isRecording ? 'record-stop' : 'record-start')
                }
              >
                {dirState?.isRecording ? (
                  <Square size={18} color="#fff" fill="#fff" />
                ) : (
                  <Circle size={18} color="#fff" fill="#fff" />
                )}
                <Text style={styles.bigBtnText}>
                  {dirState?.isRecording ? `停止 ${formatElapsed(elapsedMs)}` : '开始录制'}
                </Text>
              </Pressable>
            </View>

            <View style={styles.actionRow}>
              <Button
                mode="outlined"
                compact
                icon={() => <Camera size={14} color={COLORS.cyan} />}
                onPress={() => sendCommand('capture-photo', { deviceId: selectedId || undefined })}
                style={{ flex: 1 }}
              >
                抓拍当前画面
              </Button>
              <Button
                mode="outlined"
                compact
                icon={() => <RefreshCw size={14} color={COLORS.amber} />}
                onPress={() => sendCommand('sync-profile')}
                style={{ flex: 1 }}
              >
                一键统一机位
              </Button>
            </View>
          </Surface>

          {/* 4. RECORDING MODE & COMPOSITE PRESETS */}
          <Surface style={styles.card} elevation={1}>
            <Text style={styles.cardTitle}>录制模式</Text>
            <SegmentedButtons
              value={dirState?.recordingMode ?? 'switch-pgm'}
              onValueChange={(v) => sendCommand('set-mode', { mode: v as RecordingMode })}
              density="small"
              buttons={[
                { value: 'switch-pgm', label: 'PGM切镜', disabled: Boolean(dirState?.isRecording) },
                { value: 'multi-iso', label: '多机ISO', disabled: Boolean(dirState?.isRecording) },
                { value: 'multiview-composite', label: '多屏合成', disabled: Boolean(dirState?.isRecording) },
              ]}
            />
            {dirState?.recordingMode === 'multiview-composite' && (
              <View style={styles.chipWrap}>
                {COMPOSITE_PRESETS.map((p) => (
                  <Chip
                    key={p.id}
                    selected={dirState.compositePreset === p.id}
                    onPress={() => sendCommand('set-composite', { compositePreset: p.id })}
                    style={styles.chip}
                  >
                    {p.label}
                  </Chip>
                ))}
              </View>
            )}
          </Surface>

          {/* 5. REMOTE CAMERA CONTROL (FOR SELECTED PHONE SOURCE) */}
          {selectedCamera && (
            <Surface style={styles.card} elevation={1}>
              <View style={styles.cardTitleRow}>
                <Video size={15} color={COLORS.amber} />
                <Text style={styles.cardTitle}>远程调参 · {selectedCamera.name}</Text>
              </View>

              <View style={styles.switchRow}>
                <Text style={styles.rowLabel}>自动曝光 (AE)</Text>
                <Switch
                  value={selectedCamera.settings.autoExposure}
                  onValueChange={(v) => sendCameraPatch(selectedCamera.id, { autoExposure: v })}
                />
              </View>

              <View style={{ gap: 2 }}>
                <Text style={styles.rowLabel}>ISO：{selectedCamera.settings.iso}</Text>
                <Slider
                  minimumValue={50}
                  maximumValue={3200}
                  step={50}
                  value={selectedCamera.settings.iso}
                  minimumTrackTintColor={COLORS.amber}
                  maximumTrackTintColor="#334155"
                  thumbTintColor={COLORS.amber}
                  onSlidingComplete={(v) =>
                    sendCameraPatch(selectedCamera.id, { autoExposure: false, iso: Math.round(v) })
                  }
                />
              </View>

              <View style={{ gap: 2 }}>
                <Text style={styles.rowLabel}>色温：{selectedCamera.settings.whiteBalanceKelvin}K</Text>
                <Slider
                  minimumValue={2800}
                  maximumValue={7500}
                  step={100}
                  value={selectedCamera.settings.whiteBalanceKelvin}
                  minimumTrackTintColor={COLORS.amber}
                  maximumTrackTintColor="#334155"
                  thumbTintColor={COLORS.amber}
                  onSlidingComplete={(v) =>
                    sendCameraPatch(selectedCamera.id, {
                      autoWhiteBalance: false,
                      whiteBalanceKelvin: Math.round(v),
                    })
                  }
                />
              </View>

              <View style={styles.chipWrap}>
                <Chip
                  selected={selectedCamera.settings.torch}
                  icon={() => <Zap size={13} color={COLORS.amber} />}
                  onPress={() =>
                    sendCameraPatch(selectedCamera.id, { torch: !selectedCamera.settings.torch })
                  }
                  style={styles.chip}
                >
                  补光灯
                </Chip>
                <Chip
                  selected={selectedCamera.beauty.enabled}
                  icon={() => <Sparkles size={13} color={COLORS.cyan} />}
                  onPress={() =>
                    sendBeautyPatch(selectedCamera.id, { enabled: !selectedCamera.beauty.enabled })
                  }
                  style={styles.chip}
                >
                  美颜
                </Chip>
                <Chip
                  icon={() => <Check size={13} color={COLORS.green} />}
                  onPress={() => sendCameraPatch(selectedCamera.id, { autoWhiteBalance: true })}
                  style={styles.chip}
                >
                  AWB
                </Chip>
              </View>
            </Surface>
          )}
        </ScrollView>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  headerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  title: { color: COLORS.text, fontSize: 15, fontWeight: '800' },
  subtitle: { color: COLORS.textMuted, fontSize: 11, marginTop: 2 },
  body: { padding: 12, gap: 12 },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 10,
  },
  cardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  cardTitle: { color: COLORS.textMuted, fontSize: 12, fontWeight: '800', letterSpacing: 0.3 },
  hint: { color: COLORS.textMuted, fontSize: 12, lineHeight: 19 },
  monitorBar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  disconnectChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(239,68,68,0.45)',
    backgroundColor: 'rgba(127,29,29,0.25)',
  },
  monitorBox: {
    width: '100%',
    aspectRatio: 16 / 9,
    backgroundColor: '#05070a',
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: COLORS.border,
  },
  monitorRecBorder: { borderColor: COLORS.red },
  monitorVideo: { width: '100%', height: '100%' },
  monitorPlaceholder: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  placeholderText: { color: COLORS.textDim, fontSize: 12, fontWeight: '600' },
  monitorLabelTL: {
    position: 'absolute',
    left: 8,
    top: 8,
    backgroundColor: 'rgba(220,38,38,0.9)',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
  },
  monitorRecTR: {
    position: 'absolute',
    right: 8,
    top: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(185,28,28,0.92)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 5,
  },
  recBlinkDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#fff' },
  monitorTagText: { color: '#fff', fontSize: 10, fontWeight: '800', fontVariant: ['tabular-nums'] },
  mvTouchOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  mvRow: { flex: 1, flexDirection: 'row' },
  mvCell: { flex: 1 },

  sourceGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  srcKey: {
    width: '48%',
    backgroundColor: COLORS.surfaceHigh,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.1)',
    padding: 9,
    gap: 4,
  },
  srcKeyPgm: { borderColor: COLORS.red, backgroundColor: 'rgba(127,29,29,0.42)' },
  srcKeyPvw: { borderColor: COLORS.green, backgroundColor: 'rgba(20,83,45,0.42)' },
  srcKeyTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  srcIndex: { color: COLORS.text, fontSize: 11, fontWeight: '900', minWidth: 14 },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: COLORS.cyan, marginLeft: 'auto' },
  srcName: { color: COLORS.text, fontSize: 12, fontWeight: '700' },
  srcTally: { color: COLORS.textMuted, fontSize: 10, fontWeight: '800' },

  transportGrid: { flexDirection: 'row', gap: 8 },
  bigBtn: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  bigBtnText: { color: '#fff', fontSize: 11, fontWeight: '900', fontVariant: ['tabular-nums'] },
  actionRow: { flexDirection: 'row', gap: 8 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { backgroundColor: COLORS.surfaceHigh },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  rowLabel: { color: COLORS.text, fontSize: 12, fontWeight: '600' },
});
