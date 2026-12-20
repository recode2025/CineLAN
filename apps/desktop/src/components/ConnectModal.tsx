import React, { useEffect, useState } from 'react';
import { Check, Copy, ShieldCheck, Smartphone } from 'lucide-react';
import type { DesktopSystemInfo } from '../types/global';
import { Button } from './ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';

interface ConnectModalProps {
  open: boolean;
  systemInfo: DesktopSystemInfo;
  onClose: () => void;
}

export const ConnectModal: React.FC<ConnectModalProps> = ({ open, systemInfo, onClose }) => {
  const initialIp = systemInfo.endpoints[0]?.address ?? '127.0.0.1';
  const [selectedIp, setSelectedIp] = useState(initialIp);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [qrState, setQrState] = useState({
    wsUrl: `ws://${initialIp}:${systemInfo.wsPort}/ws`,
    webCamUrl: systemInfo.webCamUrl,
    caCertUrl: systemInfo.caCertUrl,
    nativeQrDataUrl: systemInfo.nativeQrDataUrl,
    webQrDataUrl: systemInfo.webQrDataUrl,
  });

  useEffect(() => {
    if (!open) return;
    if (selectedIp === initialIp) {
      setQrState({
        wsUrl: `ws://${initialIp}:${systemInfo.wsPort}/ws`,
        webCamUrl: systemInfo.webCamUrl,
        caCertUrl: systemInfo.caCertUrl,
        nativeQrDataUrl: systemInfo.nativeQrDataUrl,
        webQrDataUrl: systemInfo.webQrDataUrl,
      });
      return;
    }
    void window.cinelan?.getQrForIp(selectedIp).then((next) => {
      if (next) setQrState(next);
    });
  }, [open, selectedIp, initialIp, systemInfo]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            接入机位
          </DialogTitle>
          <DialogDescription>
            手机与电脑连接同一 Wi-Fi 或手机热点后扫码加入，全程不经过外网。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 p-5">
          {/* Adapter Selector + Token */}
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[12px] text-zinc-400">网卡</span>
            <div className="min-w-[240px] flex-1">
              <Select value={selectedIp} onValueChange={setSelectedIp}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {systemInfo.endpoints.map((ep) => (
                    <SelectItem
                      key={`${ep.interfaceName}-${ep.address}`}
                      value={ep.address}
                    >
                      {ep.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex h-8 items-center gap-2 rounded-md border border-line-strong bg-well px-2.5 font-mono text-[12px]">
              <span className="text-zinc-500">配对码</span>
              <span className="font-semibold text-zinc-100">{systemInfo.token}</span>
            </div>
          </div>

          {/* QR Cards */}
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div className="flex flex-col items-center gap-3 rounded-md border border-line bg-well p-4 text-center">
              <div className="flex items-center gap-1.5 text-[13px] font-medium text-zinc-100">
                <Smartphone className="h-3.5 w-3.5 text-zinc-500" />
                CineLAN App（推荐）
              </div>
              <p className="text-[12px] leading-relaxed text-zinc-500">
                自动发现或扫码直连，无需证书，支持完整手动相机控制与本地 ISO 录制。
              </p>
              <div className="rounded-[4px] bg-white p-2">
                <img
                  src={qrState.nativeQrDataUrl}
                  alt="CineLAN Native App QR"
                  className="h-44 w-44 rounded-sm"
                />
              </div>
              <div className="flex w-full items-center gap-1.5 rounded-[5px] border border-line-strong bg-panel py-1 pl-2.5 pr-1">
                <code className="flex-1 truncate text-left font-mono text-[11px] text-zinc-200">
                  {qrState.wsUrl}
                </code>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => void copyText('ws', qrState.wsUrl)}
                >
                  {copiedKey === 'ws' ? (
                    <Check className="h-3 w-3 text-tally-pvw" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </Button>
              </div>
            </div>

            <div className="flex flex-col items-center gap-3 rounded-md border border-line bg-well p-4 text-center">
              <div className="flex items-center gap-1.5 text-[13px] font-medium text-zinc-100">
                <ShieldCheck className="h-3.5 w-3.5 text-zinc-500" />
                手机浏览器（免安装）
              </div>
              <p className="text-[12px] leading-relaxed text-zinc-500">
                通过本机 HTTPS 证书开启浏览器摄像头权限；首次使用可安装证书以消除安全警告。
              </p>
              <div className="rounded-[4px] bg-white p-2">
                <img
                  src={qrState.webQrDataUrl}
                  alt="Mobile Browser Camera QR"
                  className="h-44 w-44 rounded-sm"
                />
              </div>
              <div className="flex w-full items-center gap-1.5 rounded-[5px] border border-line-strong bg-panel py-1 pl-2.5 pr-1">
                <code className="flex-1 truncate text-left font-mono text-[11px] text-zinc-200">
                  {qrState.webCamUrl}
                </code>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => void copyText('web', qrState.webCamUrl)}
                >
                  {copiedKey === 'web' ? (
                    <Check className="h-3 w-3 text-tally-pvw" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </Button>
              </div>
            </div>
          </div>

          {/* 1-Time Root CA Trust Strip */}
          <div className="flex flex-col gap-3 rounded-md border border-line p-3 text-[12px] text-zinc-500 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5 leading-relaxed">
              <div className="font-medium text-zinc-200">消除浏览器「不安全」提示</div>
              <div>
                iPhone：打开证书链接安装描述文件，再到 设置 › 通用 › 关于本机 › 证书信任设置 中开启；Android：在安全设置中安装 CA 证书。
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <code className="rounded-[4px] border border-line-strong bg-well px-2 py-1 font-mono text-[11px] text-zinc-300">
                {qrState.caCertUrl}
              </code>
              <Button
                variant="secondary"
                size="xs"
                onClick={() => void copyText('ca', qrState.caCertUrl)}
              >
                {copiedKey === 'ca' ? '已复制' : '复制链接'}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
