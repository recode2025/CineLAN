import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, desktopCapturer, ipcMain, shell } from 'electron';
import QRCode from 'qrcode';
import {
  evaluateBeautyTier,
  type CineMessage,
  type RecordingMode,
  type SwitchSessionExport,
} from '@cinelan/protocol';
import { LanDiscoveryService, listLocalNetworkEndpoints } from './discovery.js';
import { DesktopRecorderManager } from './recorder.js';
import { CineLanSignalingServer } from './signalingServer.js';

const IS_SMOKE_TEST = process.argv.includes('--smoke-test');

let mainWindow: BrowserWindow | null = null;
let signaling: CineLanSignalingServer | null = null;
let discovery: LanDiscoveryService | null = null;
let recorder: DesktopRecorderManager | null = null;

function getMediaBaseDir(): string {
  try {
    return path.join(app.getPath('videos'), 'CineLAN');
  } catch {
    return path.join(os.homedir(), 'Movies', 'CineLAN');
  }
}

function sendToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

async function createWindow(): Promise<void> {
  const iconPath = path.join(__dirname, '../build/icon.png');
  if (process.platform === 'darwin' && app.dock) {
    try {
      app.dock.setIcon(iconPath);
    } catch {
      // ignore icon load failure in headless env
    }
  }

  mainWindow = new BrowserWindow({
    width: 1520,
    height: 940,
    minWidth: 1180,
    minHeight: 740,
    backgroundColor: '#090b0f',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    // Vertically center the traffic lights inside the 48px (h-12) TopBar.
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 16, y: 17 } } : {}),
    title: 'CineLAN Director Console',
    icon: iconPath,
    show: !IS_SMOKE_TEST,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    await mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function bootstrapServices(): Promise<void> {
  const baseDir = getMediaBaseDir();
  recorder = new DesktopRecorderManager(baseDir);
  discovery = new LanDiscoveryService();

  const directorName = `CineLAN-${os.hostname().replace(/\.local$/, '')}`;
  signaling = new CineLanSignalingServer({
    directorName,
    wsPort: 9876,
    httpsPort: 9877,
    photoDir: recorder.photoDir,
    isoDir: path.join(recorder.outputDir, 'Mobile_ISO'),
    certDir: path.join(app.getPath('userData'), 'certs'),
    events: {
      onDevicesChanged: (devices) => sendToRenderer('cinelan:devices', devices),
      onSignalForDirector: (msg) => sendToRenderer('cinelan:signal', msg),
      onPhotoReceived: (photo) => sendToRenderer('cinelan:photo-received', photo),
      onIsoUploaded: (info) => sendToRenderer('cinelan:iso-uploaded', info),
    },
  });

  const serverInfo = await signaling.start();
  discovery.start({
    directorId: signaling.directorId,
    directorName,
    wsPort: serverInfo.wsPort,
    httpsPort: serverInfo.httpsPort ?? undefined,
    token: serverInfo.token,
  });

  console.log(
    `[CineLAN] Director signaling ready on ws://0.0.0.0:${serverInfo.wsPort}` +
      (serverInfo.httpsPort ? ` & https://0.0.0.0:${serverInfo.httpsPort}` : '') +
      ` | FFmpeg: ${recorder.ffmpegInfo.preferredH264Encoder}`
  );
}

