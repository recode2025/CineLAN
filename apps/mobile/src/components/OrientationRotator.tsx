import React, { useEffect, useRef } from 'react';
import { Animated, type StyleProp, type ViewStyle } from 'react-native';
import type { DevicePhysicalOrientation } from '../native/CineCameraBridge';

function targetDegForOrientation(o: DevicePhysicalOrientation): number {
  switch (o) {
    case 'landscapeLeft':
      return 90;
    case 'landscapeRight':
      return -90;
    case 'portraitUpsideDown':
      return 180;
    default:
      return 0;
  }
}

/**
 * Smoothly rotates camera icons, zoom labels, thumbnails, and badges to match
 * the phone's physical gyroscope/gravity orientation — even when Portrait Lock is ON.
 * Takes the shortest angular path so rotating 270° -> 0° spins +90°, never -270°.
 */
export const OrientationRotator: React.FC<{
  orientation: DevicePhysicalOrientation;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}> = ({ orientation, style, children }) => {
  const currentAngleRef = useRef<number>(targetDegForOrientation(orientation));
  const anim = useRef(new Animated.Value(currentAngleRef.current)).current;

  useEffect(() => {
    const desired = targetDegForOrientation(orientation);
    const prev = currentAngleRef.current;
    let delta = ((desired - prev + 540) % 360) - 180;
    if (delta === -180 && prev > 0) delta = 180;
    const next = prev + delta;
    currentAngleRef.current = next;

    Animated.spring(anim, {
      toValue: next,
      friction: 9,
      tension: 85,
      useNativeDriver: true,
    }).start();
  }, [anim, orientation]);

  const rotate = anim.interpolate({
    inputRange: [-360, 0, 360],
    outputRange: ['-360deg', '0deg', '360deg'],
  });

  return <Animated.View style={[style, { transform: [{ rotate }] }]}>{children}</Animated.View>;
};
