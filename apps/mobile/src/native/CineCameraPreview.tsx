import React from 'react';
import {
  requireNativeComponent,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

export interface CineCameraPreviewProps {
  style?: StyleProp<ViewStyle>;
  resizeMode?: 'cover' | 'contain';
}

const NativeCineCameraPreview =
  requireNativeComponent<CineCameraPreviewProps>('CineCameraPreview');

/**
 * Full-bleed native hardware camera preview view:
 * - iOS: AVCaptureVideoPreviewLayer backed by CineCameraController.shared.session
 * - Android: TextureView backed by Camera2 CineCamera2Controller
 */
export const CineCameraPreview: React.FC<CineCameraPreviewProps> = ({
  style,
  resizeMode = 'cover',
}) => {
  return (
    <View style={[styles.wrapper, style]}>
      <NativeCineCameraPreview style={StyleSheet.absoluteFill} resizeMode={resizeMode} />
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    backgroundColor: '#000000',
    overflow: 'hidden',
  },
});
