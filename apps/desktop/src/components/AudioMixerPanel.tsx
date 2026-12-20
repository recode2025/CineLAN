import React from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import type { AudioChannelState } from '@cinelan/protocol';
import type { ActiveVideoFeed } from '../lib/localSources';
import { Button } from './ui/button';
import { Section } from './ui/field';
import { Slider } from './ui/slider';
import { Switch } from './ui/switch';
import { cn } from '@/lib/utils';

interface AudioMixerPanelProps {
  feeds: ActiveVideoFeed[];
  programId: string;
  channels: Record<string, AudioChannelState>;
  masterGain: number;
  onUpdateChannel: (deviceId: string, patch: Partial<AudioChannelState>) => void;
  onChangeMasterGain: (gain: number) => void;
}

function dbToPercent(db: number): number {
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

/** Segmented LED-style meter: green → amber → red, like a hardware desk. */
const LevelMeter: React.FC<{ percent: number }> = ({ percent }) => {
  const SEGMENTS = 24;
  const lit = Math.round((percent / 100) * SEGMENTS);
  return (
    <div className="flex h-1.5 w-full gap-[2px]">
      {Array.from({ length: SEGMENTS }, (_, i) => {
        const on = i < lit;
        const zone = i >= SEGMENTS - 3 ? 'red' : i >= SEGMENTS - 8 ? 'amber' : 'green';
        return (
          <span
            key={i}
            className={cn(
              'flex-1 rounded-[1px]',
              !on && 'bg-white/[0.06]',
              on && zone === 'green' && 'bg-tally-pvw',
              on && zone === 'amber' && 'bg-signal',
              on && zone === 'red' && 'bg-tally-pgm'
            )}
          />
        );
      })}
    </div>
  );
};

export const AudioMixerPanel: React.FC<AudioMixerPanelProps> = ({
  feeds,
  programId,
  channels,
  masterGain,
  onUpdateChannel,
  onChangeMasterGain,
}) => {
  return (
    <div>
      <Section
        title="主输出"
        action={
          <span className="font-mono text-[12px] tabular text-zinc-100">
            {Math.round(masterGain * 100)}%
          </span>
        }
      >
        <Slider
          min={0}
          max={150}
          step={1}
          value={[Math.round(masterGain * 100)]}
          onValueChange={([v]) => onChangeMasterGain(v / 100)}
        />
        <div className="relative h-3 font-mono text-[10px] text-zinc-500">
          <span className="absolute left-0">0</span>
          <span className="absolute left-[66.667%] -translate-x-1/2">100</span>
          <span className="absolute right-0">150</span>
        </div>
      </Section>

      <Section
        title="机位音轨"
        action={<span className="text-[11px] text-zinc-500">AFV：音频跟随切换</span>}
      >
        <div className="space-y-2">
          {feeds.map((feed) => {
            const id = feed.device.id;
            const st: AudioChannelState = channels[id] ?? {
              deviceId: id,
              gain: 1,
              muted: false,
              afv: true,
              levelDb: feed.device.telemetry.audioLevelDb ?? -42,
            };
            const isPgm = id === programId;
            const isLive = !st.muted && (!st.afv || isPgm);
            const meterPct = isLive ? dbToPercent(st.levelDb) : 0;

            return (
              <div key={id} className="space-y-2.5 rounded-md border border-line bg-well p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={cn(
                        'tally-tag',
                        st.muted
                          ? 'bg-tally-pgm/15 text-[#ff8589]'
                          : isLive
                            ? 'bg-white/[0.1] text-zinc-100'
                            : 'bg-white/[0.05] text-zinc-500'
                      )}
                    >
                      {st.muted ? 'MUTE' : isLive ? 'LIVE' : 'OFF'}
                    </span>
                    <span className="truncate text-[12px] font-medium text-zinc-200">
                      {feed.device.name}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-500">
                      AFV
                      <Switch
                        checked={st.afv}
                        onCheckedChange={(checked) => onUpdateChannel(id, { afv: checked })}
                      />
                    </label>
                    <Button
                      variant={st.muted ? 'pgm' : 'ghost'}
                      size="icon-xs"
                      onClick={() => onUpdateChannel(id, { muted: !st.muted })}
                      title={st.muted ? '取消静音' : '静音'}
                      aria-label={st.muted ? '取消静音' : '静音'}
                    >
                      {st.muted ? (
                        <VolumeX className="h-3.5 w-3.5" />
                      ) : (
                        <Volume2 className="h-3.5 w-3.5" />
                      )}
                    </Button>
                  </div>
                </div>

                <LevelMeter percent={meterPct} />

                <div className="flex items-center gap-3">
                  <Slider
                    className="flex-1"
                    min={0}
                    max={150}
                    step={1}
                    disabled={st.muted}
                    value={[Math.round(st.gain * 100)]}
                    onValueChange={([v]) => onUpdateChannel(id, { gain: v / 100 })}
                  />
                  <span className="w-10 text-right font-mono text-[11px] tabular text-zinc-400">
                    {Math.round(st.gain * 100)}%
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        <p className="text-[12px] leading-relaxed text-zinc-500">
          开启 AFV 后，切换机位时自动淡入主输出机位的音频，并压低其他机位。
        </p>
      </Section>
    </div>
  );
};
