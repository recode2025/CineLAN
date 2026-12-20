import React from 'react';
import {
  AlertTriangle,
  Camera,
  Flashlight,
  FlipHorizontal2,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  AudioChannelState,
  BeautySettings,
  CameraDeviceInfo,
  CameraLens,
  CameraSettings,
  ColorProfile,
  MasterOutputProfile,
  VideoFitMode,
  VideoRotationDeg,
} from '@cinelan/protocol';
import { hasOrientationMismatch } from '@cinelan/image-engine';
import type { ActiveVideoFeed } from '../lib/localSources';
import { AudioMixerPanel } from './AudioMixerPanel';
import { PLATFORM_LABEL } from './MultiviewGrid';
import { Button } from './ui/button';
import { InlineToggle, Section, SliderField } from './ui/field';
import { ScrollArea } from './ui/scroll-area';
import { Segmented } from './ui/segmented';
import { Slider } from './ui/slider';
import { Switch } from './ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { cn } from '@/lib/utils';

interface CameraControlPanelProps {
  device: CameraDeviceInfo | null;
  activeFeed: ActiveVideoFeed | null;
  feeds: ActiveVideoFeed[];
  programId: string;
  masterProfile: MasterOutputProfile;
  audioChannels: Record<string, AudioChannelState>;
  masterGain: number;
  onUpdateSettings: (deviceId: string, patch: Partial<CameraSettings>) => void;
  onUpdateBeauty: (deviceId: string, patch: Partial<BeautySettings>) => void;
  onCapturePhoto: (deviceId: string) => void;
  onUpdateAudioChannel: (deviceId: string, patch: Partial<AudioChannelState>) => void;
  onChangeMasterGain: (gain: number) => void;
}

const LENSES: Array<{ id: CameraLens; label: string }> = [
  { id: 'ultra-wide', label: '0.5×' },
  { id: 'wide', label: '1×' },
  { id: 'telephoto', label: '3×' },
  { id: 'front', label: '前置' },
];

const FIT_MODES: Array<{ id: VideoFitMode; label: string }> = [
  { id: 'cover', label: '铺满' },
  { id: 'contain', label: '完整' },
  { id: 'blur-fill', label: '模糊背景' },
];

const COLOR_PROFILES: Array<{ id: ColorProfile; label: string }> = [
  { id: 'rec709', label: 'Rec.709' },
  { id: 'hdr10', label: 'HDR10' },
  { id: 'apple-log', label: 'Apple Log' },
];

const TIER_INFO: Record<CameraDeviceInfo['beautyTier'], { badge: string; desc: string }> = {
  T1_FLAGSHIP: {
    badge: 'T1 旗舰',
    desc: '算力充足：拍照全量美体，视频实时美白与轻度形变。',
  },
  T2_MAINSTREAM: {
    badge: 'T2 主流',
    desc: '拍照支持完整美白与瘦身；视频仅开启美白，避免发热。',
  },
  T3_LIGHT: {
    badge: 'T3 轻量',
    desc: '仅在拍照后或由电脑端处理美颜，优先保证推流延迟。',
  },
};