function registerIpcHandlers(): void {
  ipcMain.handle('cinelan:get-system-info', async () => {
    const endpoints = listLocalNetworkEndpoints();
    const primaryIp = endpoints[0]?.address ?? '127.0.0.1';
    const wsPort = signaling?.wsPort ?? 9876;
    const httpsPort = signaling?.httpsEnabled ? signaling.httpsPort : null;
    const token = signaling?.token ?? '';

    const webCamUrl = httpsPort
      ? `https://${primaryIp}:${httpsPort}/cam`
      : `http://${primaryIp}:${wsPort}/cam`;
    const caCertUrl = `http://${primaryIp}:${wsPort}/ca.crt`;

    const nativeConnectPayload = JSON.stringify({
      app: 'CineLAN',
      wsUrl: `ws://${primaryIp}:${wsPort}/ws`,
      httpUrl: `http://${primaryIp}:${wsPort}`,
      httpsUrl: httpsPort ? `https://${primaryIp}:${httpsPort}/cam` : null,
      caCertUrl,
      token,
    });

    const [nativeQrDataUrl, webQrDataUrl] = await Promise.all([
      QRCode.toDataURL(nativeConnectPayload, { width: 220, margin: 1 }),
      QRCode.toDataURL(webCamUrl, { width: 220, margin: 1 }),
    ]);

    const beautyTier = evaluateBeautyTier({
      platform: process.platform === 'darwin' ? 'macos' : 'windows',
      cpuCores: os.cpus().length,
      memoryGB: Math.round(os.totalmem() / 1024 ** 3),
      hasDedicatedNpuOrAppleSilicon: process.platform === 'darwin' && process.arch === 'arm64',
      hasHardwareGpu: true,
      thermalState: 'nominal',
    });

    return {
      directorId: signaling?.directorId ?? 'director-local',
      platform: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
      endpoints,
      wsPort,
      httpsPort,
      token,
      webCamUrl,
      caCertUrl,
      nativeQrDataUrl,
      webQrDataUrl,
      recordingsDir: recorder?.outputDir ?? '',
      photosDir: recorder?.photoDir ?? '',
      ffmpeg: recorder?.ffmpegInfo,
      beautyTier,
    };
  });

  ipcMain.handle('cinelan:get-qr-for-ip', async (_event, ip: string) => {
    const wsPort = signaling?.wsPort ?? 9876;
    const httpsPort = signaling?.httpsEnabled ? signaling.httpsPort : null;
    const token = signaling?.token ?? '';
    const caCertUrl = `http://${ip}:${wsPort}/ca.crt`;
    const webCamUrl = httpsPort
      ? `https://${ip}:${httpsPort}/cam`
      : `http://${ip}:${wsPort}/cam`;
    const nativePayload = JSON.stringify({
      app: 'CineLAN',
      wsUrl: `ws://${ip}:${wsPort}/ws`,
      httpUrl: `http://${ip}:${wsPort}`,
      httpsUrl: httpsPort ? `https://${ip}:${httpsPort}/cam` : null,
      caCertUrl,
      token,
    });
    const [nativeQrDataUrl, webQrDataUrl] = await Promise.all([
      QRCode.toDataURL(nativePayload, { width: 220, margin: 1 }),
      QRCode.toDataURL(webCamUrl, { width: 220, margin: 1 }),
    ]);
    return {
      wsUrl: `ws://${ip}:${wsPort}/ws`,
      webCamUrl,
      caCertUrl,
      nativeQrDataUrl,
      webQrDataUrl,
    };
  });

  ipcMain.handle('cinelan:list-devices', () => signaling?.listDevices() ?? []);

  ipcMain.handle('cinelan:send-to-device', (_event, deviceId: string, msg: CineMessage) => {
    return signaling?.sendToDevice(deviceId, msg) ?? false;
  });

  ipcMain.handle('cinelan:broadcast', (_event, msg: CineMessage) => {
    signaling?.broadcast(msg);
    return true;
  });

  ipcMain.handle('cinelan:broadcast-directors', (_event, msg: CineMessage) => {
    signaling?.broadcastToRole('director', msg);
    return true;
  });

  ipcMain.handle('cinelan:list-screen-sources', async () => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 320, height: 180 },
      });
      return sources.slice(0, 8).map((s) => ({
        id: s.id,
        name: s.name,
        thumbnailDataUrl: s.thumbnail.toDataURL(),
      }));
    } catch {
      return [];
    }
  });

  ipcMain.handle(
    'cinelan:recorder-start-track',
    (
      _event,
      params: {
        trackId: string;
        sessionName: string;
        mode: RecordingMode;
        targetFps?: number;
        width?: number;
        height?: number;
      }
    ) => {
      return recorder?.startTrack(params) ?? null;
    }
  );

  ipcMain.handle('cinelan:recorder-append', (_event, trackId: string, chunk: Uint8Array) => {
    return recorder?.appendChunk(trackId, chunk) ?? false;
  });

  ipcMain.handle('cinelan:recorder-finalize', async (_event, trackId: string) => {
    return (await recorder?.finalizeTrack(trackId)) ?? null;
  });

  ipcMain.handle(
    'cinelan:recorder-export-edl',
    (_event, sessionName: string, switchExport: SwitchSessionExport) => {
      return recorder?.exportSwitchEdl(sessionName, switchExport) ?? null;
    }
  );

  ipcMain.handle(
    'cinelan:save-photo',
    (_event, params: { fileName: string; dataUrl: string }) => {
      return recorder?.saveProcessedPhoto(params) ?? null;
    }
  );

  ipcMain.handle('cinelan:open-folder', async (_event, target: 'recordings' | 'photos') => {
    const dir = target === 'recordings' ? recorder?.outputDir : recorder?.photoDir;
    if (dir) {
      await shell.openPath(dir);
    }
    return true;
  });
}

app.whenReady().then(async () => {
  await bootstrapServices();
  registerIpcHandlers();
  await createWindow();

  if (IS_SMOKE_TEST) {
    console.log('[CineLAN SmokeTest] Electron window, signaling server, and FFmpeg verified OK.');
    setTimeout(() => app.quit(), 600);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || IS_SMOKE_TEST) {
    app.quit();
  }
});

app.on('before-quit', () => {
  discovery?.stop();
  signaling?.stop();
});
