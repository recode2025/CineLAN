import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { RecordingMode } from '@cinelan/protocol';

interface MobileDirectorScreenProps {
  onSwitchToCamera: () => void;
}

const MODES: Array<{ id: RecordingMode; title: string; desc: string }> = [
  { id: 'switch-pgm', title: '模式1 · 切机位录制', desc: '实时切画面并输出主成片 + EDL 切点' },
  { id: 'multi-iso', title: '模式2 · 多机位同录', desc: '局域网时钟同步，所有手机同时录制独立原片' },
  { id: 'multiview-composite', title: '模式3 · 画中画 / 多屏', desc: '双机画中画或 2~4 分屏合成在一个视频内' },
];

/**
 * Portable Director Mode built into the exact same iOS/Android App.
 * Lets a phone or iPad act as a wireless switcher when a laptop is not on set.
 */
export const MobileDirectorScreen: React.FC<MobileDirectorScreenProps> = ({
  onSwitchToCamera,
}) => {
  const [mode, setMode] = useState<RecordingMode>('switch-pgm');
  const [recording, setRecording] = useState(false);

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>CINELAN · 移动导播台</Text>
        <Pressable style={styles.switchBtn} onPress={onSwitchToCamera}>
          <Text style={styles.switchBtnText}>切至机位拍摄端</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.card}>
          <Text style={styles.cardTitle}>多设备录制模式</Text>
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

        <View style={styles.card}>
          <Text style={styles.cardTitle}>局域网 / 热点协同说明</Text>
          <Text style={styles.modeDesc}>
            移动端导播台共享与 Electron 桌面端完全一致的 @cinelan/protocol 信令与校时协议。
            当现场需要 4 路 1080p/4K GPU 合成或重度人像美体时，推荐优先由 macOS / Windows 电脑端导播台接管主合成录制。
          </Text>
        </View>

        <Pressable
          style={[styles.recButton, recording && styles.recButtonActive]}
          onPress={() => setRecording((r) => !r)}
        >
          <Text style={styles.recButtonText}>
            {recording ? '■ 停止多机位录制' : '● 同步开始录制'}
          </Text>
        </Pressable>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#080a0e' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 14,
    backgroundColor: '#0f131b',
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  title: { color: '#f8fafc', fontSize: 15, fontWeight: '800', letterSpacing: 1 },
  switchBtn: { backgroundColor: '#2563eb', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6 },
  switchBtnText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  body: { padding: 14, gap: 14 },
  card: {
    backgroundColor: '#121824',
    borderWidth: 1,
    borderColor: '#232d40',
    borderRadius: 10,
    padding: 12,
    gap: 8,
  },
  cardTitle: { color: '#94a3b8', fontSize: 12, fontWeight: '800', marginBottom: 4 },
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
    paddingVertical: 14,
    alignItems: 'center',
  },
  recButtonActive: { backgroundColor: '#ef4444' },
  recButtonText: { color: '#fff', fontSize: 14, fontWeight: '800' },
});
