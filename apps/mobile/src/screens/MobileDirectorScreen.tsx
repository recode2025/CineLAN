import React, { useEffect, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { CameraDeviceInfo, RecordingMode } from '@cinelan/protocol';
import { CineLanMobileClient } from '../services/LanClient';

interface MobileDirectorScreenProps {
  onSwitchToCamera: () => void;
}

const MODES: Array<{ id: RecordingMode; title: string; desc: string }> = [
  { id: 'switch-pgm', title: '模式1 · 切机位录制', desc: '实时硬切 / 淡入淡出并同步 Tally 红绿灯' },
  { id: 'multi-iso', title: '模式2 · 多机位同录', desc: '局域网时钟同步，所有手机同帧启停独立原片' },
  { id: 'multiview-composite', title: '模式3 · 画中画 / 多屏', desc: '配合桌面导播台合成 2~4 路硬件编码视频' },
];

/**
 * Real Portable Wireless Director Console built into the same CineLAN Mobile App:
 * Connects to the LAN signaling hub, receives live camera roster, switches PVW/PGM Tally,
 * sends remote ISO/Shutter/WB/Torch/Beauty/Photo commands, and triggers synced Multi-ISO recording.
 */
export const MobileDirectorScreen: React.FC<MobileDirectorScreenProps> = ({
  onSwitchToCamera,
}) => {
  const [wsUrl, setWsUrl] = useState('ws://192.168.1.100:9876/ws');
  const [token, setToken] = useState('');
  const [status, setStatus] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const [rttMs, setRttMs] = useState(0);
  const [devices, setDevices] = useState<CameraDeviceInfo[]>([]);
  const [selectedPvwId, setSelectedPvwId] = useState<string | null>(null);
  const [activePgmId, setActivePgmId] = useState<string | null>(null);
  const [mode, setMode] = useState<RecordingMode>('switch-pgm');
  const [recording, setRecording] = useState(false);
  const [sessionId, setSessionId] = useState('');
  const [statusNotice, setStatusNotice] = useState<string>('未连接局域网信令服务器');

  const clientRef = useRef<CineLanMobileClient | null>(null);

  useEffect(() => {
    const id = `mobile-director-${Math.random().toString(36).slice(2, 7)}`;
    const client = new CineLanMobileClient(id, {
      onStatusChange: (st) => {
        setStatus(st);
        if (st === 'connected') setStatusNotice('已接入局域网导播网络');
        if (st === 'disconnected') setStatusNotice('已断开连接');
      },
      onTallyChange: () => {},
      onRemoteSettings: () => {},
      onRemoteBeauty: () => {},
      onRemoteCapturePhoto: () => {},
      onRemoteRecordCommand: () => {},
      onDeviceListUpdate: (list) => {
        const cams = list.filter((d) => d.role !== 'director');
        setDevices(cams);
        const pgm = cams.find((c) => c.tally === 'program');
        const pvw = cams.find((c) => c.tally === 'preview');
        if (pgm) setActivePgmId(pgm.id);
        if (pvw) setSelectedPvwId(pvw.id);
        else if (!selectedPvwId && cams.length > 0) setSelectedPvwId(cams[0].id);
      },
      onLatencyUpdate: (rtt) => setRttMs(rtt),
    });
    clientRef.current = client;
    return () => client.disconnect();
  }, []);

  const handleToggleConnect = () => {
    if (status === 'connected' || status === 'connecting') {
      clientRef.current?.disconnect();
      return;
    }
    clientRef.current?.connect({
      wsUrl: wsUrl.trim(),
      name: Platform.OS === 'ios' ? 'iPhone 移动导播台' : 'Android 移动导播台',
      model: Platform.OS === 'ios' ? 'iOS Portable Director' : 'Android Portable Director',
      role: 'director',
      token: token.trim() || undefined,
    });
  };

  const selectPreview = (deviceId: string) => {
    setSelectedPvwId(deviceId);
    for (const d of devices) {
      if (d.id === activePgmId) continue;
      clientRef.current?.send({
        type: 'director:tally',
        deviceId: d.id,
        tally: d.id === deviceId ? 'preview' : 'off',
      });
    }
  };

  const triggerCut = () => {
    if (!selectedPvwId) return;
    const prevPgm = activePgmId;
    const nextPgm = selectedPvwId;
    setActivePgmId(nextPgm);
    setSelectedPvwId(prevPgm ?? nextPgm);

    clientRef.current?.send({
      type: 'director:tally',
      deviceId: nextPgm,
      tally: 'program',
    });
    if (prevPgm && prevPgm !== nextPgm) {
      clientRef.current?.send({
        type: 'director:tally',
        deviceId: prevPgm,
        tally: 'preview',
      });
    }
    setStatusNotice(`CUT 切至 ${devices.find((d) => d.id === nextPgm)?.name ?? nextPgm}`);
  };

  const targetCamera = devices.find((d) => d.id === (selectedPvwId ?? activePgmId));

  const sendRemotePatch = (patch: Record<string, unknown>, label: string) => {
    if (!targetCamera) return;
    clientRef.current?.send({
      type: 'camera:set-settings',
      deviceId: targetCamera.id,
      patch,
    });
    setStatusNotice(`已下发 ${targetCamera.name}: ${label}`);
  };

  const triggerRemotePhoto = () => {
    if (!targetCamera) return;
    clientRef.current?.send({
      type: 'camera:capture-photo',
      requestId: `mphoto-${Date.now()}`,
      deviceId: targetCamera.id,
      applyBeauty: true,
    });
    setStatusNotice(`已指令 ${targetCamera.name} 执行远程美颜抓拍`);
  };

  const handleToggleSyncedRecord = () => {
    if (!recording) {
      const sid = `take-${Date.now()}`;
      setSessionId(sid);
      setRecording(true);
      clientRef.current?.send({
        type: 'record:command',
        action: 'start',
        sessionId: sid,
        mode,
        takeName: `TAKE_${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`,
        syncStartTimestampMs: Date.now() + 800,
      });
      setStatusNotice('已下发多机位 800ms 未来同帧开录指令');
    } else {
      setRecording(false);
      clientRef.current?.send({
        type: 'record:command',
        action: 'stop',
        sessionId: sessionId || `take-${Date.now()}`,
        mode,
        takeName: 'STOP',
      });
      setStatusNotice('已下发全部机位停止录制指令');
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>CINELAN · 移动导播台</Text>
          <Text style={styles.subtitle}>
            {statusNotice} {status === 'connected' ? `· RTT ${rttMs}ms` : ''}
          </Text>
        </View>
        <Pressable style={styles.switchBtn} onPress={onSwitchToCamera}>
          <Text style={styles.switchBtnText}>切回拍摄机位</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.body}>
        {/* Connection Strip */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>局域网信令接入</Text>
          <View style={styles.row}>
            <TextInput
              style={[styles.input, { flex: 1 }]}
              value={wsUrl}
              onChangeText={setWsUrl}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="ws://192.168.x.x:9876/ws"
              placeholderTextColor="#64748b"
            />
            <TextInput
              style={[styles.input, { width: 88 }]}
              value={token}
              onChangeText={setToken}
              autoCapitalize="none"
              placeholder="Token"
              placeholderTextColor="#64748b"
            />
            <Pressable
              style={[styles.connBtn, status === 'connected' && styles.connBtnActive]}
              onPress={handleToggleConnect}
            >
              <Text style={styles.connBtnText}>
                {status === 'connected' ? '断开' : status === 'connecting' ? '连中' : '连接'}
              </Text>
            </Pressable>
          </View>
        </View>

        {/* Live Camera Tally Wall + CUT Switcher */}
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.cardTitle}>在线机位切换墙 ({devices.length})</Text>
            <Pressable
              style={[styles.cutBtn, !selectedPvwId && { opacity: 0.4 }]}
              disabled={!selectedPvwId}
              onPress={triggerCut}
            >
              <Text style={styles.cutBtnText}>CUT 切至 PGM</Text>
            </Pressable>
          </View>

          {devices.length === 0 ? (
            <Text style={styles.emptyDesc}>
              {status === 'connected'
                ? '等待局域网内其他 CineLAN 手机或浏览器机位上线…'
                : '请先输入桌面导播台局域网 WebSocket 地址并点击连接。'}
            </Text>
          ) : (
            <View style={styles.camGrid}>
              {devices.map((cam) => {
                const isPgm = cam.id === activePgmId || cam.tally === 'program';
                const isPvw = cam.id === selectedPvwId && !isPgm;
                return (
                  <Pressable
                    key={cam.id}
                    style={[
                      styles.camCard,
                      isPgm && styles.camCardPgm,
                      isPvw && styles.camCardPvw,
                    ]}
                    onPress={() => selectPreview(cam.id)}
                  >
                    <View style={styles.rowBetween}>
                      <Text style={styles.camName}>{cam.name}</Text>
                      <Text
                        style={[
                          styles.badge,
                          isPgm ? styles.badgePgm : isPvw ? styles.badgePvw : styles.badgeIdle,
                        ]}
                      >
                        {isPgm ? 'PGM' : isPvw ? 'PVW' : 'STBY'}
                      </Text>
                    </View>
                    <Text style={styles.camMeta}>
                      {cam.settings.resolution.label} · {cam.settings.fps}fps · ISO {cam.settings.iso} ·{' '}
                      {cam.settings.whiteBalanceKelvin}K
                    </Text>
                    <Text style={styles.camMeta}>
                      {cam.platform.toUpperCase()} · RTT {cam.telemetry.rttMs}ms
                      {cam.isLocalRecording ? ' · ● ISO REC' : ''}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>

        {/* Remote Camera Parameter Control */}
        {targetCamera && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>远程调参 · {targetCamera.name}</Text>
            <View style={styles.chipRow}>
              {[100, 200, 400, 800, 1600].map((iso) => (
                <Pressable
                  key={iso}
                  style={styles.chip}
                  onPress={() => sendRemotePatch({ autoExposure: false, iso }, `ISO ${iso}`)}
                >
                  <Text style={styles.chipText}>ISO {iso}</Text>
                </Pressable>
              ))}
              {[3200, 5600, 6500].map((k) => (
                <Pressable
                  key={k}
                  style={styles.chip}
                  onPress={() =>
                    sendRemotePatch({ autoWhiteBalance: false, whiteBalanceKelvin: k }, `${k}K`)
                  }
                >
                  <Text style={styles.chipText}>{k}K</Text>
                </Pressable>
              ))}
              <Pressable
                style={styles.chip}
                onPress={() =>
                  sendRemotePatch({ torch: !targetCamera.settings.torch }, '切换补光灯')
                }
              >
                <Text style={styles.chipText}>
                  补光: {targetCamera.settings.torch ? '开' : '关'}
                </Text>
              </Pressable>
              <Pressable style={[styles.chip, styles.chipCyan]} onPress={triggerRemotePhoto}>
                <Text style={styles.chipText}>远程抓拍</Text>
              </Pressable>
            </View>
          </View>
        )}

        {/* Recording Modes */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>多设备同步录制模式</Text>
          {MODES.map((m) => (
            <Pressable
              key={m.id}
              style={[styles.modeRow, mode === m.id && styles.modeRowActive]}
              onPress={() => setMode(m.id)}
            >
              <Text style={styles.modeTitle}>{m.title}</Text>
              <Text style={styles.modeDesc}>{m.desc}</Text>
            </Pressable>
          ))}
        </View>

        <Pressable
          style={[
            styles.recButton,
            recording && styles.recButtonActive,
            status !== 'connected' && { opacity: 0.5 },
          ]}
          disabled={status !== 'connected'}
          onPress={handleToggleSyncedRecord}
        >
          <Text style={styles.recButtonText}>
            {recording ? '■ 停止全部机位录制' : '● 同步触发全部机位开录'}
          </Text>
        </Pressable>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#080a0e', paddingTop: Platform.OS === 'ios' ? 44 : 8 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: '#0f131b',
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  title: { color: '#f8fafc', fontSize: 15, fontWeight: '800', letterSpacing: 1 },
  subtitle: { color: '#38bdf8', fontSize: 11, marginTop: 2 },
  switchBtn: {
    backgroundColor: '#f59e0b',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
  },
  switchBtnText: { color: '#07090d', fontSize: 12, fontWeight: '800' },
  body: { padding: 14, gap: 14, paddingBottom: 36 },
  card: {
    backgroundColor: '#121824',
    borderWidth: 1,
    borderColor: '#232d40',
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  cardTitle: { color: '#94a3b8', fontSize: 12, fontWeight: '800' },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  input: {
    backgroundColor: '#080b11',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 8,
    color: '#f8fafc',
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12,
  },
  connBtn: {
    backgroundColor: '#2563eb',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 8,
  },
  connBtnActive: { backgroundColor: '#dc2626' },
  connBtnText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  cutBtn: {
    backgroundColor: '#dc2626',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 7,
  },
  cutBtnText: { color: '#fff', fontSize: 11, fontWeight: '900' },
  emptyDesc: { color: '#64748b', fontSize: 12, lineHeight: 18 },
  camGrid: { gap: 8 },
  camCard: {
    backgroundColor: '#0a0e16',
    borderWidth: 1.5,
    borderColor: '#253147',
    borderRadius: 10,
    padding: 10,
    gap: 4,
  },
  camCardPgm: { borderColor: '#ef4444', backgroundColor: 'rgba(127,29,29,0.28)' },
  camCardPvw: { borderColor: '#22c55e', backgroundColor: 'rgba(20,83,45,0.28)' },
  camName: { color: '#f8fafc', fontSize: 13, fontWeight: '800' },
  camMeta: { color: '#94a3b8', fontSize: 11 },
  badge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
    fontSize: 10,
    fontWeight: '900',
    overflow: 'hidden',
    color: '#fff',
  },
  badgePgm: { backgroundColor: '#dc2626' },
  badgePvw: { backgroundColor: '#16a34a' },
  badgeIdle: { backgroundColor: '#334155' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    backgroundColor: '#1a2335',
    borderWidth: 1,
    borderColor: '#334155',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 7,
  },
  chipCyan: { backgroundColor: '#0369a1', borderColor: '#38bdf8' },
  chipText: { color: '#f8fafc', fontSize: 11, fontWeight: '700' },
  modeRow: {
    backgroundColor: '#0b0f17',
    borderWidth: 1,
    borderColor: '#232d40',
    borderRadius: 8,
    padding: 10,
    gap: 3,
  },
  modeRowActive: { borderColor: '#38bdf8', backgroundColor: '#0c233a' },
  modeTitle: { color: '#f8fafc', fontSize: 13, fontWeight: '700' },
  modeDesc: { color: '#94a3b8', fontSize: 12, lineHeight: 18 },
  recButton: {
    backgroundColor: '#991b1b',
    borderWidth: 1,
    borderColor: '#ef4444',
    borderRadius: 10,
    paddingVertical: 15,
    alignItems: 'center',
  },
  recButtonActive: { backgroundColor: '#ef4444' },
  recButtonText: { color: '#fff', fontSize: 14, fontWeight: '800' },
});