export const CameraControlPanel: React.FC<CameraControlPanelProps> = ({
  device,
  activeFeed,
  feeds,
  programId,
  masterProfile,
  audioChannels,
  masterGain,
  onUpdateSettings,
  onUpdateBeauty,
  onCapturePhoto,
  onUpdateAudioChannel,
  onChangeMasterGain,
}) => {
  if (!device) {
    return (
      <aside className="flex h-full flex-col items-center justify-center border-l border-line bg-panel p-6 text-center">
        <SlidersHorizontal className="mb-3 h-5 w-5 text-zinc-600" />
        <p className="text-[13px] font-medium text-zinc-300">未选择机位</p>
        <p className="mt-1 text-[12px] text-zinc-500">在监看墙中点击一个机位以调整参数</p>
      </aside>
    );
  }

  const { settings, capabilities, beauty } = device;
  const canLiveBodyWarp = device.beautyTier === 'T1_FLAGSHIP';
  const tierInfo = TIER_INFO[device.beautyTier];
  const manualExposureOff = settings.autoExposure || !capabilities.supportsManualExposure;

  const srcW = activeFeed?.videoEl?.videoWidth || activeFeed?.canvasEl?.width || 1280;
  const srcH = activeFeed?.videoEl?.videoHeight || activeFeed?.canvasEl?.height || 720;
  const orientationMismatch = hasOrientationMismatch(
    srcW,
    srcH,
    settings.rotation,
    masterProfile.orientation
  );

  const set = (patch: Partial<CameraSettings>) => onUpdateSettings(device.id, patch);
  const setBeauty = (patch: Partial<BeautySettings>) => onUpdateBeauty(device.id, patch);

  return (
    <aside className="flex h-full min-h-0 flex-col border-l border-line bg-panel">
      {/* Device header */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <div className="truncate text-[13px] font-semibold text-zinc-50">{device.name}</div>
          <div className="mt-0.5 truncate text-[11px] text-zinc-500">
            {device.model} · {PLATFORM_LABEL[device.platform] ?? device.platform} ·{' '}
            <span className="uppercase">{capabilities.hardwareLevel}</span>
          </div>
        </div>
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0"
          onClick={() => onCapturePhoto(device.id)}
          title="远程拍照并进入修图"
        >
          <Camera className="h-3.5 w-3.5" />
          拍照
        </Button>
      </div>

      <Tabs defaultValue="camera" className="flex min-h-0 flex-1 flex-col">
        <TabsList className="shrink-0">
          <TabsTrigger value="camera">相机</TabsTrigger>
          <TabsTrigger value="beauty">美颜</TabsTrigger>
          <TabsTrigger value="audio">音频</TabsTrigger>
        </TabsList>

        <ScrollArea className="min-h-0 flex-1">
          {/* CAMERA */}
          <TabsContent value="camera">
            <Section
              title="镜头"
              action={
                <Button
                  variant={settings.torch ? 'amber' : 'ghost'}
                  size="xs"
                  disabled={!capabilities.supportsTorch}
                  onClick={() => set({ torch: !settings.torch })}
                >
                  <Flashlight className="h-3 w-3" />
                  补光{settings.torch ? '开' : '关'}
                </Button>
              }
            >
              <Segmented
                value={settings.lens}
                onChange={(lens) => set({ lens })}
                options={LENSES.map((l) => ({
                  value: l.id,
                  label: l.label,
                  disabled: !capabilities.lenses.includes(l.id),
                }))}
              />
              <SliderField label="变焦" value={`${settings.zoom.toFixed(1)}×`}>
                <Slider
                  min={capabilities.zoomRange[0] * 10}
                  max={capabilities.zoomRange[1] * 10}
                  step={1}
                  value={[Math.round(settings.zoom * 10)]}
                  onValueChange={([v]) => set({ zoom: v / 10 })}
                />
              </SliderField>
            </Section>

            <Section
              title="曝光"
              action={
                <InlineToggle label="自动">
                  <Switch
                    checked={settings.autoExposure}
                    onCheckedChange={(checked) => set({ autoExposure: checked })}
                  />
                </InlineToggle>
              }
            >
              <SliderField label="ISO" value={settings.iso}>
                <Slider
                  min={capabilities.isoRange[0]}
                  max={capabilities.isoRange[1]}
                  step={25}
                  disabled={manualExposureOff}
                  value={[settings.iso]}
                  onValueChange={([v]) => set({ iso: v })}
                />
              </SliderField>
              <SliderField label="快门" value={`1/${settings.shutterDenominator}`}>
                <Slider
                  min={capabilities.shutterRange[0]}
                  max={Math.min(2000, capabilities.shutterRange[1])}
                  step={10}
                  disabled={manualExposureOff}
                  value={[settings.shutterDenominator]}
                  onValueChange={([v]) => set({ shutterDenominator: v })}
                />
              </SliderField>
            </Section>

            <Section title="对焦与白平衡">
              <SliderField
                label="对焦"
                value={settings.autoFocus ? 'AF' : `${Math.round(settings.focusDistance * 100)}%`}
                action={
                  <Switch
                    aria-label="自动对焦"
                    checked={settings.autoFocus}
                    onCheckedChange={(checked) => set({ autoFocus: checked })}
                  />
                }
              >
                <Slider
                  min={0}
                  max={100}
                  step={1}
                  disabled={settings.autoFocus || !capabilities.supportsManualFocus}
                  value={[Math.round(settings.focusDistance * 100)]}
                  onValueChange={([v]) => set({ focusDistance: v / 100 })}
                />
              </SliderField>
              <SliderField
                label="色温"
                value={settings.autoWhiteBalance ? 'AWB' : `${settings.whiteBalanceKelvin}K`}
                action={
                  <Switch
                    aria-label="自动白平衡"
                    checked={settings.autoWhiteBalance}
                    onCheckedChange={(checked) => set({ autoWhiteBalance: checked })}
                  />
                }
              >
                <Slider
                  min={2800}
                  max={7500}
                  step={100}
                  disabled={settings.autoWhiteBalance || !capabilities.supportsManualWhiteBalance}
                  value={[settings.whiteBalanceKelvin]}
                  onValueChange={([v]) => set({ whiteBalanceKelvin: v })}
                />
              </SliderField>
            </Section>

            <Section title="帧率与色彩">
              <Segmented
                value={settings.fps}
                onChange={(fps) => set({ fps })}
                itemClassName="font-mono"
                options={([24, 30, 60, 120] as const).map((fps) => {
                  const supported = capabilities.fpsOptions.includes(fps);
                  return {
                    value: fps,
                    label: fps,
                    disabled: !supported,
                    title: supported
                      ? `${fps} fps（建议快门 1/${fps * 2}）`
                      : '当前设备不支持该帧率',
                  };
                })}
              />
              <Segmented
                value={settings.colorProfile}
                onChange={(colorProfile) => set({ colorProfile })}
                options={COLOR_PROFILES.map((p) => ({
                  value: p.id,
                  label: p.label,
                  disabled: p.id === 'apple-log' && !capabilities.supportsAppleLog,
                }))}
              />
            </Section>

            <Section
              title="画幅与方向"
              action={
                <Button
                  variant={settings.mirrored ? 'amber' : 'ghost'}
                  size="xs"
                  onClick={() => set({ mirrored: !settings.mirrored })}
                >
                  <FlipHorizontal2 className="h-3 w-3" />
                  镜像
                </Button>
              }
            >
              {orientationMismatch && (
                <div className="flex items-start gap-2 rounded-md border border-signal/30 bg-signal/[0.08] px-2.5 py-2 text-[12px] leading-relaxed text-zinc-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-signal" />
                  <span>
                    画面方向与主输出（{masterProfile.orientation === 'landscape' ? '横屏' : '竖屏'}
                    ）不一致，建议旋转 90° 或使用模糊背景。
                  </span>
                </div>
              )}
              <Segmented
                value={settings.fitMode}
                onChange={(fitMode) => set({ fitMode })}
                options={FIT_MODES.map((m) => ({ value: m.id, label: m.label }))}
              />
              <Segmented
                value={settings.rotation}
                onChange={(rotation) => set({ rotation })}
                itemClassName="font-mono"
                options={([0, 90, 180, 270] as VideoRotationDeg[]).map((deg) => ({
                  value: deg,
                  label: `${deg}°`,
                }))}
              />
            </Section>
          </TabsContent>

          {/* BEAUTY */}
          <TabsContent value="beauty">
            <Section
              title="人像美化"
              action={
                <Switch
                  aria-label="人像美化总开关"
                  checked={beauty.enabled}
                  onCheckedChange={(checked) => setBeauty({ enabled: checked })}
                />
              }
            >
              <div className="flex items-start gap-2.5 rounded-md border border-line bg-well px-2.5 py-2">
                <span className="mt-px shrink-0 rounded-[3px] border border-line-strong px-1.5 font-mono text-[10px] leading-4 text-zinc-300">
                  {tierInfo.badge}
                </span>
                <p className="text-[12px] leading-relaxed text-zinc-400">{tierInfo.desc}</p>
              </div>
            </Section>

            <div className={cn('transition-opacity', !beauty.enabled && 'opacity-50')}>
              <Section title="皮肤">
                <SliderField label="美白" value={`${beauty.skinWhitening}%`}>
                  <Slider
                    min={0}
                    max={100}
                    value={[beauty.skinWhitening]}
                    onValueChange={([v]) => setBeauty({ enabled: true, skinWhitening: v })}
                  />
                </SliderField>
                <SliderField label="磨皮" value={`${beauty.skinSmoothing}%`}>
                  <Slider
                    min={0}
                    max={100}
                    value={[beauty.skinSmoothing]}
                    onValueChange={([v]) => setBeauty({ enabled: true, skinSmoothing: v })}
                  />
                </SliderField>
              </Section>

              <Section title="身形">
                <SliderField label="瘦身 / 收腰" value={`${beauty.bodySlim}%`}>
                  <Slider
                    min={0}
                    max={100}
                    value={[beauty.bodySlim]}
                    onValueChange={([v]) => setBeauty({ enabled: true, bodySlim: v })}
                  />
                </SliderField>
                <SliderField
                  label="瘦腿（同步拉长）"
                  value={`${beauty.legSlim}% / ${beauty.legLengthen}%`}
                >
                  <Slider
                    min={0}
                    max={100}
                    value={[beauty.legSlim]}
                    onValueChange={([v]) =>
                      setBeauty({ enabled: true, legSlim: v, legLengthen: Math.round(v * 0.7) })
                    }
                  />
                </SliderField>
              </Section>

              <Section title="应用范围">
                <label className="flex cursor-pointer items-center justify-between text-[12px] text-zinc-300">
                  静态拍照
                  <Switch
                    checked={beauty.applyToPhoto}
                    onCheckedChange={(checked) => setBeauty({ applyToPhoto: checked })}
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between text-[12px] text-zinc-300">
                  实时视频
                  <Switch
                    disabled={!canLiveBodyWarp && device.beautyTier === 'T3_LIGHT'}
                    checked={beauty.applyToVideo}
                    onCheckedChange={(checked) => setBeauty({ applyToVideo: checked })}
                  />
                </label>
              </Section>
            </div>
          </TabsContent>

          {/* AUDIO (AFV) */}
          <TabsContent value="audio">
            <AudioMixerPanel
              feeds={feeds}
              programId={programId}
              channels={audioChannels}
              masterGain={masterGain}
              onUpdateChannel={onUpdateAudioChannel}
              onChangeMasterGain={onChangeMasterGain}
            />
          </TabsContent>
        </ScrollArea>
      </Tabs>
    </aside>
  );
};
