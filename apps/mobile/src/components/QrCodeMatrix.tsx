import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

interface QrCoreModule {
  create(
    data: string,
    opts?: { errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' }
  ): {
    modules: {
      size: number;
      data: Uint8Array | number[];
      get(row: number, col: number): number | boolean;
    };
  };
}

// Import pure-JS core matrix directly so Metro never pulls in Node `fs`/`pngjs`.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const QRCodeCore = require('qrcode/lib/core/qrcode') as QrCoreModule;

interface QrCodeMatrixProps {
  value: string;
  size?: number;
  quietZone?: number;
  backgroundColor?: string;
  color?: string;
}

/**
 * Crisp vector QR code rendered with react-native-svg (zero extra native deps).
 * Merges all dark modules into one SVG <Path> for instant rendering.
 */
export const QrCodeMatrix: React.FC<QrCodeMatrixProps> = ({
  value,
  size = 168,
  quietZone = 3,
  backgroundColor = '#ffffff',
  color = '#09090b',
}) => {
  const { pathData, totalModules } = useMemo(() => {
    if (!value) return { pathData: '', totalModules: 25 };
    const qr = QRCodeCore.create(value, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const total = count + quietZone * 2;
    let d = '';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.modules.get(r, c)) {
          const x = c + quietZone;
          const y = r + quietZone;
          d += `M${x},${y}h1v1h-1z`;
        }
      }
    }
    return { pathData: d, totalModules: total };
  }, [quietZone, value]);

  return (
    <View style={[styles.frame, { width: size, height: size, backgroundColor }]}>
      <Svg width={size} height={size} viewBox={`0 0 ${totalModules} ${totalModules}`}>
        <Rect x={0} y={0} width={totalModules} height={totalModules} fill={backgroundColor} />
        {pathData ? <Path d={pathData} fill={color} /> : null}
      </Svg>
    </View>
  );
};

const styles = StyleSheet.create({
  frame: {
    borderRadius: 10,
    overflow: 'hidden',
  },
});
