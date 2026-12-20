import React, { useRef, useState } from 'react';
import { Move } from 'lucide-react';
import type {
  CompositeConfig,
  CompositeLayoutPreset,
  MasterOutputProfile,
  RecordingMode,
  TransitionType,
} from '@cinelan/protocol';
import { Badge } from './ui/badge';
import { Card } from './ui/card';
import { Slider } from './ui/slider';
import { cn } from '@/lib/utils';

interface ProgramPreviewDeckProps {
  pvwCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  pgmCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  previewLabel: string;
  programLabel: string;
  recordingMode: RecordingMode;
  masterProfile: MasterOutputProfile;
  composite: CompositeConfig;
  isRecording: boolean;
  onTriggerSwitch: (transition: TransitionType) => void;
  onChangeComposite: (patch: Partial<CompositeConfig>) => void;
  onEnableCompositeMode: (preset: CompositeLayoutPreset) => void;
}

const LayoutGlyph: React.FC<{ preset: CompositeLayoutPreset }> = ({ preset }) => {
  switch (preset) {
    case 'pip-br':
      return (
        <svg viewBox="0 0 28 18" className="h-4 w-6" fill="none">
          <rect x="1" y="1" width="26" height="16" rx="2" stroke="currentColor" strokeWidth="1.4" opacity="0.65" />
          <rect x="15" y="9" width="10" height="6" rx="1" fill="currentColor" />
        </svg>
      );
    case 'pip-bl':
      return (
        <svg viewBox="0 0 28 18" className="h-4 w-6" fill="none">
          <rect x="1" y="1" width="26" height="16" rx="2" stroke="currentColor" strokeWidth="1.4" opacity="0.65" />
          <rect x="3" y="9" width="10" height="6" rx="1" fill="currentColor" />
        </svg>
      );
    case 'split-h':
      return (
        <svg viewBox="0 0 28 18" className="h-4 w-6" fill="none">
          <rect x="1" y="1" width="12" height="16" rx="1.5" fill="currentColor" opacity="0.55" />
          <rect x="15" y="1" width="12" height="16" rx="1.5" fill="currentColor" opacity="0.9" />
        </svg>
      );
    case 'split-v':
      return (
        <svg viewBox="0 0 28 18" className="h-4 w-6" fill="none">
          <rect x="1" y="1" width="26" height="7" rx="1.5" fill="currentColor" opacity="0.55" />
          <rect x="1" y="10" width="26" height="7" rx="1.5" fill="currentColor" opacity="0.9" />
        </svg>
      );
    case 'triple':
      return (
        <svg viewBox="0 0 28 18" className="h-4 w-6" fill="none">
          <rect x="1" y="1" width="16" height="16" rx="1.5" fill="currentColor" opacity="0.9" />
          <rect x="19" y="1" width="8" height="7" rx="1.2" fill="currentColor" opacity="0.55" />
          <rect x="19" y="10" width="8" height="7" rx="1.2" fill="currentColor" opacity="0.55" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 28 18" className="h-4 w-6" fill="none">
          <rect x="1" y="1" width="12" height="7" rx="1.2" fill="currentColor" opacity="0.85" />
          <rect x="15" y="1" width="12" height="7" rx="1.2" fill="currentColor" opacity="0.55" />
          <rect x="1" y="10" width="12" height="7" rx="1.2" fill="currentColor" opacity="0.55" />
          <rect x="15" y="10" width="12" height="7" rx="1.2" fill="currentColor" opacity="0.85" />
        </svg>
      );
  }
};

const LAYOUT_OPTIONS: Array<{ preset: CompositeLayoutPreset; label: string }> = [
  { preset: 'pip-br', label: '右下小窗' },
  { preset: 'pip-bl', label: '左下小窗' },
  { preset: 'split-h', label: '左右分屏' },
  { preset: 'split-v', label: '上下分屏' },
  { preset: 'triple', label: '一大两小' },
  { preset: 'quad', label: '四宫格' },
];

