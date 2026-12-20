import { MD3DarkTheme, type MD3Theme } from 'react-native-paper';

export const COLORS = {
  bg: '#000000',
  surface: '#0e1116',
  surfaceHigh: '#171c26',
  surfaceGlass: 'rgba(10, 12, 16, 0.72)',
  border: 'rgba(255, 255, 255, 0.12)',
  amber: '#f59e0b',
  amberSoft: 'rgba(245, 158, 11, 0.2)',
  red: '#ef4444',
  redDark: '#dc2626',
  green: '#22c55e',
  cyan: '#38bdf8',
  text: '#f8fafc',
  textMuted: '#94a3b8',
  textDim: '#64748b',
} as const;

export const cineTheme: MD3Theme = {
  ...MD3DarkTheme,
  roundness: 10,
  colors: {
    ...MD3DarkTheme.colors,
    primary: COLORS.amber,
    onPrimary: '#0a0a0a',
    primaryContainer: 'rgba(245, 158, 11, 0.22)',
    onPrimaryContainer: '#fde68a',
    secondary: COLORS.cyan,
    onSecondary: '#07090d',
    secondaryContainer: 'rgba(56, 189, 248, 0.2)',
    onSecondaryContainer: '#bae6fd',
    tertiary: COLORS.green,
    error: COLORS.red,
    background: COLORS.bg,
    surface: COLORS.surface,
    surfaceVariant: COLORS.surfaceHigh,
    onSurface: COLORS.text,
    onSurfaceVariant: COLORS.textMuted,
    outline: 'rgba(255, 255, 255, 0.18)',
    outlineVariant: 'rgba(255, 255, 255, 0.08)',
  },
};
