import React, { useState } from 'react';
import { SafeAreaView, StatusBar, StyleSheet } from 'react-native';
import { CameraScreen } from './screens/CameraScreen';
import { MobileDirectorScreen } from './screens/MobileDirectorScreen';

/**
 * CineLAN Unified Mobile App (iOS & Android):
 * Single binary supporting instant switching between Camera Node and Portable Director Console.
 */
export default function App() {
  const [role, setRole] = useState<'camera' | 'director'>('camera');

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar barStyle="light-content" />
      {role === 'camera' ? (
        <CameraScreen onSwitchToDirector={() => setRole('director')} />
      ) : (
        <MobileDirectorScreen onSwitchToCamera={() => setRole('camera')} />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#07090d',
  },
});