const MonitorHeader: React.FC<{
  tag: string;
  tagClass: string;
  title: string;
  source: string;
  titleClass?: string;
}> = ({ tag, tagClass, title, source, titleClass }) => (
  <div className="flex h-8 shrink-0 items-center justify-between gap-3 border-b border-line bg-panel px-2.5">
    <div className="flex min-w-0 items-center gap-2">
      <span className={cn('tally-tag', tagClass)}>{tag}</span>
      <span className={cn('whitespace-nowrap text-[12px] font-medium', titleClass ?? 'text-zinc-300')}>
        {title}
      </span>
    </div>
    <span className="truncate text-[12px] text-zinc-500">{source}</span>
  </div>
);

export const ProgramPreviewDeck: React.FC<ProgramPreviewDeckProps> = ({
  pvwCanvasRef,
  pgmCanvasRef,
  previewLabel,
  programLabel,
  recordingMode,
  masterProfile,
  composite,
  isRecording,
  onTriggerSwitch,
  onChangeComposite,
  onEnableCompositeMode,
}) => {
  const draggingPipRef = useRef(false);
  const [isDraggingPip, setIsDraggingPip] = useState(false);

  const isPipActive =
    recordingMode === 'multiview-composite' && composite.preset.startsWith('pip-');

  const updatePipFromPointer = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = pgmCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scale = Math.max(0.16, Math.min(0.45, composite.pipScale));
    const relX = (ev.clientX - rect.left) / Math.max(1, rect.width);
    const relY = (ev.clientY - rect.top) / Math.max(1, rect.height);
    // Center PiP under cursor, normalized to available travel range [0..1]
    const normX = Math.max(0, Math.min(1, (relX - scale / 2) / Math.max(0.01, 1 - scale)));
    const normY = Math.max(0, Math.min(1, (relY - scale / 2) / Math.max(0.01, 1 - scale)));
    onChangeComposite({ pipX: normX, pipY: normY });
  };

  const programSource =
    recordingMode === 'multiview-composite'
      ? LAYOUT_OPTIONS.find((o) => o.preset === composite.preset)?.label ?? composite.preset
      : recordingMode === 'multi-iso'
        ? `ISO · ${programLabel}`
        : programLabel;

  return (
    <section className="grid h-full min-h-[210px] grid-cols-[minmax(0,1fr)_156px_minmax(0,1fr)] gap-2">
      {/* PVW monitor */}
      <Card className="relative flex min-h-0 min-w-0 flex-col overflow-hidden bg-well">
        <MonitorHeader
          tag="PVW"
          tagClass="bg-tally-pvw text-white"
          title="预监"
          source={previewLabel}
        />
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-well">
          <canvas
            ref={pvwCanvasRef}
            width={masterProfile.width}
            height={masterProfile.height}
            className="h-full w-full object-contain"
          />
        </div>
      </Card>

      {/* Transition & layout bridge */}
      <Card className="flex min-h-0 flex-col gap-4 overflow-y-auto p-2.5">
        <div className="space-y-2">
          <div className="section-label px-0.5">转场</div>
          <button
            type="button"
            onClick={() => onTriggerSwitch('cut')}
            title="硬切 PVW → PGM"
            className="group flex h-12 w-full cursor-pointer items-center justify-between rounded-md border border-line-strong bg-raised px-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] outline-none transition-colors hover:bg-raised-hover focus-visible:ring-2 focus-visible:ring-ring active:bg-tally-pgm active:text-white"
          >
            <span className="font-mono text-[15px] font-semibold tracking-[0.06em] text-zinc-50">
              CUT
            </span>
            <span className="kbd">Space</span>
          </button>
          <button
            type="button"
            onClick={() => onTriggerSwitch('dissolve')}
            title="淡入淡出切换"
            className="group flex h-12 w-full cursor-pointer items-center justify-between rounded-md border border-line-strong bg-raised px-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] outline-none transition-colors hover:bg-raised-hover focus-visible:ring-2 focus-visible:ring-ring active:bg-signal active:text-zinc-950"
          >
            <span className="font-mono text-[15px] font-semibold tracking-[0.06em] text-zinc-50 group-active:text-zinc-950">
              AUTO
            </span>
            <span className="kbd">⇧ Space</span>
          </button>
        </div>

        <div className="space-y-2">
          <div className="section-label px-0.5">画面布局</div>
          <div className="grid grid-cols-2 gap-1">
            {LAYOUT_OPTIONS.map((opt) => {
              const active =
                recordingMode === 'multiview-composite' && composite.preset === opt.preset;
              return (
                <button
                  key={opt.preset}
                  type="button"
                  onClick={() => {
                    onEnableCompositeMode(opt.preset);
                    onChangeComposite({ pipX: undefined, pipY: undefined });
                  }}
                  title={opt.label}
                  className={cn(
                    'flex cursor-pointer flex-col items-center justify-center gap-1 rounded-[5px] border py-2 text-[11px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                    active
                      ? 'border-signal/50 bg-signal/10 text-signal'
                      : 'border-line bg-well text-zinc-500 hover:border-line-strong hover:text-zinc-200'
                  )}
                >
                  <LayoutGlyph preset={opt.preset} />
                  <span className="leading-none">{opt.label}</span>
                </button>
              );
            })}
          </div>

          {isPipActive && (
            <div className="space-y-1.5 rounded-md border border-line bg-well px-2 py-2">
              <div className="flex items-center justify-between text-[11px] text-zinc-500">
                <span>小窗尺寸</span>
                <span className="font-mono tabular text-zinc-200">
                  {Math.round(composite.pipScale * 100)}%
                </span>
              </div>
              <Slider
                min={18}
                max={42}
                step={1}
                value={[Math.round(composite.pipScale * 100)]}
                onValueChange={([v]) => onChangeComposite({ pipScale: v / 100 })}
              />
            </div>
          )}
        </div>
      </Card>

      {/* PGM monitor */}
      <Card
        className={cn(
          'relative flex min-h-0 min-w-0 flex-col overflow-hidden bg-well transition-colors',
          isRecording && 'border-tally-pgm/70'
        )}
      >
        <MonitorHeader
          tag={isRecording ? 'REC' : 'PGM'}
          tagClass={cn('bg-tally-pgm text-white', isRecording && 'animate-tally-pulse')}
          title={isRecording ? '录制中' : '主输出'}
          titleClass={isRecording ? 'text-[#ff8589]' : undefined}
          source={programSource}
        />
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-well">
          <canvas
            ref={pgmCanvasRef}
            width={masterProfile.width}
            height={masterProfile.height}
            className={cn(
              'h-full w-full object-contain',
              isPipActive && (isDraggingPip ? 'cursor-grabbing' : 'cursor-grab')
            )}
            onPointerDown={(ev) => {
              if (!isPipActive) return;
              draggingPipRef.current = true;
              setIsDraggingPip(true);
              ev.currentTarget.setPointerCapture(ev.pointerId);
              updatePipFromPointer(ev);
            }}
            onPointerMove={(ev) => {
              if (!draggingPipRef.current || !isPipActive) return;
              updatePipFromPointer(ev);
            }}
            onPointerUp={(ev) => {
              if (!draggingPipRef.current) return;
              draggingPipRef.current = false;
              setIsDraggingPip(false);
              ev.currentTarget.releasePointerCapture(ev.pointerId);
            }}
          />
          {isPipActive && (
            <Badge variant="hud" className="pointer-events-none absolute bottom-2 left-2 gap-1">
              <Move className="h-3 w-3" />
              拖动画面调整小窗位置
            </Badge>
          )}
        </div>
      </Card>
    </section>
  );
};
