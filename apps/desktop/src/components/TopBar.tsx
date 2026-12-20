import React from 'react';
import { Camera, FolderOpen, Monitor, QrCode, RefreshCw } from 'lucide-react';
import {
  MASTER_OUTPUT_PROFILES,
  formatSmpteTimecode,
  type MasterOutputProfile,
  type MasterOutputProfileId,
  type RecordingMode,
} from '@cinelan/protocol';
import type { DesktopSystemInfo } from '../types/global';
import { Button } from './ui/button';
import { Segmented } from './ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { Separator } from './ui/separator';
import { cn } from '@/lib/utils';

interface TopBarProps {
  systemInfo: DesktopSystemInfo | null;
  recordingMode: RecordingMode;
  masterProfile: MasterOutputProfile;
  isRecording: boolean;
  recordingElapsedMs: number;
  connectedRemoteCount: number;
  onChangeMode: (mode: RecordingMode) => void;
  onChangeProfile: (profileId: MasterOutputProfileId) => void;
  onSyncAllCameras: () => void;
  onToggleRecord: () => void;
  onOpenConnect: () => void;
  onAddWebcam: () => void;
  onAddScreen: () => void;
  onOpenRecordings: () => void;
}

const MODE_OPTIONS: Array<{ value: RecordingMode; label: string; title: string }> = [
  { value: 'switch-pgm', label: '切换录制', title: '导播切换输出单路成片，并导出 EDL 切点' },
  { value: 'multi-iso', label: '多机同录', title: '所有机位同步开录，各自保存独立文件' },
  { value: 'multiview-composite', label: '画中画 / 分屏', title: '多机位合成为单个画面录制' },
];

export const TopBar: React.FC<TopBarProps> = ({
  systemInfo,
  recordingMode,
  masterProfile,
  isRecording,
  recordingElapsedMs,
  connectedRemoteCount,
  onChangeMode,
  onChangeProfile,
  onSyncAllCameras,
  onToggleRecord,
  onOpenConnect,
  onAddWebcam,
  onAddScreen,
  onOpenRecordings,
}) => {
  const primaryIp = systemInfo?.endpoints[0]?.address ?? '127.0.0.1';
  const isMac = !systemInfo || systemInfo.platform === 'darwin';

  return (
    <header
      className={cn(
        'app-drag flex h-12 shrink-0 items-center justify-between gap-4 border-b border-line bg-chrome px-3',
        isMac && 'pl-[84px]'
      )}
    >
      {/* Left: wordmark + LAN pairing */}
      <div className="app-no-drag flex min-w-0 items-center gap-3">
        <div className="flex items-baseline gap-1.5 pr-1">
          <span className="text-[14px] font-semibold tracking-[-0.01em] text-zinc-50">CineLAN</span>
          <span className="text-[12px] text-subtle">Studio</span>
        </div>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="secondary" size="sm" onClick={onOpenConnect} className="gap-2 pl-2 pr-2.5">
              <QrCode className="h-3.5 w-3.5 text-zinc-500" />
              <span className="font-mono text-[11px] text-zinc-200">{primaryIp}</span>
              <span className="h-3 w-px bg-line-strong" />
              <span className="text-[11px] text-zinc-400">
                <span
                  className={cn(
                    'font-mono tabular',
                    connectedRemoteCount > 0 ? 'text-tally-pvw' : 'text-zinc-500'
                  )}
                >
                  {connectedRemoteCount}
                </span>{' '}
                台已连接
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>扫码接入手机机位（局域网 / 热点）</TooltipContent>
        </Tooltip>
      </div>

      {/* Center: output format, sync, recording mode */}
      <div className="app-no-drag flex items-center gap-2">
        <Select
          value={masterProfile.id}
          disabled={isRecording}
          onValueChange={(val) => onChangeProfile(val as MasterOutputProfileId)}
        >
          <SelectTrigger className="h-8 w-[176px] font-mono text-[11px]" title={masterProfile.label}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MASTER_OUTPUT_PROFILES.map((p) => (
              <SelectItem key={p.id} value={p.id} className="font-mono text-[11px]">
                {p.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="secondary"
              size="icon"
              disabled={isRecording}
              onClick={onSyncAllCameras}
              aria-label="同步所有机位参数"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            同步所有机位：{masterProfile.fps}fps · 1/{masterProfile.recommendedShutterDenominator}s 快门 ·
            白平衡 · Rec.709
          </TooltipContent>
        </Tooltip>

        <Separator orientation="vertical" className="mx-1 h-5" />

        <Segmented
          fill={false}
          value={recordingMode}
          disabled={isRecording}
          onChange={onChangeMode}
          options={MODE_OPTIONS}
          className="h-8 items-stretch"
          itemClassName="h-auto px-3"
        />
      </div>

      {/* Right: sources, timecode, record */}
      <div className="app-no-drag flex items-center gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="sm" onClick={onAddWebcam}>
              <Camera className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">本机镜头</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>添加本机摄像头机位</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="sm" onClick={onAddScreen}>
              <Monitor className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">屏幕</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>添加屏幕 / 窗口捕获</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="sm" onClick={onOpenRecordings}>
              <FolderOpen className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">素材</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>打开录像输出目录</TooltipContent>
        </Tooltip>

        <Separator orientation="vertical" className="mx-2 h-5" />

        {/* Timecode + record key form one hardware block */}
        <div
          className={cn(
            'flex h-8 items-stretch overflow-hidden rounded-md border',
            isRecording ? 'border-tally-pgm/60' : 'border-line-strong'
          )}
        >
          <div
            className={cn(
              'flex min-w-[112px] items-center justify-center bg-well px-3 font-mono text-[13px] font-medium tabular tracking-[0.02em]',
              isRecording ? 'text-[#ff8589]' : 'text-zinc-300'
            )}
          >
            {formatSmpteTimecode(recordingElapsedMs, masterProfile.fps)}
          </div>
          <button
            type="button"
            onClick={onToggleRecord}
            className={cn(
              'flex min-w-[84px] cursor-pointer items-center justify-center gap-2 border-l px-3 text-[12px] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
              isRecording
                ? 'border-transparent bg-tally-pgm text-white hover:bg-[#ec5d61]'
                : 'border-line-strong bg-raised text-zinc-100 hover:bg-raised-hover'
            )}
          >
            {isRecording ? (
              <>
                <span className="h-2.5 w-2.5 rounded-[2px] bg-white" />
                停止
              </>
            ) : (
              <>
                <span className="h-2.5 w-2.5 rounded-full bg-tally-pgm" />
                录制
              </>
            )}
          </button>
        </div>
      </div>
    </header>
  );
};
