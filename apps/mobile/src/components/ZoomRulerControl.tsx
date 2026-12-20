import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { DevicePhysicalOrientation } from '../native/CineCameraBridge';
import { COLORS } from '../theme';

interface ZoomRulerControlProps {
  zoom: number;
  minZoom: number;
  maxZoom: number;
  presets: number[];
  activeLensLabel: string;
  orientation: DevicePhysicalOrientation;
  /** Keep expanded while user is pinching on the viewfinder */
  externalExpanded?: boolean;
  /** Maximum horizontal width available in current orientation axis */
  maxWidth?: number;
  onZoomChange: (zoom: number, animated: boolean) => void;
  onActiveChange?: (sliding: boolean) => void;
}

const TRACK_PX = 420;
const BASE_FOCAL_MM = 24;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function formatShortZoom(z: number): string {
  if (z < 1) return z.toFixed(1).replace(/\.0$/, '');
  const rounded = Math.round(z * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function formatReadoutZoom(z: number): string {
  if (z < 10) return z.toFixed(1);
  return Math.round(z).toString();
}

interface RulerTick {
  value: number;
  x: number;
  kind: 'preset' | 'major' | 'minor';
  label?: string;
}

/**
 * Apple Camera-style zoom selector:
 * - Idle: compact pill buttons (0.5 / 1× / 2 / 4 / 8) switching REAL physical lenses.
 * - Drag horizontally along the bar (or pinch viewfinder): smoothly expands into a
 *   logarithmic tick-marked focal-length ruler with magnetic snap to optical stops
 *   and live equivalent focal length (mm) readout.
 * - Respects physical orientation axis so dragging always tracks the user's hands.
 */
export const ZoomRulerControl: React.FC<ZoomRulerControlProps> = ({
  zoom,
  minZoom,
  maxZoom,
  presets,
  activeLensLabel,
  orientation,
  externalExpanded = false,
  maxWidth = 316,
  onZoomChange,
  onActiveChange,
}) => {
  const safeMin = Math.max(0.4, minZoom || 0.5);
  const safeMax = Math.max(safeMin + 0.5, Math.min(15, maxZoom || 8));
  const rulerW = Math.max(220, Math.min(316, maxWidth));
  const halfW = rulerW / 2;
  const logRatio = Math.log(safeMax / safeMin);

  const toNorm = useCallback(
    (z: number) => clamp(Math.log(clamp(z, safeMin, safeMax) / safeMin) / logRatio, 0, 1),
    [logRatio, safeMax, safeMin]
  );

  const fromNorm = useCallback(
    (t: number) => safeMin * Math.pow(safeMax / safeMin, clamp(t, 0, 1)),
    [logRatio, safeMax, safeMin]
  );

  const [expanded, setExpanded] = useState(false);
  const [liveZoom, setLiveZoom] = useState(zoom);
  const collapseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draggingRef = useRef(false);
  const dragStartNormRef = useRef(0);
  const lastPushMsRef = useRef(0);
  const zoomRef = useRef(zoom);
  const orientationRef = useRef(orientation);
  const presetsRef = useRef(presets);
  const onZoomChangeRef = useRef(onZoomChange);
  const onActiveChangeRef = useRef(onActiveChange);
  const toNormRef = useRef(toNorm);
  const fromNormRef = useRef(fromNorm);

  zoomRef.current = zoom;
  orientationRef.current = orientation;
  presetsRef.current = presets;
  onZoomChangeRef.current = onZoomChange;
  onActiveChangeRef.current = onActiveChange;
  toNormRef.current = toNorm;
  fromNormRef.current = fromNorm;

  const translateX = useRef(new Animated.Value(-toNorm(zoom) * TRACK_PX)).current;
  const isShowingRuler = expanded || externalExpanded;

  // Keep live readout and ruler needle synchronized when zoom changes externally (pinch / preset tap)
  useEffect(() => {
    if (!draggingRef.current) {
      setLiveZoom(zoom);
      translateX.setValue(-toNorm(zoom) * TRACK_PX);
    }
  }, [toNorm, translateX, zoom]);

  const scheduleCollapse = useCallback((delayMs: number) => {
    if (collapseTimerRef.current) clearTimeout(collapseTimerRef.current);
    collapseTimerRef.current = setTimeout(() => {
      if (!draggingRef.current) {
        setExpanded(false);
        onActiveChangeRef.current?.(false);
      }
    }, delayMs);
  }, []);

  useEffect(() => {
    return () => {
      if (collapseTimerRef.current) clearTimeout(collapseTimerRef.current);
    };
  }, []);

  const snapToNearestPreset = useCallback(
    (rawZoom: number): number => {
      const t = toNormRef.current(rawZoom);
      let bestZ = rawZoom;
      let bestDiff = 0.035; // gentle magnetic window (~3.5% of log track)
      for (const p of presetsRef.current) {
        const d = Math.abs(toNormRef.current(p) - t);
        if (d < bestDiff) {
          bestDiff = d;
          bestZ = p;
        }
      }
      return bestZ;
    },
    []
  );

  const projectDeltaToLocalX = (dx: number, dy: number, orient: DevicePhysicalOrientation): number => {
    switch (orient) {
      case 'landscapeLeft':
        // Rotated +90deg CW: user's horizontal right points toward portrait +Y
        return dy;
      case 'landscapeRight':
        // Rotated -90deg CCW: user's horizontal right points toward portrait -Y
        return -dy;
      case 'portraitUpsideDown':
        return -dx;
      default:
        return dx;
    }
  };

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_, gs) => {
          const alongBar = Math.abs(projectDeltaToLocalX(gs.dx, gs.dy, orientationRef.current));
          const acrossBar = Math.abs(
            orientationRef.current === 'landscapeLeft' || orientationRef.current === 'landscapeRight'
              ? gs.dx
              : gs.dy
          );
          return alongBar > 6 && alongBar >= acrossBar * 0.85;
        },
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          if (collapseTimerRef.current) clearTimeout(collapseTimerRef.current);
          draggingRef.current = true;
          dragStartNormRef.current = toNormRef.current(zoomRef.current);
          setExpanded(true);
          onActiveChangeRef.current?.(true);
        },
        onPanResponderMove: (_, gs) => {
          const localDx = projectDeltaToLocalX(gs.dx, gs.dy, orientationRef.current);
          // Dragging finger LEFT pulls larger zoom values under the center needle (iPhone Camera feel)
          const rawNorm = clamp(dragStartNormRef.current - localDx / TRACK_PX, 0, 1);
          const rawZoom = fromNormRef.current(rawNorm);
          const snapped = snapToNearestPreset(rawZoom);
          const displayNorm = toNormRef.current(snapped);

          translateX.setValue(-displayNorm * TRACK_PX);
          setLiveZoom(snapped);

          const now = Date.now();
          if (now - lastPushMsRef.current >= 22) {
            lastPushMsRef.current = now;
            onZoomChangeRef.current(snapped, false);
          }
        },
        onPanResponderRelease: (_, gs) => {
          const localDx = projectDeltaToLocalX(gs.dx, gs.dy, orientationRef.current);
          const rawNorm = clamp(dragStartNormRef.current - localDx / TRACK_PX, 0, 1);
          const finalZoom = snapToNearestPreset(fromNormRef.current(rawNorm));
          translateX.setValue(-toNormRef.current(finalZoom) * TRACK_PX);
          setLiveZoom(finalZoom);
          onZoomChangeRef.current(finalZoom, Math.abs(finalZoom - fromNormRef.current(rawNorm)) > 0.01);
          draggingRef.current = false;
          scheduleCollapse(1700);
        },
        onPanResponderTerminate: () => {
          draggingRef.current = false;
          scheduleCollapse(1200);
        },
      }),
    [scheduleCollapse, snapToNearestPreset, translateX]
  );

  const ticks = useMemo<RulerTick[]>(() => {
    const rawValues: number[] = [];
    const addRange = (start: number, end: number, step: number) => {
      for (let v = start; v < end - 0.001; v += step) {
        if (v >= safeMin - 0.001 && v <= safeMax + 0.001) {
          rawValues.push(Number(v.toFixed(2)));
        }
      }
    };
    addRange(0.5, 1.0, 0.1);
    addRange(1.0, 2.0, 0.1);
    addRange(2.0, 5.0, 0.25);
    addRange(5.0, safeMax + 0.01, 0.5);
    for (const p of presets) {
      if (p >= safeMin - 0.01 && p <= safeMax + 0.01) rawValues.push(Number(p.toFixed(2)));
    }
    rawValues.sort((a, b) => a - b);

    const out: RulerTick[] = [];
    let lastX = -999;
    let lastLabelX = -999;
    for (const val of rawValues) {
      const clampedV = clamp(val, safeMin, safeMax);
      const x = toNorm(clampedV) * TRACK_PX;
      const matchedPreset = presets.find((p) => Math.abs(p - clampedV) < 0.06);
      const isInteger = Math.abs(clampedV - Math.round(clampedV)) < 0.05;

      if (matchedPreset !== undefined) {
        // Always prioritize preset ticks over nearby minor ticks
        if (out.length > 0 && x - out[out.length - 1].x < 7 && out[out.length - 1].kind !== 'preset') {
          out.pop();
        }
        if (out.length === 0 || x - out[out.length - 1].x >= 6 || out[out.length - 1].kind !== 'preset') {
          out.push({
            value: matchedPreset,
            x,
            kind: 'preset',
            label: formatShortZoom(matchedPreset),
          });
          lastX = x;
          lastLabelX = x;
        }
        continue;
      }

      if (x - lastX < 7.5) continue;
      const showMajor = isInteger && x - lastLabelX >= 36;
      out.push({
        value: clampedV,
        x,
        kind: showMajor ? 'major' : 'minor',
        label: showMajor ? String(Math.round(clampedV)) : undefined,
      });
      lastX = x;
      if (showMajor) lastLabelX = x;
    }
    return out;
  }, [presets, safeMax, safeMin, toNorm]);

  const closestPreset = useMemo(() => {
    let best = presets[0] ?? 1;
    let bestDiff = Infinity;
    for (const p of presets) {
      const d = Math.abs(liveZoom - p);
      if (d < bestDiff) {
        bestDiff = d;
        best = p;
      }
    }
    return best;
  }, [liveZoom, presets]);

  const equivalentMm = Math.round(liveZoom * BASE_FOCAL_MM);

  const handleTapPreset = (p: number) => {
    setLiveZoom(p);
    translateX.setValue(-toNorm(p) * TRACK_PX);
    onZoomChange(p, true);
    // Briefly reveal dial feedback when already expanded so switching feels snappy
    if (expanded) scheduleCollapse(1400);
  };

  return (
    <View style={styles.root} {...panResponder.panHandlers}>
      {isShowingRuler ? (
        <View style={styles.expandedWrap}>
          {/* Readout header directly above center indicator */}
          <View style={styles.readoutPill}>
            <Text style={styles.readoutZoom}>{formatReadoutZoom(liveZoom)}×</Text>
            <Text style={styles.readoutSep}>·</Text>
            <Text style={styles.readoutMm}>{equivalentMm}mm</Text>
            <Text style={styles.readoutSep}>·</Text>
            <Text style={styles.readoutLens}>{activeLensLabel}</Text>
          </View>

          {/* Apple-style logarithmic tick wheel */}
          <View style={[styles.rulerShell, { width: rulerW }]}>
            <Animated.View
              pointerEvents="none"
              style={[
                styles.track,
                {
                  width: TRACK_PX + rulerW,
                  transform: [{ translateX }],
                },
              ]}
            >
              {ticks.map((t, idx) => (
                <View
                  key={`${t.value}-${idx}`}
                  style={[styles.tickCol, { left: halfW + t.x - 16 }]}
                >
                  {t.label ? (
                    <Text
                      style={[
                        styles.tickLabel,
                        t.kind === 'preset' && styles.tickLabelPreset,
                        Math.abs(t.value - liveZoom) < 0.12 && styles.tickLabelActive,
                      ]}
                    >
                      {t.label}
                    </Text>
                  ) : (
                    <View style={{ height: 13 }} />
                  )}
                  <View
                    style={[
                      styles.tickBar,
                      t.kind === 'preset'
                        ? styles.tickBarPreset
                        : t.kind === 'major'
                          ? styles.tickBarMajor
                          : styles.tickBarMinor,
                    ]}
                  />
                </View>
              ))}
            </Animated.View>

            {/* Fixed center amber needle */}
            <View pointerEvents="none" style={[styles.centerNeedleWrap, { left: halfW - 1 }]}>
              <View style={styles.centerNeedle} />
            </View>

            {/* Soft dark edge vignettes for wheel depth */}
            <View pointerEvents="none" style={[styles.edgeFade, styles.edgeFadeLeft]} />
            <View pointerEvents="none" style={[styles.edgeFade, styles.edgeFadeRight]} />
          </View>
        </View>
      ) : (
        <View style={styles.pillRow}>
          {presets.map((p) => {
            const isActive = Math.abs(p - closestPreset) < 0.05;
            return (
              <Pressable
                key={p}
                style={[styles.presetBtn, isActive && styles.presetBtnActive]}
                onPress={() => handleTapPreset(p)}
                onLongPress={() => {
                  setExpanded(true);
                  onActiveChange?.(true);
                  scheduleCollapse(2600);
                }}
              >
                <Text style={[styles.presetText, isActive && styles.presetTextActive]}>
                  {isActive ? `${formatShortZoom(liveZoom)}×` : formatShortZoom(p)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(0,0,0,0.52)',
    padding: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  presetBtn: {
    minWidth: 36,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 7,
  },
  presetBtnActive: {
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderWidth: 1,
    borderColor: COLORS.amber,
  },
  presetText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  presetTextActive: {
    color: COLORS.amber,
    fontSize: 12,
    fontWeight: '800',
  },
  expandedWrap: {
    alignItems: 'center',
    gap: 6,
  },
  readoutPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(10,12,16,0.78)',
    paddingHorizontal: 11,
    paddingVertical: 3.5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.45)',
  },
  readoutZoom: {
    color: COLORS.amber,
    fontSize: 12.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  readoutMm: {
    color: COLORS.text,
    fontSize: 11.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  readoutLens: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  readoutSep: {
    color: 'rgba(255,255,255,0.35)',
    fontSize: 11,
  },
  rulerShell: {
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(10,12,16,0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    overflow: 'hidden',
    justifyContent: 'flex-end',
  },
  track: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
  },
  tickCol: {
    position: 'absolute',
    width: 32,
    bottom: 6,
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 3,
  },
  tickLabel: {
    color: 'rgba(255,255,255,0.68)',
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  tickLabelPreset: {
    color: '#fff',
    fontSize: 10.5,
    fontWeight: '800',
  },
  tickLabelActive: {
    color: COLORS.amber,
  },
  tickBar: {
    borderRadius: 1,
  },
  tickBarPreset: {
    width: 2,
    height: 15,
    backgroundColor: 'rgba(255,255,255,0.92)',
  },
  tickBarMajor: {
    width: 1.5,
    height: 12,
    backgroundColor: 'rgba(255,255,255,0.62)',
  },
  tickBarMinor: {
    width: 1,
    height: 8,
    backgroundColor: 'rgba(255,255,255,0.34)',
  },
  centerNeedleWrap: {
    position: 'absolute',
    bottom: 3,
    width: 2,
    height: 28,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  centerNeedle: {
    width: 2,
    height: 24,
    borderRadius: 1,
    backgroundColor: COLORS.amber,
  },
  edgeFade: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 22,
  },
  edgeFadeLeft: {
    left: 0,
    backgroundColor: 'rgba(10,12,16,0.42)',
  },
  edgeFadeRight: {
    right: 0,
    backgroundColor: 'rgba(10,12,16,0.42)',
  },
});
