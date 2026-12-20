import React, { useState } from 'react';
import { StatusBar, StyleSheet, View } from 'react-native';
import { CameraScreen } from './screens/CameraScreen';
import { MobileDirectorScreen } from './screens/MobileDirectorScreen';

/**
 * CineLAN Unified Mobile App (iOS & Android):
 * Full-bleed Blackmagic-style Pro Camera + Portable Wireless Director Console in one binary.
 */
export default function App() {
  const [role, setRole] = useState<'camera' | 'director'>('camera');

  return (
    <View style={styles.root}>
      <StatusBar barStyle="light-content" />
      {role === 'camera' ? (
        <CameraScreen onSwitchToDirector={() => setRole('director')} />
      ) : (
        <MobileDirectorScreen onSwitchToCamera={() => setRole('camera')} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
});
