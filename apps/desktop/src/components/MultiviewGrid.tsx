import React, { useEffect, useRef } from 'react';
import { AlertTriangle, Camera, VideoOff } from 'lucide-react';
import type {
  CompositeConfig,
  MasterOutputProfile,
  RecordingMode,
} from '@cinelan/protocol';
import { hasOrientationMismatch } from '@cinelan/image-engine';
import type { ActiveVideoFeed } from '../lib/localSources';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { ScrollArea } from './ui/scroll-area';
import { Segmented } from './ui/segmented';
import { cn } from '@/lib/utils';

const TilePreviewMedia: React.FC<{ feed: ActiveVideoFeed; index: number }> = React.memo(
  ({ feed, index }) => {
    const videoRef = useRef<HTMLVideoElement | null>(null);

    useEffect(() => {
      const v = videoRef.current;
      if (v && feed.stream && v.srcObject !== feed.stream) {
        v.srcObject = feed.stream;
        void v.play().catch(() => {});
      }
    }, [feed.stream]);

    if (feed.stream) {
      return (
        <video
          ref={videoRef}
          muted
          playsInline
          autoPlay
          className="h-full w-full object-cover"
        />
      );
    }

    return (
      // Matches the canvas standby slate in lib/localSources.ts
      <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-well">
        <VideoOff className="mb-0.5 h-5 w-5 text-zinc-700" strokeWidth={1.5} />
        <span className="text-[12px] font-medium text-zinc-400">无信号</span>
        <span className="text-[11px] text-zinc-600">
          CAM {index + 1} · 等待信号接入
        </span>
      </div>
    );
  }
);
TilePreviewMedia.displayName = 'TilePreviewMedia';

interface MultiviewGridProps {
  feeds: ActiveVideoFeed[];
  programId: string;
  previewId: string;
  selectedControlId: string;
  recordingMode: RecordingMode;
  masterProfile: MasterOutputProfile;
  composite: CompositeConfig;
  onSelectControl: (id: string) => void;
  onSetPreview: (id: string) => void;
  onCutToProgram: (id: string) => void;
  onCapturePhoto: (id: string) => void;
  onAssignCompositeSlot: (slotIndex: number, deviceId: string) => void;
}

export const PLATFORM_LABEL: Record<string, string> = {
  ios: 'iOS',
  android: 'Android',
  macos: 'macOS',
  windows: 'Windows',
  web: '浏览器',
};

const SHORTCUTS: Array<[string, string]> = [
  ['1–8', '预监'],
  ['Space', '切换'],
  ['P', '拍照'],
  ['R', '录制'],
];

