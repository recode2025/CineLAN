import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Slider from '@react-native-community/slider';
import { Button, Switch, TextInput } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Camera,
  ChevronLeft,
  Circle,
  FileCode2,
  Grid2X2,
  Monitor,
  Power,
  QrCode,
  RefreshCw,
  Share2,
  Smartphone,
  Sparkles,
  Square,
  Tv,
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
import { QrCodeMatrix } from '../components/QrCodeMatrix';
import { CineLanMobileClient } from '../services/LanClient';
import { MobileDirectorHost, type HostSnapshot } from '../services/MobileDirectorHost';
import { WebRtcMonitorClient } from '../services/WebRtcMonitorClient';

interface MobileDirectorScreenProps {
  onSwitchToCamera: () => void;
}

type DirectorMode = 'host' | 'desktop';

const COMPOSITE_PRESETS: Array<{ id: CompositeLayoutPreset; label: string }> = [
  { id: 'pip-br', label: 'PiP 右下' },
  { id: 'pip-bl', label: 'PiP 左下' },
  { id: 'split-h', label: '左右' },
  { id: 'split-v', label: '上下' },
  { id: 'triple', label: '三画' },
  { id: 'quad', label: '四宫' },
];

const INITIAL_HOST_SNAPSHOT: HostSnapshot = {
  running: false,
  port: 9876,
  primaryIp: '',
  ips: [],
  wsUrl: '',
  token: '',
  programId: '',
  previewId: '',
  isRecording: false,
  recordingStartedAtMs: 0,
  takeName: '',
  cutCount: 0,
  cameras: [],
  lastEdlFileName: null,
  lastEdlPath: null,
  lastEdlUri: null,
  lastEdlText: null,
  statusNote: '未启动',
};

function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

// Matte broadcast console palette — restrained, hardware-grade, zero neon glow.
const DECK = {
  bg: '#09090b',
  panel: '#121215',
  key: '#1a1a1e',
  keyHi: '#242429',
  line: 'rgba(255,255,255,0.09)',
  lineStrong: 'rgba(255,255,255,0.16)',
  text: '#f4f4f5',
  muted: '#a1a1aa',
  dim: '#63636b',
  pgm: '#dc2626',
  pgmBg: 'rgba(220,38,38,0.16)',
  pvw: '#16a34a',
  pvwBg: 'rgba(22,163,74,0.16)',
  amber: '#d97706',
  amberBg: 'rgba(217,119,6,0.16)',
};

