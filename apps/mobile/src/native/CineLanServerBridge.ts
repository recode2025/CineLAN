import { DeviceEventEmitter, NativeEventEmitter, NativeModules, Platform } from 'react-native';

export interface StartLanServerResult {
  ok: boolean;
  port: number;
  primaryIp: string;
  ips: string[];
  wsUrl: string;
  error?: string;
}

export interface SaveFileResult {
  ok: boolean;
  filePath?: string;
  fileUri?: string;
  error?: string;
}

export interface SavePhotoResult {
  ok: boolean;
  savedToPhotos?: boolean;
  error?: string;
}

export interface ServerStateEvent {
  running: boolean;
  port: number;
  primaryIp: string;
  ips: string[];
  error?: string | null;
}

interface NativeCineLanServerModule {
  getLocalIps(): Promise<string[]>;
  startServer(options: { port?: number; serviceName?: string }): Promise<StartLanServerResult>;
  stopServer(): Promise<boolean>;
  sendToClient(clientId: string, text: string): Promise<boolean>;
  broadcast(text: string): Promise<number>;
  disconnectClient(clientId: string): Promise<boolean>;
  saveTextFile(fileName: string, content: string): Promise<SaveFileResult>;
  savePhotoBase64(base64Data: string, fileName: string): Promise<SavePhotoResult>;
}

const nativeMod = NativeModules.CineLanServerModule as NativeCineLanServerModule | undefined;

interface EventEmitterLike {
  addListener(eventType: string, listener: (payload: unknown) => void): { remove(): void };
}

const emitter: EventEmitterLike =
  Platform.OS === 'ios' && nativeMod
    ? (new NativeEventEmitter(nativeMod as unknown as never) as unknown as EventEmitterLike)
    : (DeviceEventEmitter as unknown as EventEmitterLike);

export const CineLanServerBridge = {
  isAvailable(): boolean {
    return Boolean(nativeMod);
  },

  async getLocalIps(): Promise<string[]> {
    if (!nativeMod) return [];
    return nativeMod.getLocalIps();
  },

  async startServer(options?: { port?: number; serviceName?: string }): Promise<StartLanServerResult> {
    if (!nativeMod) {
      return { ok: false, port: 0, primaryIp: '', ips: [], wsUrl: '', error: '原生信令服务模块未加载' };
    }
    return nativeMod.startServer(options ?? {});
  },

  async stopServer(): Promise<boolean> {
    if (!nativeMod) return false;
    return nativeMod.stopServer();
  },

  async sendToClient(clientId: string, text: string): Promise<boolean> {
    if (!nativeMod) return false;
    return nativeMod.sendToClient(clientId, text);
  },

  async broadcast(text: string): Promise<number> {
    if (!nativeMod) return 0;
    return nativeMod.broadcast(text);
  },

  async disconnectClient(clientId: string): Promise<boolean> {
    if (!nativeMod) return false;
    return nativeMod.disconnectClient(clientId);
  },

  async saveTextFile(fileName: string, content: string): Promise<SaveFileResult> {
    if (!nativeMod) return { ok: false, error: '原生文件写入模块未加载' };
    return nativeMod.saveTextFile(fileName, content);
  },

  async savePhotoBase64(base64Data: string, fileName: string): Promise<SavePhotoResult> {
    if (!nativeMod) return { ok: false, error: '原生相册保存模块未加载' };
    return nativeMod.savePhotoBase64(base64Data, fileName);
  },

  subscribeClientConnected(cb: (ev: { clientId: string; remoteAddress?: string }) => void): () => void {
    const sub = emitter.addListener('CineLanServerClientConnected', (payload: unknown) => {
      cb(payload as { clientId: string; remoteAddress?: string });
    });
    return () => sub.remove();
  },

  subscribeClientDisconnected(cb: (ev: { clientId: string }) => void): () => void {
    const sub = emitter.addListener('CineLanServerClientDisconnected', (payload: unknown) => {
      cb(payload as { clientId: string });
    });
    return () => sub.remove();
  },

  subscribeMessage(cb: (ev: { clientId: string; text: string }) => void): () => void {
    const sub = emitter.addListener('CineLanServerMessage', (payload: unknown) => {
      cb(payload as { clientId: string; text: string });
    });
    return () => sub.remove();
  },

  subscribeStateChanged(cb: (ev: ServerStateEvent) => void): () => void {
    const sub = emitter.addListener('CineLanServerStateChanged', (payload: unknown) => {
      cb(payload as ServerStateEvent);
    });
    return () => sub.remove();
  },
};