export const MultiviewGrid: React.FC<MultiviewGridProps> = ({
  feeds,
  programId,
  previewId,
  selectedControlId,
  recordingMode,
  masterProfile,
  composite,
  onSelectControl,
  onSetPreview,
  onCutToProgram,
  onCapturePhoto,
  onAssignCompositeSlot,
}) => {
  // Fill the wall: 2–4 equal columns for small rigs, auto-fill beyond that.
  const gridStyle: React.CSSProperties =
    feeds.length <= 4
      ? { gridTemplateColumns: `repeat(${Math.max(2, feeds.length)}, minmax(0, 1fr))` }
      : { gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' };

  return (
    <Card className="flex h-full min-h-0 flex-col overflow-hidden">
      {/* Header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-3">
        <div className="flex items-baseline gap-2">
          <span className="text-[13px] font-medium text-zinc-100">监看墙</span>
          <span className="font-mono text-[11px] text-zinc-500">{feeds.length} 路</span>
        </div>

        <div className="hidden items-center gap-3 text-[11px] text-zinc-500 lg:flex">
          {SHORTCUTS.map(([key, label]) => (
            <span key={key} className="flex items-center gap-1.5">
              <span className="kbd">{key}</span>
              {label}
            </span>
          ))}
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="grid gap-2.5 p-2.5" style={gridStyle}>
          {feeds.map((feed, idx) => {
            const { device } = feed;
            const isPgm = device.id === programId;
            const isPvw = device.id === previewId;
            const isSel = device.id === selectedControlId;
            const slotPos = composite.slotDeviceIds.indexOf(device.id);
            const srcW = feed.videoEl?.videoWidth || feed.canvasEl?.width || 1280;
            const srcH = feed.videoEl?.videoHeight || feed.canvasEl?.height || 720;
            const orientationMismatch = hasOrientationMismatch(
              srcW,
              srcH,
              device.settings.rotation,
              masterProfile.orientation
            );

            return (
              <div
                key={device.id}
                onClick={() => onSelectControl(device.id)}
                className={cn(
                  'group flex cursor-pointer flex-col overflow-hidden rounded-md border bg-raised/40 transition-colors',
                  isPgm
                    ? 'border-tally-pgm'
                    : isPvw
                      ? 'border-tally-pvw'
                      : isSel
                        ? 'border-zinc-500'
                        : 'border-line hover:border-line-strong',
                  isSel && (isPgm || isPvw) && 'outline outline-1 outline-offset-1 outline-zinc-500'
                )}
              >
                {/* Live preview */}
                <div className="relative aspect-video overflow-hidden bg-black">
                  <TilePreviewMedia feed={feed} index={idx} />

                  {/* UMD-style source number */}
                  <div className="pointer-events-none absolute left-1.5 top-1.5 flex items-center gap-1">
                    <span
                      className={cn(
                        'tally-tag',
                        isPgm
                          ? 'bg-tally-pgm text-white'
                          : isPvw
                            ? 'bg-tally-pvw text-white'
                            : 'bg-black/70 text-zinc-300'
                      )}
                    >
                      {idx + 1}
                      {isPgm ? ' PGM' : isPvw ? ' PVW' : ''}
                    </span>
                    {orientationMismatch && (
                      <span
                        className="tally-tag gap-1 bg-black/70 text-signal"
                        title="画面方向与主输出不一致，可在右侧面板旋转或改用模糊背景"
                      >
                        <AlertTriangle className="h-2.5 w-2.5" />
                        方向
                      </span>
                    )}
                  </div>
                  <span className="pointer-events-none absolute right-1.5 top-1.5 rounded-[2px] bg-black/60 px-1 font-mono text-[10px] leading-4 text-zinc-400 tabular">
                    {device.telemetry.rttMs}ms
                  </span>
                </div>

                {/* Metadata */}
                <div className="space-y-1 px-2.5 pb-2 pt-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12px] font-medium text-zinc-100">
                      {device.name}
                    </span>
                    <span className="shrink-0 text-[11px] text-zinc-500">
                      {PLATFORM_LABEL[device.platform] ?? device.platform}
                    </span>
                  </div>
                  <div className="flex items-center justify-between font-mono text-[10px] text-zinc-400 tabular">
                    <span>
                      ISO {device.settings.iso} · 1/{device.settings.shutterDenominator} ·{' '}
                      {device.settings.whiteBalanceKelvin}K · {device.settings.fps}p
                    </span>
                    <span>
                      {device.telemetry.batteryLevel >= 0 ? `${device.telemetry.batteryLevel}%` : 'AC'}
                    </span>
                  </div>
                </div>

                {/* Controls */}
                <div
                  className="flex items-center gap-1.5 border-t border-line px-2 py-2"
                  onClick={(e) => e.stopPropagation()}
                >
                  <Button
                    variant={isPvw ? 'pvw' : 'secondary'}
                    size="xs"
                    className="flex-1"
                    onClick={() => onSetPreview(device.id)}
                  >
                    预监
                  </Button>
                  <Button
                    variant={isPgm ? 'pgm' : 'secondary'}
                    size="xs"
                    className="flex-1"
                    onClick={() => onCutToProgram(device.id)}
                  >
                    上主屏
                  </Button>
                  <Button
                    variant="secondary"
                    size="icon-xs"
                    onClick={() => onCapturePhoto(device.id)}
                    title="抓拍照片并打开修图"
                    aria-label="抓拍"
                  >
                    <Camera className="h-3.5 w-3.5" />
                  </Button>
                </div>

                {recordingMode === 'multiview-composite' && (
                  <div
                    className="flex items-center gap-2 border-t border-line px-2 py-1.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="shrink-0 text-[11px] text-zinc-500">画位</span>
                    <Segmented
                      size="sm"
                      className="flex-1"
                      value={slotPos}
                      onChange={(slot) => onAssignCompositeSlot(slot, device.id)}
                      options={[0, 1, 2, 3].map((slot) => ({
                        value: slot,
                        label: <span className="font-mono">{slot + 1}</span>,
                      }))}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </ScrollArea>
    </Card>
  );
};
