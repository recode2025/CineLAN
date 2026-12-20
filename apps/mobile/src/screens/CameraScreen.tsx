import React, { useEffect, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  DEFAULT_BEAUTY_SETTINGS,
  DEFAULT_CAMERA_CAPABILITIES,
  DEFAULT_CAMERA_SETTINGS,
  type BeautyCapabilityDecision,
  type BeautySettings,
  type CameraCapabilities,
  type CameraLens,
  type CameraSettings,
  type TallyState,
} from '@cinelan/protocol';
import { CineCameraBridge } from '../native/CineCameraBridge';
import { CineLanMobileClient } from '../services/LanClient';
import { MobileWebRtcPublisher } from '../services/WebRtcPublisher';

const LENSES: Array<{ id: CameraLens; label: string }> = [
  { id: 'ultra-wide', label: '0.5x' },
  { id: 'wide', label: '1x' },
  { id: 'telephoto', label: '3x' },
  { id: 'front', label: '前置' },
];

export const CameraScreen: React.FC<{ onSwitchToDirector: () => void }> = ({
  onSwitchToDirector,
}) => {
  const [wsUrl, setWsUrl] = useState('ws://192.168.0.107:9876/ws');
  const [camName, setCamName] = useState(
    Platform.OS === 'ios' ? 'iPhone A-Cam' : 'Android A-Cam'
  );
  const [status, setStatus] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const [tally, setTally] = useState<TallyState>('off');
  const [rttMs, setRttMs] = useState(0);
  const [capabilities, setCapabilities] = useState<CameraCapabilities>(DEFAULT_CAMERA_CAPABILITIES);
  const [settings, setSettings] = useState<CameraSettings>(DEFAULT_CAMERA_SETTINGS);
  const [beauty, setBeauty] = useState<BeautySettings>(DEFAULT_BEAUTY_SETTINGS);
  const [tierDecision, setTierDecision] = useState<BeautyCapabilityDecision | null>(null);
  const [isRecording, setIsRecording] = useState(false);

  const clientRef = useRef<CineLanMobileClient | null>(null);
  const publisherRef = useRef<MobileWebRtcPublisher>(new MobileWebRtcPublisher());

  useEffect(() => {
    void CineCameraBridge.probeCapabilities().then(setCapabilities);
    void CineCameraBridge.evaluateDeviceBeautyTier().then(setTierDecision);

    const deviceId = `${Platform.OS}-${Math.random().toString(36).slice(2, 8)}`;
    const client = new CineLanMobileClient(deviceId, {
      onStatusChange: setStatus,
      onTallyChange: setTally,
      onRemoteSettings: (patch) => {
        setSettings((prev) => {
          const next = { ...prev, ...patch };
          void CineCameraBridge.applySettings(patch);
          return next;
        });
      },
      onRemoteBeauty: (patch) => {
        setBeauty((prev) => {
          const next = { ...prev, ...patch };
          void CineCameraBridge.applyBeauty(patch);
          return next;
        });
      },
      onRemoteCapturePhoto: (requestId, applyBeauty) => {
        void CineCameraBridge.captureZslPhoto(applyBeauty).then((photo) => {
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
          }
        });
      },
      onRemoteRecordCommand: (cmd, scheduledLocalStartMs) => {
        if (cmd.action === 'start') {
          const delay = Math.max(0, scheduledLocalStartMs - Date.now());
          setTimeout(() => {
            void CineCameraBridge.startLocalIsoRecording(`${cmd.takeName}_${deviceId}`).then(
              ({ filePath }) => {
                setIsRecording(true);
                client.send({
                  type: 'record:ack',
                  deviceId,
                  sessionId: cmd.sessionId,
                  action: 'start',
                  ok: true,
                  actualStartMs: Date.now(),
                  filePath,
                });
              }
            );
          }, delay);
        } else {
          void CineCameraBridge.stopLocalIsoRecording().then(({ filePath }) => {
            setIsRecording(false);
            client.send({
              type: 'record:ack',
              deviceId,
              sessionId: cmd.sessionId,
              action: 'stop',
              ok: true,
              filePath,
            });
          });
        }
      },
      onDeviceListUpdate: () => {},
      onLatencyUpdate: (rtt) => setRttMs(rtt),
      onWelcome: (directorId) => {
        void publisherRef.current.start({
          deviceId,
          directorId,
          width: settings.resolution.width,
          height: settings.resolution.height,
          fps: settings.fps,
          facing: settings.lens === 'front' ? 'user' : 'environment',
          sendSignal: (msg) => client.send(msg),
        });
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
  }, []);

  const handleToggleConnect = () => {
    if (status === 'connected') {
      publisherRef.current.stop();
      clientRef.current?.disconnect();
      return;
    }
    clientRef.current?.connect({
      wsUrl,
      name: camName,
      model: Platform.OS === 'ios' ? 'iPhone Native AVFoundation' : 'Android Native Camera2',
      role: 'camera',
      capabilities,
      settings,
      beauty,
    });
  };

  const updateLocalSetting = (patch: Partial<CameraSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    void CineCameraBridge.applySettings(patch);
  };

  const borderColor =
    tally === 'program' ? '#ef4444' : tally === 'preview' ? '#22c55e' : '#1e293b';

  return (
    <View style={[styles.container, { borderColor }]}>
      {/* Blackmagic-style Top Telemetry Strip */}
      <View style={styles.hudTop}>
        <View style={styles.hudItem}>
          <Text style={styles.hudLabel}>FPS</Text>
          <Text style={styles.hudValue}>{settings.fps}</Text>
        </View>
        <View style={styles.hudItem}>
          <Text style={styles.hudLabel}>SHUTTER</Text>
          <Text style={styles.hudValue}>1/{settings.shutterDenominator}</Text>
        </View>
        <View style={styles.hudItem}>
          <Text style={styles.hudLabel}>ISO</Text>
          <Text style={styles.hudValue}>{settings.iso}</Text>
        </View>
        <View style={styles.hudItem}>
          <Text style={styles.hudLabel}>WB</Text>
          <Text style={styles.hudValue}>{settings.whiteBalanceKelvin}K</Text>
        </View>
        <View style={styles.hudItem}>
          <Text style={styles.hudLabel}>RTT</Text>
          <Text style={[styles.hudValue, { color: '#38bdf8' }]}>{rttMs}ms</Text>
        </View>
        <Pressable style={styles.roleBtn} onPress={onSwitchToDirector}>
          <Text style={styles.roleBtnText}>切至导播端</Text>
        </Pressable>
      </View>

      {/* Native Camera Preview Surface Placeholder (mounts VisionCamera / Native View in runtime) */}
      <View style={styles.viewfinder}>
        <Text style={styles.tallyText}>
          {tally === 'program'
            ? '● ON AIR (PGM)'
            : tally === 'preview'
              ? 'PREVIEW (PVW)'
              : 'CINELAN NATIVE CAMERA'}
        </Text>
        <Text style={styles.subText}>
          {capabilities.hardwareLevel.toUpperCase()} · {settings.colorProfile.toUpperCase()} ·{' '}
          {tierDecision?.tier ?? 'T1'}
        </Text>
        {isRecording && <Text style={styles.recBadge}>● LOCAL ISO RECORDING</Text>}
      </View>

      {/* Bottom Cinema Controls + LAN/Hotspot Connect */}
      <View style={styles.deck}>
        <View style={styles.lensRow}>
          {LENSES.map((l) => (
            <Pressable
              key={l.id}
              style={[styles.lensBtn, settings.lens === l.id && styles.lensBtnActive]}
              onPress={() => updateLocalSetting({ lens: l.id })}
            >
              <Text style={styles.lensText}>{l.label}</Text>
            </Pressable>
          ))}
          <Pressable
            style={[styles.lensBtn, beauty.enabled && styles.beautyBtnActive]}
            onPress={() => setBeauty((b) => ({ ...b, enabled: !b.enabled }))}
          >
            <Text style={styles.lensText}>{beauty.enabled ? '美颜开' : '美颜关'}</Text>
          </Pressable>
        </View>

        <View style={styles.connectRow}>
          <TextInput
            style={styles.input}
            value={wsUrl}
            onChangeText={setWsUrl}
            placeholder="ws://局域网或热点IP:9876/ws"
            placeholderTextColor="#64748b"
          />
          <TextInput
            style={[styles.input, { maxWidth: 110 }]}
            value={camName}
            onChangeText={setCamName}
            placeholder="机位名"
            placeholderTextColor="#64748b"
          />
          <Pressable
            style={[styles.connectBtn, status === 'connected' && styles.connectedBtn]}
            onPress={handleToggleConnect}
          >
            <Text style={styles.connectBtnText}>
              {status === 'connected' ? '已连接' : status === 'connecting' ? '连接中…' : '连导播台'}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#07090d', borderWidth: 4 },
  hudTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: '#0e131c',
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  hudItem: { alignItems: 'center' },
  hudLabel: { color: '#64748b', fontSize: 10, fontWeight: '700' },
  hudValue: { color: '#f8fafc', fontSize: 13, fontWeight: '800' },
  roleBtn: {
    backgroundColor: '#1d4ed8',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  roleBtnText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  viewfinder: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  tallyText: { color: '#f8fafc', fontSize: 18, fontWeight: '800', letterSpacing: 1 },
  subText: { color: '#94a3b8', fontSize: 12 },
  recBadge: { color: '#ef4444', fontSize: 13, fontWeight: '800', marginTop: 6 },
  deck: {
    backgroundColor: '#0e131c',
    padding: 12,
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: '#1e293b',
  },
  lensRow: { flexDirection: 'row', gap: 6 },
  lensBtn: {
    flex: 1,
    backgroundColor: '#171f2e',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
  },
  lensBtnActive: { backgroundColor: '#78350f', borderColor: '#f59e0b' },
  beautyBtnActive: { backgroundColor: '#0369a1', borderColor: '#38bdf8' },
  lensText: { color: '#f8fafc', fontSize: 12, fontWeight: '700' },
  connectRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  input: {
    flex: 1,
    backgroundColor: '#090c12',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 8,
    color: '#f8fafc',
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12,
  },
  connectBtn: {
    backgroundColor: '#dc2626',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 8,
  },
  connectedBtn: { backgroundColor: '#15803d' },
  connectBtnText: { color: '#fff', fontSize: 12, fontWeight: '800' },
});
