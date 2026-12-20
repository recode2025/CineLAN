import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { exportCmx3600Edl, type RecordingMode, type SwitchSessionExport } from '@cinelan/protocol';

export interface FfmpegEnvironmentInfo {
  available: boolean;
  version: string;
  preferredH264Encoder: string;
  availableEncoders: string[];
}

export interface ActiveTrackWriter {
  trackId: string;
  mode: RecordingMode;
  outputPath: string;
  tempWebmPath: string;
  fileStream: fs.WriteStream;
  bytesWritten: number;
  startedAtMs: number;
  targetFps: number;
  width?: number;
  height?: number;
}

export interface FinalizedRecordingTrack {
  trackId: string;
  outputPath: string;
  bytes: number;
  transcodedToMp4: boolean;
  encoderUsed: string;
}

/**
 * Probes host FFmpeg installation & selects the optimal hardware H.264 encoder:
 * - macOS: h264_videotoolbox
 * - Windows NVIDIA: h264_nvenc / MediaFoundation: h264_mf
 * - Fallback: libx264
 */
export function probeFfmpegEnvironment(): FfmpegEnvironmentInfo {
  try {
    const versionOut = execFileSync('ffmpeg', ['-version'], { encoding: 'utf8', timeout: 4000 });
    const firstLine = versionOut.split('\n')[0] ?? 'ffmpeg detected';
    const encodersOut = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], {
      encoding: 'utf8',
      timeout: 4000,
    });

    const candidates = ['h264_videotoolbox', 'h264_nvenc', 'h264_mf', 'h264_qsv', 'libx264'];
    const availableEncoders = candidates.filter((enc) => encodersOut.includes(enc));

    let preferred = 'libx264';
    if (process.platform === 'darwin' && availableEncoders.includes('h264_videotoolbox')) {
      preferred = 'h264_videotoolbox';
    } else if (process.platform === 'win32' && availableEncoders.includes('h264_nvenc')) {
      preferred = 'h264_nvenc';
    } else if (process.platform === 'win32' && availableEncoders.includes('h264_mf')) {
      preferred = 'h264_mf';
    } else if (availableEncoders.includes('libx264')) {
      preferred = 'libx264';
    }

    return {
      available: true,
      version: firstLine.trim(),
      preferredH264Encoder: preferred,
      availableEncoders,
    };
  } catch {
    return {
      available: false,
      version: 'Not installed (falling back to WebM container)',
      preferredH264Encoder: 'webm-native',
      availableEncoders: [],
    };
  }
}

/**
 * Manages concurrent recording tracks across all 3 CineLAN modes:
 * - Mode 1 (switch-pgm): single PGM switched recording + CMX 3600 EDL export
 * - Mode 2 (multi-iso): parallel independent tracks per connected camera
 * - Mode 3 (multiview-composite): single PiP / Split-Screen / Quad composite video
 */
export class DesktopRecorderManager {
  readonly outputDir: string;
  readonly photoDir: string;
  readonly ffmpegInfo: FfmpegEnvironmentInfo;
  private readonly activeTracks = new Map<string, ActiveTrackWriter>();

  constructor(baseDir: string) {
    this.outputDir = path.join(baseDir, 'Recordings');
    this.photoDir = path.join(baseDir, 'Photos');
    fs.mkdirSync(this.outputDir, { recursive: true });
    fs.mkdirSync(this.photoDir, { recursive: true });
    this.ffmpegInfo = probeFfmpegEnvironment();
  }

  startTrack(params: {
    trackId: string;
    sessionName: string;
    mode: RecordingMode;
    targetFps?: number;
    width?: number;
    height?: number;
  }): { trackId: string; outputPath: string } {
    const safeSession = params.sessionName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeTrack = params.trackId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const baseName = `${safeSession}_${params.mode}_${safeTrack}`;
    const tempWebmPath = path.join(this.outputDir, `${baseName}.webm`);
    const finalMp4Path = path.join(this.outputDir, `${baseName}.mp4`);

    const fileStream = fs.createWriteStream(tempWebmPath);
    const writer: ActiveTrackWriter = {
      trackId: params.trackId,
      mode: params.mode,
      outputPath: this.ffmpegInfo.available ? finalMp4Path : tempWebmPath,
      tempWebmPath,
      fileStream,
      bytesWritten: 0,
      startedAtMs: Date.now(),
      targetFps: params.targetFps ?? 30,
      width: params.width,
      height: params.height,
    };
    this.activeTracks.set(params.trackId, writer);
    return { trackId: params.trackId, outputPath: writer.outputPath };
  }

