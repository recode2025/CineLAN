import React, { useEffect, useState } from 'react';
import { AppState, StatusBar, StyleSheet, View } from 'react-native';
import { PaperProvider } from 'react-native-paper';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { CineCameraBridge } from './native/CineCameraBridge';
import { CameraScreen } from './screens/CameraScreen';
import { MobileDirectorScreen } from './screens/MobileDirectorScreen';
import { cineTheme } from './theme';

/**
 * CineLAN Unified Mobile App (iOS & Android):
 * - Wrapped in SafeAreaProvider + React Native Paper MD3 Dark Cinema Theme.
 * - Keeps the screen awake continuously (never sleeps/locks during shoots).
 * - Switches seamlessly between Camera Node and ATEM-style Wireless Director Console.
 */
export default function App() {
  const [role, setRole] = useState<'camera' | 'director'>('camera');

  useEffect(() => {
    void CineCameraBridge.setKeepAwake(true);
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void CineCameraBridge.setKeepAwake(true);
      }
    });
    return () => {
      sub.remove();
    };
  }, []);

  return (
    <SafeAreaProvider>
      <PaperProvider theme={cineTheme}>
        <View style={styles.root}>
          <StatusBar barStyle="light-content" />
          {role === 'camera' ? (
            <CameraScreen onSwitchToDirector={() => setRole('director')} />
          ) : (
            <MobileDirectorScreen onSwitchToCamera={() => setRole('camera')} />
          )}
        </View>
      </PaperProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
});