export const MobileDirectorScreen: React.FC<MobileDirectorScreenProps> = ({
  onSwitchToCamera,
}) => {
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();
  const isTablet = Math.min(winW, winH) >= 600;
  const isTabletLandscape = winW >= 900 && winW > winH;
  const isTabletPortrait = isTablet && !isTabletLandscape;

  const [directorMode, setDirectorMode] = useState<DirectorMode>('host');
  const [showQr, setShowQr] = useState(true);
  const [clockTick, setClockTick] = useState(0);

  // Standalone Phone-as-Host state
  const [hostSnap, setHostSnap] = useState<HostSnapshot>(INITIAL_HOST_SNAPSHOT);
  const hostRef = useRef<MobileDirectorHost | null>(null);
  const lastHostTapRef = useRef<{ id: string; at: number }>({ id: '', at: 0 });

  // Desktop Client state
  const [wsUrl, setWsUrl] = useState('ws://192.168.1.100:9876/ws');
  const [token, setToken] = useState('');
  const [clientStatus, setClientStatus] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const [rttMs, setRttMs] = useState(0);
  const [monitorView, setMonitorView] = useState<'split' | 'pgm' | 'mv'>('split');
  const [dirState, setDirState] = useState<DirectorStateMessage | null>(null);
  const [allDevices, setAllDevices] = useState<CameraDeviceInfo[]>([]);
  const [pgmStreamUrl, setPgmStreamUrl] = useState<string | null>(null);
  const [mvStreamUrl, setMvStreamUrl] = useState<string | null>(null);
  const clientRef = useRef<CineLanMobileClient | null>(null);
  const monitorRef = useRef<WebRtcMonitorClient | null>(null);
  const lastTileTapRef = useRef<{ id: string; at: number }>({ id: '', at: 0 });

  // Initialize Standalone Host engine
  useEffect(() => {
    const hostName = Platform.OS === 'ios' ? 'iPhone 独立导播台' : 'Android 独立导播台';
    const host = new MobileDirectorHost(hostName, (snap) => setHostSnap(snap));
    hostRef.current = host;
    void host.start(9876);
    return () => {
      void host.stop();
    };
  }, []);

  // Initialize Desktop Hub client engine
  useEffect(() => {
    const id = `mobile-director-${Math.random().toString(36).slice(2, 7)}`;
    const monitor = new WebRtcMonitorClient(({ programStreamUrl, multiviewStreamUrl }) => {
      setPgmStreamUrl(programStreamUrl);
      setMvStreamUrl(multiviewStreamUrl);
    });
    monitorRef.current = monitor;

    const client = new CineLanMobileClient(id, {
      onStatusChange: (st) => {
        setClientStatus(st);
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

  // Live timer tick during recording
  useEffect(() => {
    const active = directorMode === 'host' ? hostSnap.isRecording : Boolean(dirState?.isRecording);
    if (!active) return;
    const t = setInterval(() => setClockTick((c) => c + 1), 250);
    return () => clearInterval(t);
  }, [dirState?.isRecording, directorMode, hostSnap.isRecording]);

  const handleLeave = () => {
    monitorRef.current?.stop();
    clientRef.current?.disconnect();
    void hostRef.current?.stop();
    onSwitchToCamera();
  };

  // Switch cleanly between Host & Desktop client modes
  const handleSwitchDirectorMode = (next: DirectorMode) => {
    if (next === directorMode) return;
    setDirectorMode(next);
    if (next === 'desktop') {
      void hostRef.current?.stop();
    } else {
      monitorRef.current?.stop();
      clientRef.current?.disconnect();
      void hostRef.current?.start(9876);
    }
  };

  // Standalone host helpers
  const hostElapsedMs = useMemo(() => {
    if (!hostSnap.isRecording || !hostSnap.recordingStartedAtMs) return 0;
    return Math.max(0, Date.now() - hostSnap.recordingStartedAtMs + clockTick * 0);
  }, [clockTick, hostSnap.isRecording, hostSnap.recordingStartedAtMs]);

  const hostPgmCam = hostSnap.cameras.find((c) => c.deviceId === hostSnap.programId) ?? null;
  const hostSelectedCam =
    hostSnap.cameras.find((c) => c.deviceId === (hostSnap.previewId || hostSnap.programId)) ?? null;
  const hostQrPayload = hostSnap.wsUrl
    ? JSON.stringify({ wsUrl: hostSnap.wsUrl, token: hostSnap.token })
    : '';

  const handleHostTileTap = (deviceId: string) => {
    const now = Date.now();
    if (lastHostTapRef.current.id === deviceId && now - lastHostTapRef.current.at < 350) {
      hostRef.current?.cutTo(deviceId);
      lastHostTapRef.current = { id: '', at: 0 };
    } else {
      hostRef.current?.setPreview(deviceId);
      lastHostTapRef.current = { id: deviceId, at: now };
    }
  };

  const handleShareEdl = async () => {
    if (!hostSnap.lastEdlText) return;
    try {
      await Share.share(
        Platform.OS === 'ios' && hostSnap.lastEdlUri
          ? { title: hostSnap.lastEdlFileName || 'CineLAN.edl', url: hostSnap.lastEdlUri }
          : { title: hostSnap.lastEdlFileName || 'CineLAN.edl', message: hostSnap.lastEdlText }
      );
    } catch {
      // user cancelled
    }
  };

  // Desktop client helpers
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

  const handleToggleDesktopConnect = () => {
    if (clientStatus === 'connected' || clientStatus === 'connecting') {
      monitorRef.current?.stop();
      clientRef.current?.disconnect();
      return;
    }
    clientRef.current?.connect({
      wsUrl: wsUrl.trim(),
      name: Platform.OS === 'ios' ? 'iPhone 导播台' : 'Android 导播台',
      model: Platform.OS === 'ios' ? 'iOS Switcher' : 'Android Switcher',
      role: 'director',
      token: token.trim() || undefined,
    });
  };

  const handleDesktopTileTap = (slotId: string) => {
    const now = Date.now();
    if (lastTileTapRef.current.id === slotId && now - lastTileTapRef.current.at < 350) {
      sendCommand('cut-to', { deviceId: slotId });
      lastTileTapRef.current = { id: '', at: 0 };
    } else {
      sendCommand('set-preview', { deviceId: slotId });
      lastTileTapRef.current = { id: slotId, at: now };
    }
  };

  const desktopElapsedMs = useMemo(() => {
    if (!dirState?.isRecording || !dirState.recordingStartedAtMs) return 0;
    const estServerNow = Date.now() - (clientRef.current?.getOffsetMs() ?? 0);
    return Math.max(0, estServerNow - dirState.recordingStartedAtMs + clockTick * 0);
  }, [clockTick, dirState?.isRecording, dirState?.recordingStartedAtMs]);

  const desktopSources = dirState?.sources ?? [];
  const desktopSelectedId = dirState?.previewId || dirState?.programId || '';
  const desktopSelectedCam = allDevices.find(
    (d) => d.id === desktopSelectedId && d.role !== 'director'
  );

  // Compute responsive multiview tile size for iPhone / iPad portrait / iPad landscape
  const contentContainerW = isTabletLandscape
    ? winW - 24
    : isTabletPortrait
      ? Math.min(winW - 24, 820)
      : winW - 24;
  const mvCols = isTabletPortrait ? 3 : isTabletLandscape ? (hostSnap.cameras.length >= 5 ? 3 : 2) : 2;
  const mvAreaInnerW = isTabletLandscape
    ? Math.floor((contentContainerW - 12) * 0.56) - 24
    : contentContainerW - 24;
  const mvTileW = Math.max(120, Math.floor((mvAreaInnerW - (mvCols - 1) * 8) / mvCols));
  const qrSize = isTabletLandscape ? 128 : 154;

  return (
    <View style={[styles.root, { paddingTop: Math.max(insets.top, 8) }]}>
      {/* COMPACT BROADCAST HEADER */}
      <View style={styles.header}>
        <Pressable style={styles.backBtn} onPress={handleLeave}>
          <ChevronLeft size={18} color={DECK.text} />
          <Text style={styles.backText}>相机</Text>
        </Pressable>

        <View style={styles.modeSeg}>
          <Pressable
            style={[styles.modeSegItem, directorMode === 'host' && styles.modeSegItemActive]}
            onPress={() => handleSwitchDirectorMode('host')}
          >
            <Text style={[styles.modeSegText, directorMode === 'host' && styles.modeSegTextActive]}>
              独立主机
            </Text>
          </Pressable>
          <Pressable
            style={[styles.modeSegItem, directorMode === 'desktop' && styles.modeSegItemActive]}
            onPress={() => handleSwitchDirectorMode('desktop')}
          >
            <Text style={[styles.modeSegText, directorMode === 'desktop' && styles.modeSegTextActive]}>
              连电脑
            </Text>
          </Pressable>
        </View>

        <View style={styles.statusChip}>
          <View
            style={[
              styles.statusDot,
              {
                backgroundColor:
                  directorMode === 'host'
                    ? hostSnap.running
                      ? DECK.pvw
                      : DECK.dim
                    : clientStatus === 'connected'
                      ? DECK.pvw
                      : clientStatus === 'connecting'
                        ? DECK.amber
                        : DECK.dim,
              },
            ]}
          />
          <Text style={styles.statusChipText}>
            {directorMode === 'host'
              ? `${hostSnap.cameras.length} 机`
              : clientStatus === 'connected'
                ? `${rttMs}ms`
                : '离线'}
          </Text>
        </View>
      </View>

      {/* ==================== MODE A: STANDALONE PHONE-AS-HOST ==================== */}
      {directorMode === 'host' && (
        <ScrollView
          contentContainerStyle={[
            styles.scrollBody,
            isTabletPortrait && styles.tabletPortraitBody,
            { paddingBottom: Math.max(insets.bottom, 14) + 12 },
          ]}
          showsVerticalScrollIndicator={false}
        >
          <View style={isTabletLandscape ? styles.splitDesk : styles.stackDesk}>
            {/* LEFT COLUMN on iPad Landscape: Server + QR + PGM + Transport + EDL */}
            <View style={isTabletLandscape ? styles.deskLeft : styles.stackCol}>
              {/* Server Bar */}
              <View style={styles.panel}>
                <View style={styles.rowBetween}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.monoAddr} numberOfLines={1}>
                      {hostSnap.running ? hostSnap.wsUrl : hostSnap.statusNote}
                    </Text>
                    <Text style={styles.metaText}>
                      {hostSnap.running
                        ? `口令 ${hostSnap.token} · 端口 ${hostSnap.port}`
                        : 'Wi-Fi 或个人热点内直连，无需电脑'}
                    </Text>
                  </View>
                  <View style={styles.actionRow}>
                    <Pressable
                      style={[styles.iconKey, showQr && styles.iconKeyActive]}
                      onPress={() => setShowQr((v) => !v)}
                    >
                      <QrCode size={15} color={showQr ? '#000' : DECK.text} />
                    </Pressable>
                    <Pressable
                      style={styles.iconKey}
                      onPress={() => hostRef.current?.regenerateToken()}
                    >
                      <RefreshCw size={14} color={DECK.muted} />
                    </Pressable>
                    <Pressable
                      style={[styles.iconKey, hostSnap.running && styles.iconKeyOn]}
                      onPress={() =>
                        hostSnap.running ? void hostRef.current?.stop() : void hostRef.current?.start(9876)
                      }
                    >
                      <Power size={15} color={hostSnap.running ? '#fff' : DECK.text} />
                    </Pressable>
                  </View>
                </View>

                {/* Pairing QR */}
                {showQr && hostSnap.running && hostQrPayload !== '' && (
                  <View style={styles.qrBlock}>
                    <QrCodeMatrix value={hostQrPayload} size={qrSize} />
                    <View style={styles.qrMeta}>
                      <Text style={styles.qrTitle}>机位手机扫码直连</Text>
                      <Text style={styles.metaText}>
                        开启热点或同 Wi-Fi 后，在相机右上角点扫码对准此码。
                      </Text>
                      {hostSnap.ips.length > 1 && (
                        <Text style={styles.metaDim}>其他地址：{hostSnap.ips.join(' / ')}</Text>
                      )}
                    </View>
                  </View>
                )}
              </View>

              {/* PGM Program Monitor */}
              <View style={[styles.monitorBox, hostSnap.isRecording && styles.monitorRec]}>
                {hostPgmCam?.streamUrl ? (
                  <RTCView streamURL={hostPgmCam.streamUrl} style={styles.monitorVideo} objectFit="contain" />
                ) : (
                  <View style={styles.monitorEmpty}>
                    <Tv size={24} color={DECK.dim} />
                    <Text style={styles.emptyText}>
                      {hostSnap.cameras.length === 0 ? '等待机位接入' : '等待主切画面'}
                    </Text>
                  </View>
                )}
                <View style={[styles.tallyTag, { backgroundColor: DECK.pgm }]}>
                  <Text style={styles.tallyTagText}>
                    PGM{hostPgmCam ? ` · ${hostPgmCam.info.name}` : ''}
                  </Text>
                </View>
                {hostSnap.isRecording && (
                  <View style={styles.recBadge}>
                    <View style={styles.recDot} />
                    <Text style={styles.tallyTagText}>
                      {formatElapsed(hostElapsedMs)} · {hostSnap.cutCount} 切
                    </Text>
                  </View>
                )}
              </View>

              {/* Hardware Switcher Transport */}
              <View style={styles.transportRow}>
                <Pressable
                  style={[styles.transportBtn, styles.btnCut]}
                  onPress={() => hostRef.current?.cut()}
                >
                  <Text style={styles.transportMain}>CUT</Text>
                  <Text style={styles.transportSub}>硬切</Text>
                </Pressable>
                <Pressable
                  style={[styles.transportBtn, styles.btnAuto]}
                  onPress={() => hostRef.current?.autoDissolve()}
                >
                  <Text style={styles.transportMain}>AUTO</Text>
                  <Text style={styles.transportSub}>叠化</Text>
                </Pressable>
                <Pressable
                  style={[
                    styles.transportBtn,
                    hostSnap.isRecording ? styles.btnStop : styles.btnRec,
                  ]}
                  onPress={() =>
                    hostSnap.isRecording
                      ? void hostRef.current?.stopRecording()
                      : hostRef.current?.startRecording(30)
                  }
                >
                  {hostSnap.isRecording ? (
                    <Square size={15} color="#fff" fill="#fff" />
                  ) : (
                    <Circle size={15} color="#fff" fill="#fff" />
                  )}
                  <Text style={styles.transportSub}>
                    {hostSnap.isRecording ? '停止/导EDL' : '同期开录'}
                  </Text>
                </Pressable>
              </View>

              {/* EDL Export Strip */}
              {hostSnap.lastEdlText && (
                <View style={styles.panel}>
                  <View style={styles.rowBetween}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                      <FileCode2 size={15} color={DECK.amber} />
                      <Text style={styles.monoAddr} numberOfLines={1}>
                        {hostSnap.lastEdlFileName || 'timeline.edl'}
                      </Text>
                    </View>
                    <Pressable style={styles.shareBtn} onPress={() => void handleShareEdl()}>
                      <Share2 size={13} color="#000" />
                      <Text style={styles.shareBtnText}>导出共享</Text>
                    </Pressable>
                  </View>
                  <Text style={styles.edlPreview} numberOfLines={4}>
                    {hostSnap.lastEdlText.trim()}
                  </Text>
                </View>
              )}
            </View>

            {/* RIGHT COLUMN on iPad Landscape: Multiview Grid + Remote Camera Controls */}
            <View style={isTabletLandscape ? styles.deskRight : styles.stackCol}>
              <View style={styles.panel}>
                <View style={styles.rowBetween}>
                  <Text style={styles.sectionLabel}>多机位监看 ({hostSnap.cameras.length})</Text>
                  <Text style={styles.metaDim}>单击预监 · 双击直切</Text>
                </View>
                {hostSnap.cameras.length === 0 ? (
                  <View style={styles.emptySlot}>
                    <Text style={styles.emptyText}>建议直连 2–3 台机位（P2P 低延迟）</Text>
                  </View>
                ) : (
                  <View style={styles.mvGrid}>
                    {hostSnap.cameras.map((cam, idx) => {
                      const isPgm = cam.deviceId === hostSnap.programId;
                      const isPvw = cam.deviceId === hostSnap.previewId && !isPgm;
                      return (
                        <Pressable
                          key={cam.deviceId}
                          style={[
                            styles.mvTile,
                            { width: mvTileW },
                            isPgm && { borderColor: DECK.pgm },
                            isPvw && { borderColor: DECK.pvw },
                          ]}
                          onPress={() => handleHostTileTap(cam.deviceId)}
                        >
                          {cam.streamUrl ? (
                            <RTCView
                              streamURL={cam.streamUrl}
                              style={styles.mvVideo}
                              objectFit="cover"
                            />
                          ) : (
                            <View style={styles.mvEmpty}>
                              <Smartphone size={18} color={DECK.dim} />
                            </View>
                          )}
                          <View style={styles.mvLabelBar}>
                            <Text style={styles.mvIdx}>{idx + 1}</Text>
                            <Text style={styles.mvName} numberOfLines={1}>
                              {cam.info.name}
                            </Text>
                            {(isPgm || isPvw) && (
                              <View
                                style={[
                                  styles.mvTallyPill,
                                  { backgroundColor: isPgm ? DECK.pgm : DECK.pvw },
                                ]}
                              >
                                <Text style={styles.mvTallyText}>{isPgm ? 'PGM' : 'PVW'}</Text>
                              </View>
                            )}
                          </View>
                          {cam.ackStatus === 'rec-ok' && <View style={styles.isoDot} />}
                        </Pressable>
                      );
                    })}
                  </View>
                )}
              </View>

              {/* Selected Camera Remote Control */}
              {hostSelectedCam && (
                <View style={styles.panel}>
                  <View style={styles.rowBetween}>
                    <Text style={styles.sectionLabel}>机位遥控 · {hostSelectedCam.info.name}</Text>
                    <Pressable
                      style={styles.smallAction}
                      onPress={() =>
                        hostRef.current?.triggerCapturePhoto(
                          hostSelectedCam.deviceId,
                          Boolean(hostSelectedCam.info.beauty?.enabled)
                        )
                      }
                    >
                      <Camera size={13} color={DECK.text} />
                      <Text style={styles.smallActionText}>抓拍</Text>
                    </Pressable>
                  </View>

                  <View style={styles.controlLine}>
                    <Text style={styles.ctrlLabel}>ISO {hostSelectedCam.info.settings.iso}</Text>
                    <Slider
                      style={{ flex: 1, height: 30 }}
                      minimumValue={50}
                      maximumValue={3200}
                      step={50}
                      value={hostSelectedCam.info.settings.iso}
                      minimumTrackTintColor={DECK.amber}
                      maximumTrackTintColor="#2e2e34"
                      thumbTintColor={DECK.amber}
                      onSlidingComplete={(val) =>
                        hostRef.current?.sendCameraSettings(hostSelectedCam.deviceId, {
                          autoExposure: false,
                          iso: Math.round(val),
                        })
                      }
                    />
                  </View>

                  <View style={styles.controlLine}>
                    <Text style={styles.ctrlLabel}>
                      WB {hostSelectedCam.info.settings.whiteBalanceKelvin}K
                    </Text>
                    <Slider
                      style={{ flex: 1, height: 30 }}
                      minimumValue={2800}
                      maximumValue={7500}
                      step={100}
                      value={hostSelectedCam.info.settings.whiteBalanceKelvin}
                      minimumTrackTintColor={DECK.amber}
                      maximumTrackTintColor="#2e2e34"
                      thumbTintColor={DECK.amber}
                      onSlidingComplete={(val) =>
                        hostRef.current?.sendCameraSettings(hostSelectedCam.deviceId, {
                          autoWhiteBalance: false,
                          whiteBalanceKelvin: Math.round(val),
                        })
                      }
                    />
                  </View>

                  <View style={styles.toggleRow}>
                    <View style={styles.toggleItem}>
                      <Text style={styles.metaText}>AE</Text>
                      <Switch
                        value={hostSelectedCam.info.settings.autoExposure}
                        onValueChange={(v) =>
                          hostRef.current?.sendCameraSettings(hostSelectedCam.deviceId, {
                            autoExposure: v,
                          })
                        }
                        style={{ transform: [{ scale: 0.85 }] }}
                      />
                    </View>
                    <Pressable
                      style={[
                        styles.flagKey,
                        hostSelectedCam.info.settings.torch && styles.flagKeyActive,
                      ]}
                      onPress={() =>
                        hostRef.current?.sendCameraSettings(hostSelectedCam.deviceId, {
                          torch: !hostSelectedCam.info.settings.torch,
                        })
                      }
                    >
                      <Zap
                        size={13}
                        color={hostSelectedCam.info.settings.torch ? '#000' : DECK.muted}
                      />
                      <Text
                        style={[
                          styles.flagKeyText,
                          hostSelectedCam.info.settings.torch && { color: '#000' },
                        ]}
                      >
                        补光
                      </Text>
                    </Pressable>
                    <Pressable
                      style={[
                        styles.flagKey,
                        hostSelectedCam.info.beauty?.enabled && styles.flagKeyActive,
                      ]}
                      onPress={() =>
                        hostRef.current?.sendCameraBeauty(hostSelectedCam.deviceId, {
                          enabled: !hostSelectedCam.info.beauty?.enabled,
                        })
                      }
                    >
                      <Sparkles
                        size={13}
                        color={hostSelectedCam.info.beauty?.enabled ? '#000' : DECK.muted}
                      />
                      <Text
                        style={[
                          styles.flagKeyText,
                          hostSelectedCam.info.beauty?.enabled && { color: '#000' },
                        ]}
                      >
                        美颜
                      </Text>
                    </Pressable>
                  </View>
                </View>
              )}
            </View>
          </View>
        </ScrollView>
      )}

      {/* ==================== MODE B: DESKTOP HUB CLIENT ==================== */}
      {directorMode === 'desktop' && clientStatus !== 'connected' && (
        <ScrollView contentContainerStyle={[styles.scrollBody, isTablet && styles.tabletConnectBody]}>
          <View style={styles.panel}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Wifi size={15} color={DECK.muted} />
              <Text style={styles.sectionLabel}>接入电脑端导播中心</Text>
            </View>
            <TextInput
              mode="outlined"
              label="WebSocket 地址"
              value={wsUrl}
              onChangeText={setWsUrl}
              autoCapitalize="none"
              autoCorrect={false}
              dense
            />
            <TextInput
              mode="outlined"
              label="Token（可选）"
              value={token}
              onChangeText={setToken}
              autoCapitalize="none"
              autoCorrect={false}
              dense
            />
            <Button
              mode="contained"
              buttonColor={DECK.amber}
              textColor="#000"
              loading={clientStatus === 'connecting'}
              onPress={handleToggleDesktopConnect}
            >
              {clientStatus === 'connecting' ? '正在连接…' : '连接桌面导播台'}
            </Button>
          </View>
        </ScrollView>
      )}

      {directorMode === 'desktop' && clientStatus === 'connected' && (
        <ScrollView
          contentContainerStyle={[
            styles.scrollBody,
            isTabletPortrait && styles.tabletPortraitBody,
            { paddingBottom: Math.max(insets.bottom, 14) + 12 },
          ]}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.rowBetween}>
            <View style={styles.modeSeg}>
              {(['split', 'pgm', 'mv'] as const).map((m) => (
                <Pressable
                  key={m}
                  style={[styles.modeSegItem, monitorView === m && styles.modeSegItemActive]}
                  onPress={() => setMonitorView(m)}
                >
                  <Text
                    style={[
                      styles.modeSegText,
                      monitorView === m && styles.modeSegTextActive,
                    ]}
                  >
                    {m === 'split' ? '双画面' : m === 'pgm' ? 'PGM' : '画面墙'}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Pressable style={styles.smallAction} onPress={handleToggleDesktopConnect}>
              <X size={13} color={DECK.pgm} />
              <Text style={[styles.smallActionText, { color: DECK.pgm }]}>断开</Text>
            </Pressable>
          </View>

          {(monitorView === 'pgm' || monitorView === 'split') && (
            <View style={[styles.monitorBox, dirState?.isRecording && styles.monitorRec]}>
              {pgmStreamUrl ? (
                <RTCView streamURL={pgmStreamUrl} style={styles.monitorVideo} objectFit="contain" />
              ) : (
                <View style={styles.monitorEmpty}>
                  <Tv size={24} color={DECK.dim} />
                  <Text style={styles.emptyText}>等待桌面 PGM 流</Text>
                </View>
              )}
              <View style={[styles.tallyTag, { backgroundColor: DECK.pgm }]}>
                <Text style={styles.tallyTagText}>PGM</Text>
              </View>
              {dirState?.isRecording && (
                <View style={styles.recBadge}>
                  <View style={styles.recDot} />
                  <Text style={styles.tallyTagText}>REC {formatElapsed(desktopElapsedMs)}</Text>
                </View>
              )}
            </View>
          )}

          {(monitorView === 'mv' || monitorView === 'split') && (
            <View style={styles.monitorBox}>
              {mvStreamUrl ? (
                <RTCView streamURL={mvStreamUrl} style={styles.monitorVideo} objectFit="contain" />
              ) : (
                <View style={styles.monitorEmpty}>
                  <Grid2X2 size={24} color={DECK.dim} />
                  <Text style={styles.emptyText}>等待多机位墙</Text>
                </View>
              )}
              {dirState && dirState.multiview.slotIds.length > 0 && (
                <View style={styles.mvTouchOverlay}>
                  {Array.from({ length: dirState.multiview.rows }).map((_, r) => (
                    <View key={r} style={styles.mvTouchRow}>
                      {Array.from({ length: dirState.multiview.cols }).map((__, c) => {
                        const idx = r * dirState.multiview.cols + c;
                        const slotId = dirState.multiview.slotIds[idx];
                        return (
                          <Pressable
                            key={c}
                            style={{ flex: 1 }}
                            onPress={() => slotId && handleDesktopTileTap(slotId)}
                          />
                        );
                      })}
                    </View>
                  ))}
                </View>
              )}
              <View style={[styles.tallyTag, { backgroundColor: 'rgba(18,18,21,0.85)' }]}>
                <Text style={styles.tallyTagText}>单击预监 · 双击直切</Text>
              </View>
            </View>
          )}

          <View style={styles.panel}>
            <Text style={styles.sectionLabel}>输入源 ({desktopSources.length})</Text>
            <View style={styles.srcWrap}>
              {desktopSources.map((src, idx) => {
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
                    onPress={() => handleDesktopTileTap(src.id)}
                  >
                    <View style={styles.rowBetween}>
                      <Text style={styles.mvIdx}>{idx + 1}</Text>
                      {src.kind === 'screen' ? (
                        <Monitor size={12} color={DECK.muted} />
                      ) : (
                        <Smartphone size={12} color={DECK.muted} />
                      )}
                    </View>
                    <Text style={styles.mvName} numberOfLines={1}>
                      {src.name}
                    </Text>
                    <Text
                      style={[
                        styles.metaDim,
                        isPgm && { color: '#fca5a5' },
                        isPvw && { color: '#86efac' },
                      ]}
                    >
                      {isPgm ? 'PGM' : isPvw ? 'PVW' : src.isLocalRecording ? 'REC' : 'STBY'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={styles.transportRow}>
            <Pressable
              style={[styles.transportBtn, styles.btnCut]}
              onPress={() => sendCommand('cut')}
            >
              <Text style={styles.transportMain}>CUT</Text>
              <Text style={styles.transportSub}>硬切</Text>
            </Pressable>
            <Pressable
              style={[styles.transportBtn, styles.btnAuto]}
              onPress={() => sendCommand('auto')}
            >
              <Text style={styles.transportMain}>AUTO</Text>
              <Text style={styles.transportSub}>叠化</Text>
            </Pressable>
            <Pressable
              style={[
                styles.transportBtn,
                dirState?.isRecording ? styles.btnStop : styles.btnRec,
              ]}
              onPress={() =>
                sendCommand(dirState?.isRecording ? 'record-stop' : 'record-start')
              }
            >
              {dirState?.isRecording ? (
                <Square size={15} color="#fff" fill="#fff" />
              ) : (
                <Circle size={15} color="#fff" fill="#fff" />
              )}
              <Text style={styles.transportSub}>
                {dirState?.isRecording ? '停止' : '录制'}
              </Text>
            </Pressable>
          </View>

          <View style={styles.panel}>
            <Text style={styles.sectionLabel}>合成布局</Text>
            <View style={styles.chipRow}>
              {COMPOSITE_PRESETS.map((p) => (
                <Pressable
                  key={p.id}
                  style={[
                    styles.flagKey,
                    dirState?.compositePreset === p.id && styles.flagKeyActive,
                  ]}
                  onPress={() => sendCommand('set-composite', { compositePreset: p.id })}
                >
                  <Text
                    style={[
                      styles.flagKeyText,
                      dirState?.compositePreset === p.id && { color: '#000' },
                    ]}
                  >
                    {p.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>

          {desktopSelectedCam && (
            <View style={styles.panel}>
              <View style={styles.rowBetween}>
                <Text style={styles.sectionLabel}>遥控 · {desktopSelectedCam.name}</Text>
                <Pressable
                  style={styles.smallAction}
                  onPress={() =>
                    sendCommand('capture-photo', { deviceId: desktopSelectedCam.id })
                  }
                >
                  <Camera size={13} color={DECK.text} />
                  <Text style={styles.smallActionText}>抓拍</Text>
                </Pressable>
              </View>
              <View style={styles.controlLine}>
                <Text style={styles.ctrlLabel}>ISO {desktopSelectedCam.settings.iso}</Text>
                <Slider
                  style={{ flex: 1, height: 30 }}
                  minimumValue={50}
                  maximumValue={3200}
                  step={50}
                  value={desktopSelectedCam.settings.iso}
                  minimumTrackTintColor={DECK.amber}
                  maximumTrackTintColor="#2e2e34"
                  thumbTintColor={DECK.amber}
                  onSlidingComplete={(val) =>
                    clientRef.current?.send({
                      type: 'camera:set-settings',
                      deviceId: desktopSelectedCam.id,
                      patch: { autoExposure: false, iso: Math.round(val) },
                    })
                  }
                />
              </View>
            </View>
          )}
        </ScrollView>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: DECK.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: DECK.line,
  },
  backBtn: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingVertical: 4, paddingRight: 8 },
  backText: { color: DECK.text, fontSize: 13, fontWeight: '600' },
  modeSeg: {
    flexDirection: 'row',
    backgroundColor: DECK.panel,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DECK.lineStrong,
    padding: 2,
  },
  modeSegItem: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 6 },
  modeSegItemActive: { backgroundColor: DECK.keyHi },
  modeSegText: { color: DECK.muted, fontSize: 12, fontWeight: '600' },
  modeSegTextActive: { color: DECK.text, fontWeight: '700' },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: DECK.panel,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DECK.line,
  },
  statusDot: { width: 7, height: 7, borderRadius: 3.5 },
  statusChipText: { color: DECK.text, fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },

  scrollBody: { padding: 12, gap: 10 },
  tabletPortraitBody: { width: '100%', maxWidth: 820, alignSelf: 'center' },
  tabletConnectBody: { width: '100%', maxWidth: 480, alignSelf: 'center', paddingTop: 28 },
  splitDesk: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  deskLeft: { flex: 5, gap: 10 },
  deskRight: { flex: 6, gap: 10 },
  stackDesk: { gap: 10 },
  stackCol: { gap: 10 },
  panel: {
    backgroundColor: DECK.panel,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DECK.line,
    padding: 12,
    gap: 10,
  },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  iconKey: {
    width: 32,
    height: 32,
    borderRadius: 7,
    backgroundColor: DECK.key,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DECK.lineStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconKeyActive: { backgroundColor: DECK.amber, borderColor: DECK.amber },
  iconKeyOn: { backgroundColor: DECK.pvw, borderColor: DECK.pvw },
  monoAddr: { color: DECK.text, fontSize: 12.5, fontWeight: '700', fontVariant: ['tabular-nums'] },
  metaText: { color: DECK.muted, fontSize: 11.5, lineHeight: 16 },
  metaDim: { color: DECK.dim, fontSize: 10.5, fontWeight: '600' },
  sectionLabel: { color: DECK.muted, fontSize: 11.5, fontWeight: '700', letterSpacing: 0.4 },

  qrBlock: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: DECK.line,
  },
  qrMeta: { flex: 1, gap: 6 },
  qrTitle: { color: DECK.text, fontSize: 13.5, fontWeight: '700' },

  monitorBox: {
    width: '100%',
    aspectRatio: 16 / 9,
    borderRadius: 10,
    backgroundColor: '#000',
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: DECK.lineStrong,
  },
  monitorRec: { borderColor: DECK.pgm, borderWidth: 2 },
  monitorVideo: { width: '100%', height: '100%' },
  monitorEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6 },
  emptyText: { color: DECK.dim, fontSize: 12 },
  tallyTag: {
    position: 'absolute',
    left: 8,
    top: 8,
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    borderRadius: 4,
  },
  tallyTagText: { color: '#fff', fontSize: 10.5, fontWeight: '800', fontVariant: ['tabular-nums'] },
  recBadge: {
    position: 'absolute',
    right: 8,
    top: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(185,28,28,0.9)',
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 4,
  },
  recDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#fff' },

  emptySlot: {
    paddingVertical: 18,
    alignItems: 'center',
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DECK.line,
    backgroundColor: DECK.key,
  },
  mvGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  mvTile: {
    aspectRatio: 16 / 9,
    borderRadius: 7,
    backgroundColor: '#000',
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: DECK.lineStrong,
  },
  mvVideo: { width: '100%', height: '100%' },
  mvEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: DECK.key },
  mvLabelBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(0,0,0,0.72)',
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  mvIdx: { color: DECK.muted, fontSize: 10, fontWeight: '800', fontVariant: ['tabular-nums'] },
  mvName: { color: DECK.text, fontSize: 10.5, fontWeight: '600', flex: 1 },
  mvTallyPill: { paddingHorizontal: 4, paddingVertical: 1, borderRadius: 3 },
  mvTallyText: { color: '#fff', fontSize: 8.5, fontWeight: '800' },
  isoDot: {
    position: 'absolute',
    right: 6,
    top: 6,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: DECK.pgm,
  },
  mvTouchOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  mvTouchRow: { flex: 1, flexDirection: 'row' },

  srcWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  srcKey: {
    width: '31.2%',
    backgroundColor: DECK.key,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: DECK.line,
    padding: 8,
    gap: 3,
  },
  srcKeyPgm: { backgroundColor: DECK.pgmBg, borderColor: DECK.pgm },
  srcKeyPvw: { backgroundColor: DECK.pvwBg, borderColor: DECK.pvw },

  transportRow: { flexDirection: 'row', gap: 8 },
  transportBtn: {
    flex: 1,
    height: 54,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    borderWidth: StyleSheet.hairlineWidth,
  },
  btnCut: { backgroundColor: DECK.keyHi, borderColor: DECK.lineStrong },
  btnAuto: { backgroundColor: DECK.amberBg, borderColor: DECK.amber },
  btnRec: { backgroundColor: DECK.pgmBg, borderColor: DECK.pgm },
  btnStop: { backgroundColor: DECK.pgm, borderColor: DECK.pgm },
  transportMain: { color: DECK.text, fontSize: 14, fontWeight: '800', letterSpacing: 1 },
  transportSub: { color: DECK.text, fontSize: 10.5, fontWeight: '600', opacity: 0.9 },

  shareBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: DECK.amber,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  shareBtnText: { color: '#000', fontSize: 11.5, fontWeight: '700' },
  edlPreview: {
    color: DECK.muted,
    fontSize: 10.5,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    backgroundColor: DECK.key,
    padding: 8,
    borderRadius: 6,
  },

  controlLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  ctrlLabel: { color: DECK.text, fontSize: 11.5, fontWeight: '700', width: 70, fontVariant: ['tabular-nums'] },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  toggleItem: { flexDirection: 'row', alignItems: 'center', gap: 4, marginRight: 6 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  flagKey: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: DECK.key,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DECK.lineStrong,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  flagKeyActive: { backgroundColor: DECK.amber, borderColor: DECK.amber },
  flagKeyText: { color: DECK.muted, fontSize: 11.5, fontWeight: '700' },
  smallAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: DECK.key,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: DECK.lineStrong,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 6,
  },
  smallActionText: { color: DECK.text, fontSize: 11.5, fontWeight: '600' },
});