  appendChunk(trackId: string, chunk: Uint8Array): boolean {
    const writer = this.activeTracks.get(trackId);
    if (!writer) return false;
    const buf = Buffer.from(chunk);
    writer.fileStream.write(buf);
    writer.bytesWritten += buf.length;
    return true;
  }

  async finalizeTrack(trackId: string): Promise<FinalizedRecordingTrack | null> {
    const writer = this.activeTracks.get(trackId);
    if (!writer) return null;
    this.activeTracks.delete(trackId);

    await new Promise<void>((resolve) => {
      writer.fileStream.end(() => resolve());
    });

    if (!this.ffmpegInfo.available || writer.bytesWritten === 0) {
      return {
        trackId,
        outputPath: writer.tempWebmPath,
        bytes: writer.bytesWritten,
        transcodedToMp4: false,
        encoderUsed: 'webm-native',
      };
    }

    const mp4Path = writer.outputPath;
    const encoder = this.ffmpegInfo.preferredH264Encoder;
    const ok = await this.transcodeWebmToMp4(writer.tempWebmPath, mp4Path, encoder, {
      targetFps: writer.targetFps,
      width: writer.width,
      height: writer.height,
    });

    if (ok && fs.existsSync(mp4Path)) {
      const stat = fs.statSync(mp4Path);
      try {
        fs.unlinkSync(writer.tempWebmPath);
      } catch {
        // ignore cleanup failure
      }
      return {
        trackId,
        outputPath: mp4Path,
        bytes: stat.size,
        transcodedToMp4: true,
        encoderUsed: encoder,
      };
    }

    return {
      trackId,
      outputPath: writer.tempWebmPath,
      bytes: writer.bytesWritten,
      transcodedToMp4: false,
      encoderUsed: 'webm-fallback',
    };
  }

  exportSwitchEdl(sessionName: string, switchExport: SwitchSessionExport): {
    edlPath: string;
    jsonPath: string;
  } {
    const safeSession = sessionName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const edlPath = path.join(this.outputDir, `${safeSession}_CUTS.edl`);
    const jsonPath = path.join(this.outputDir, `${safeSession}_TIMELINE.json`);
    fs.writeFileSync(edlPath, exportCmx3600Edl(switchExport), 'utf8');
    fs.writeFileSync(jsonPath, JSON.stringify(switchExport, null, 2), 'utf8');
    return { edlPath, jsonPath };
  }

  saveProcessedPhoto(params: {
    fileName: string;
    dataUrl: string;
  }): { filePath: string; bytes: number } {
    const safeName = params.fileName.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const base64 = params.dataUrl.split(',')[1] ?? '';
    const buf = Buffer.from(base64, 'base64');
    const filePath = path.join(this.photoDir, safeName);
    fs.writeFileSync(filePath, buf);
    return { filePath, bytes: buf.length };
  }

  private transcodeWebmToMp4(
    inputPath: string,
    outputPath: string,
    encoder: string,
    opts: { targetFps: number; width?: number; height?: number }
  ): Promise<boolean> {
    return new Promise((resolve) => {
      const fps = Math.max(15, Math.min(120, Math.round(opts.targetFps)));
      const gop = fps * 2;
      const vfArgs =
        opts.width && opts.height
          ? [
              '-vf',
              `scale=${opts.width}:${opts.height}:force_original_aspect_ratio=decrease,pad=${opts.width}:${opts.height}:(ow-iw)/2:(oh-ih)/2`,
            ]
          : [];
      const args = [
        '-y',
        '-i',
        inputPath,
        ...vfArgs,
        '-c:v',
        encoder,
        ...(encoder === 'libx264' ? ['-preset', 'veryfast', '-crf', '20'] : ['-b:v', '8M']),
        // Strict CFR + fixed GOP + BT.709 color consistency across all devices & NLEs
        '-r',
        String(fps),
        '-fps_mode',
        'cfr',
        '-g',
        String(gop),
        '-pix_fmt',
        'yuv420p',
        '-colorspace',
        'bt709',
        '-color_primaries',
        'bt709',
        '-color_trc',
        'bt709',
        '-color_range',
        'tv',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        outputPath,
      ];

      const proc: ChildProcess = spawn('ffmpeg', args, { stdio: 'ignore' });
      proc.on('error', () => resolve(false));
      proc.on('exit', (code) => resolve(code === 0));
    });
  }
}
