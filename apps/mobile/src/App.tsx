import React, { useEffect, useState } from 'react';
import { AppState, Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { PaperProvider } from 'react-native-paper';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { CineCameraBridge } from './native/CineCameraBridge';
import { CameraScreen } from './screens/CameraScreen';
import { MobileDirectorScreen } from './screens/MobileDirectorScreen';
import { cineTheme } from './theme';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  detail: string;
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, message: '', detail: '' };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const err = error as { message?: string; stack?: string };
    return {
      hasError: true,
      message: err?.message || String(error),
      detail: err?.stack || '',
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    const err = error as { stack?: string };
    this.setState({
      detail: [err?.stack, info?.componentStack].filter(Boolean).join('\n'),
    });
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <View style={styles.errRoot}>
        <Text style={styles.errTitle}>CineLAN 遇到异常</Text>
        <Text style={styles.errMsg}>{this.state.message}</Text>
        <ScrollView style={styles.errScroll}>
          <Text style={styles.errStack}>{this.state.detail}</Text>
        </ScrollView>
        <Pressable
          style={styles.errBtn}
          onPress={() => this.setState({ hasError: false, message: '', detail: '' })}
        >
          <Text style={styles.errBtnText}>重新加载</Text>
        </Pressable>
      </View>
    );
  }
}

/**
 * CineLAN Unified Mobile App (iOS & Android):
 * - Wrapped in RootErrorBoundary + SafeAreaProvider + React Native Paper MD3 Dark Cinema Theme.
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
    <RootErrorBoundary>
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
    </RootErrorBoundary>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
  errRoot: {
    flex: 1,
    backgroundColor: '#09090b',
    padding: 20,
    paddingTop: 56,
    gap: 12,
  },
  errTitle: {
    color: '#ef4444',
    fontSize: 18,
    fontWeight: '800',
  },
  errMsg: {
    color: '#f4f4f5',
    fontSize: 14,
    fontWeight: '600',
  },
  errScroll: {
    flex: 1,
    backgroundColor: '#121215',
    borderRadius: 8,
    padding: 10,
  },
  errStack: {
    color: '#a1a1aa',
    fontSize: 11,
    fontFamily: 'monospace',
  },
  errBtn: {
    backgroundColor: '#d97706',
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
  },
  errBtnText: {
    color: '#000',
    fontSize: 14,
    fontWeight: '800',
  },
});
