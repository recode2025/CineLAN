import React, { useEffect, useRef, useState } from 'react';
import { Download, Eye, RotateCcw, Scan } from 'lucide-react';
import { DEFAULT_BEAUTY_SETTINGS, type BeautySettings } from '@cinelan/protocol';
import {
  createDefaultPortraitLandmarks,
  processPortraitPhoto,
  type BodyLandmarks,
} from '@cinelan/image-engine';
import { detectPortraitBodyLandmarks } from '../lib/poseDetector';
import type { ReceivedPhotoEvent } from '../types/global';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Section, SliderField } from './ui/field';
import { Slider } from './ui/slider';

interface PhotoBeautyModalProps {
  photo: ReceivedPhotoEvent;
  initialBeauty?: BeautySettings;
  onClose: () => void;
  onSaved: (filePath: string) => void;
}

export const PhotoBeautyModal: React.FC<PhotoBeautyModalProps> = ({
  photo,
  initialBeauty,
  onClose,
  onSaved,
}) => {
  const [beauty, setBeauty] = useState<BeautySettings>({
    ...(initialBeauty ?? DEFAULT_BEAUTY_SETTINGS),
    enabled: true,
    skinWhitening: initialBeauty?.skinWhitening ?? 42,
    skinSmoothing: initialBeauty?.skinSmoothing ?? 35,
    bodySlim: initialBeauty?.bodySlim ?? 25,
    legSlim: initialBeauty?.legSlim ?? 25,
    legLengthen: initialBeauty?.legLengthen ?? 20,
  });
  const [landmarks, setLandmarks] = useState<BodyLandmarks>(createDefaultPortraitLandmarks);
  const [poseStatus, setPoseStatus] = useState<string>('当前使用默认人像锚点，可点击识别骨骼');
  const [detectingPose, setDetectingPose] = useState(false);
  const [showGuides, setShowGuides] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [renderMs, setRenderMs] = useState(0);
  const [saving, setSaving] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sourceImageDataRef = useRef<ImageData | null>(null);
  const fullImageDataRef = useRef<ImageData | null>(null);
  const pendingRafRef = useRef<number | null>(null);

  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      // Full-res buffer for export (max 1600px)
      const fullScale = Math.min(1, 1600 / Math.max(img.width, img.height));
      const fw = Math.max(1, Math.round(img.width * fullScale));
      const fh = Math.max(1, Math.round(img.height * fullScale));
      const fullOff = document.createElement('canvas');
      fullOff.width = fw;
      fullOff.height = fh;
      const fctx = fullOff.getContext('2d')!;
      fctx.drawImage(img, 0, 0, fw, fh);
      fullImageDataRef.current = fctx.getImageData(0, 0, fw, fh);

      // Fast interactive preview buffer (max 760px -> ~4x faster real-time slider dragging)
      const previewScale = Math.min(1, 760 / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * previewScale));
      const h = Math.max(1, Math.round(img.height * previewScale));

      const off = document.createElement('canvas');
      off.width = w;
      off.height = h;
      const ctx = off.getContext('2d')!;
      ctx.drawImage(img, 0, 0, w, h);
      sourceCanvasRef.current = off;
      sourceImageDataRef.current = ctx.getImageData(0, 0, w, h);

      if (canvasRef.current) {
        canvasRef.current.width = w;
        canvasRef.current.height = h;
      }
      renderProcessed();
    };
    img.src = photo.dataUrl;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo.dataUrl]);

  const drawLandmarkGuides = (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const lines: Array<{ y: number; color: string; label: string }> = [
      { y: landmarks.waistY * h, color: '#38bdf8', label: 'WAIST 腰' },
      { y: landmarks.hipY * h, color: '#f59e0b', label: 'HIP 髋' },
      { y: landmarks.kneeY * h, color: '#10b981', label: 'KNEE 膝' },
      { y: landmarks.ankleY * h, color: '#f43f5e', label: 'ANKLE 踝' },
    ];
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.5;
    for (const ln of lines) {
      ctx.strokeStyle = ln.color;
      ctx.beginPath();
      ctx.moveTo(0, ln.y);
      ctx.lineTo(w, ln.y);
      ctx.stroke();
      ctx.fillStyle = ln.color;
      ctx.font = '600 12px ui-monospace, monospace';
      ctx.fillText(ln.label, 12, Math.max(14, ln.y - 5));
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.beginPath();
    ctx.moveTo(landmarks.centerX * w, 0);
    ctx.lineTo(landmarks.centerX * w, h);
    ctx.stroke();
    ctx.restore();
  };

  const renderProcessed = () => {
    const src = sourceImageDataRef.current;
    const canvas = canvasRef.current;
    if (!src || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (showOriginal) {
      ctx.putImageData(src, 0, 0);
    } else {
      const t0 = performance.now();
      const processed = processPortraitPhoto(
        { width: src.width, height: src.height, data: src.data },
        beauty,
        landmarks
      );
      const t1 = performance.now();
      setRenderMs(t1 - t0);

      const outImgData = new ImageData(
        new Uint8ClampedArray(processed.data),
        processed.width,
        processed.height
      );
      ctx.putImageData(outImgData, 0, 0);
    }

    if (showGuides) {
      drawLandmarkGuides(ctx, src.width, src.height);
    }
  };

  useEffect(() => {
    if (pendingRafRef.current !== null) {
      cancelAnimationFrame(pendingRafRef.current);
    }
    pendingRafRef.current = requestAnimationFrame(() => {
      pendingRafRef.current = null;
      renderProcessed();
    });
    return () => {
      if (pendingRafRef.current !== null) {
        cancelAnimationFrame(pendingRafRef.current);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beauty, landmarks, showGuides, showOriginal]);

  const handleAutoPose = async () => {
    if (!sourceCanvasRef.current) return;
    setDetectingPose(true);
    setPoseStatus('正在调用 MediaPipe Pose 检测 33 点骨骼…');
    try {
      const res = await detectPortraitBodyLandmarks(sourceCanvasRef.current);
      setLandmarks(res.landmarks);
      setPoseStatus(res.message);
      setShowGuides(true);
    } finally {
      setDetectingPose(false);
    }
  };

  const handleSave = async () => {
    const fullSrc = fullImageDataRef.current ?? sourceImageDataRef.current;
    if (!fullSrc) return;
    setSaving(true);
    try {
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = fullSrc.width;
      exportCanvas.height = fullSrc.height;
      const clean = processPortraitPhoto(
        { width: fullSrc.width, height: fullSrc.height, data: fullSrc.data },
        beauty,
        landmarks
      );
      exportCanvas
        .getContext('2d')!
        .putImageData(
          new ImageData(new Uint8ClampedArray(clean.data), clean.width, clean.height),
          0,
          0
        );
      const dataUrl = exportCanvas.toDataURL('image/png');
      const res = await window.cinelan?.savePhoto({
        fileName: `BEAUTY_${photo.deviceId}_${Date.now()}.png`,
        dataUrl,
      });
      if (res?.filePath) {
        onSaved(res.filePath);
      }
    } finally {
      setSaving(false);
    }
  };

  const sliders: Array<{
    key: 'skinWhitening' | 'skinSmoothing' | 'warmth' | 'bodySlim' | 'legSlim' | 'legLengthen';
    label: string;
    min: number;
    max: number;
    unit: string;
  }> = [
    { key: 'skinWhitening', label: '美白', min: 0, max: 100, unit: '%' },
    { key: 'skinSmoothing', label: '磨皮', min: 0, max: 100, unit: '%' },
    { key: 'warmth', label: '冷暖', min: -40, max: 40, unit: '' },
  ];
  const bodySliders: typeof sliders = [
    { key: 'bodySlim', label: '瘦身 / 收腰', min: 0, max: 100, unit: '%' },
    { key: 'legSlim', label: '瘦腿', min: 0, max: 100, unit: '%' },
    { key: 'legLengthen', label: '拉长腿部', min: 0, max: 100, unit: '%' },
  ];

  const renderSlider = (s: (typeof sliders)[number]) => (
    <SliderField key={s.key} label={s.label} value={`${beauty[s.key]}${s.unit}`}>
      <Slider
        min={s.min}
        max={s.max}
        value={[beauty[s.key]]}
        onValueChange={([v]) => setBeauty({ ...beauty, [s.key]: v })}
      />
    </SliderField>
  );

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>修图 · {photo.deviceName}</DialogTitle>
          <DialogDescription>
            肤色美白与磨皮，配合骨骼识别自动定位瘦身 / 瘦腿区域。
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 grid-cols-1 md:grid-cols-[1fr_300px]">
          {/* Preview stage */}
          <div className="relative flex min-h-[400px] items-center justify-center overflow-hidden bg-well p-4">
            <canvas ref={canvasRef} className="max-h-[540px] max-w-full object-contain" />
            <Badge variant="hud" className="absolute bottom-3 left-3 font-mono tabular">
              {showOriginal ? '原图' : `${renderMs.toFixed(1)} ms`}
            </Badge>
          </div>

          {/* Adjustments */}
          <div className="flex min-h-0 flex-col border-l border-line">
            <div className="min-h-0 flex-1 overflow-y-auto">
              <Section
                title="骨骼定位"
                action={
                  <Button
                    variant={showGuides ? 'amber' : 'ghost'}
                    size="xs"
                    onClick={() => setShowGuides((g) => !g)}
                  >
                    标线
                  </Button>
                }
              >
                <Button
                  variant="secondary"
                  size="sm"
                  className="w-full"
                  disabled={detectingPose}
                  onClick={() => void handleAutoPose()}
                >
                  <Scan className="h-3.5 w-3.5" />
                  {detectingPose ? '识别中…' : '自动识别人体'}
                </Button>
                <p className="text-[11px] leading-relaxed text-zinc-500">{poseStatus}</p>
              </Section>

              <Section title="皮肤">{sliders.map(renderSlider)}</Section>
              <Section title="身形">{bodySliders.map(renderSlider)}</Section>
            </div>

            <div className="flex shrink-0 flex-col gap-2 border-t border-line p-4">
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  className="flex-1"
                  onMouseDown={() => setShowOriginal(true)}
                  onMouseUp={() => setShowOriginal(false)}
                  onMouseLeave={() => setShowOriginal(false)}
                >
                  <Eye className="h-3.5 w-3.5" />
                  按住看原图
                </Button>
                <Button
                  variant="secondary"
                  size="icon"
                  title="重置参数"
                  aria-label="重置参数"
                  onClick={() =>
                    setBeauty({
                      ...DEFAULT_BEAUTY_SETTINGS,
                      enabled: true,
                      skinWhitening: 0,
                      skinSmoothing: 0,
                      bodySlim: 0,
                      legSlim: 0,
                      legLengthen: 0,
                    })
                  }
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </Button>
              </div>

              <Button
                variant="default"
                className="w-full"
                disabled={saving}
                onClick={handleSave}
              >
                <Download className="h-3.5 w-3.5" />
                {saving ? '保存中…' : '导出 PNG'}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
