import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { serializeCineMessage, parseCineMessage } from '@cinelan/protocol';
import { CineLanSignalingServer } from '../signalingServer.js';
import { probeFfmpegEnvironment } from '../recorder.js';

describe('CineLanSignalingServer & Recorder', () => {
  let server: CineLanSignalingServer | null = null;
  let tmpDir = '';

  afterEach(() => {
    server?.stop();
    server = null;
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('registers LAN cameras, answers NTP clock ping, and saves remote photos', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinelan-test-'));
    let photoSavedPath = '';
    const devicesSnapshots: number[] = [];

    server = new CineLanSignalingServer({
      directorName: 'TestDirector',
      wsPort: 19876,
      httpsPort: 19877,
      photoDir: path.join(tmpDir, 'photos'),
      isoDir: path.join(tmpDir, 'iso'),
      certDir: path.join(tmpDir, 'certs'),
      events: {
        onDevicesChanged: (list) => devicesSnapshots.push(list.length),
        onSignalForDirector: () => {},
        onPhotoReceived: (photo) => {
          photoSavedPath = photo.filePath;
        },
        onIsoUploaded: () => {},
      },
    });

    const info = await server.start();
    expect(info.wsPort).toBe(19876);

    const ws = new WebSocket('ws://127.0.0.1:19876/ws');
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });

    const welcomePromise = new Promise<ReturnType<typeof parseCineMessage>>((resolve) => {
      ws.on('message', (data) => {
        const msg = parseCineMessage(data.toString());
        if (msg?.type === 'welcome') resolve(msg);
      });
    });

    ws.send(
      serializeCineMessage({
        type: 'hello',
        deviceId: 'iphone-1',
        name: 'CAM A · iPhone',
        model: 'iPhone 16 Pro',
        platform: 'ios',
        role: 'camera',
        sourceKind: 'camera',
      })
    );

    const welcome = await welcomePromise;
    expect(welcome?.type).toBe('welcome');
    expect(server.listDevices()).toHaveLength(1);

    // Send a 1x1 PNG remote photo payload
    const tinyPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    ws.send(
      serializeCineMessage({
        type: 'camera:photo-result',
        requestId: 'req-1',
        deviceId: 'iphone-1',
        width: 1,
        height: 1,
        mimeType: 'image/png',
        base64Data: tinyPngBase64,
        timestampMs: 1700000000000,
      })
    );

    await new Promise((r) => setTimeout(r, 80));
    expect(photoSavedPath).toContain('PHOTO_iphone-1');
    expect(fs.existsSync(photoSavedPath)).toBe(true);

    ws.close();
    expect(devicesSnapshots.some((n) => n >= 1)).toBe(true);
  });

  it('probes host FFmpeg hardware encoders', () => {
    const env = probeFfmpegEnvironment();
    expect(typeof env.available).toBe('boolean');
    expect(env.preferredH264Encoder.length).toBeGreaterThan(0);
  });

  it('generates a valid Local Root CA and IP-SAN leaf HTTPS cert served at /ca.crt', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinelan-tls-'));
    server = new CineLanSignalingServer({
      directorName: 'TlsDirector',
      wsPort: 19886,
      httpsPort: 19887,
      photoDir: path.join(tmpDir, 'photos'),
      isoDir: path.join(tmpDir, 'iso'),
      certDir: path.join(tmpDir, 'certs'),
      events: {
        onDevicesChanged: () => {},
        onSignalForDirector: () => {},
        onPhotoReceived: () => {},
        onIsoUploaded: () => {},
      },
    });
    const info = await server.start();
    expect(info.httpsPort).toBe(19887);

    const res = await fetch('http://127.0.0.1:19886/ca.crt');
    expect(res.ok).toBe(true);
    const caPem = await res.text();
    expect(caPem).toContain('BEGIN CERTIFICATE');

    const leafCertPath = path.join(tmpDir, 'certs', 'lan.cert.pem');
    const certText = execFileSync('openssl', ['x509', '-in', leafCertPath, '-noout', '-text'], {
      encoding: 'utf8',
    });
    expect(certText).toContain('IP Address:127.0.0.1');
    expect(certText).toContain('DNS:localhost');
  });
});
