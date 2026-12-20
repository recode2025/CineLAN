import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function checkCmd(cmd, args = ['--version']) {
  try {
    const out = execFileSync(cmd, args, { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, detail: (out.split('\n')[0] || 'OK').trim() };
  } catch {
    return { ok: false, detail: '未安装' };
  }
}

console.log('===============================================');
console.log('  CineLAN 开发环境自检 (macOS / Windows)');
console.log('===============================================\n');

function findAdb() {
  const candidates = [
    'adb',
    process.env.ANDROID_HOME ? path.join(process.env.ANDROID_HOME, 'platform-tools/adb') : '',
    path.join(os.homedir(), 'Library/Android/sdk/platform-tools/adb'),
    '/opt/homebrew/share/android-commandlinetools/platform-tools/adb',
  ].filter(Boolean);
  for (const bin of candidates) {
    const res = checkCmd(bin, ['version']);
    if (res.ok) return res;
  }
  return { ok: false, detail: '未安装' };
}

const checks = [
  ['Node.js', { ok: true, detail: process.version }],
  ['pnpm', checkCmd('pnpm', ['--version'])],
  ['FFmpeg', checkCmd('ffmpeg', ['-version'])],
  ['OpenSSL (HTTPS 伴侣机位)', checkCmd('openssl', ['version'])],
  ['Xcode (iOS 原生编译)', process.platform === 'darwin' ? checkCmd('xcodebuild', ['-version']) : { ok: false, detail: '仅 macOS 支持' }],
  ['CocoaPods (iOS)', process.platform === 'darwin' ? checkCmd('pod', ['--version']) : { ok: false, detail: '仅 macOS 支持' }],
  ['JDK (Android)', checkCmd('java', ['-version'])],
  ['Android ADB', findAdb()],
];

// Check Electron binary inside apps/desktop
let electronCheck = { ok: false, detail: '未安装（运行 pnpm install）' };
try {
  const desktopReq = createRequire(path.resolve(import.meta.dirname, '../apps/desktop/package.json'));
  const electronBin = desktopReq('electron');
  if (typeof electronBin === 'string' && fs.existsSync(electronBin)) {
    electronCheck = { ok: true, detail: electronBin };
  }
} catch {
  // leave default
}
checks.splice(2, 0, ['Electron 桌面引擎', electronCheck]);

for (const [label, res] of checks) {
  const icon = res.ok ? '✅' : '⚠️';
  console.log(`${icon}  ${String(label).padEnd(24)} ${res.detail}`);
}

// Show FFmpeg hardware H.264 encoders
try {
  const enc = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 4000 });
  const hw = ['h264_videotoolbox', 'hevc_videotoolbox', 'h264_nvenc', 'h264_mf', 'libx264'].filter((e) =>
    enc.includes(e)
  );
  console.log(`\n🎬 可用视频编码器: ${hw.join(', ')}`);
} catch {
  console.log('\n⚠️  未检测到 FFmpeg，桌面端录制将自动降级为 WebM 容器。');
}

// Show LAN / Hotspot IPv4 endpoints
const ifaces = os.networkInterfaces();
const ips = [];
for (const [name, entries] of Object.entries(ifaces)) {
  for (const info of entries || []) {
    if (info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.')) {
      ips.push(`${name}: ${info.address}`);
    }
  }
}
console.log(`📡 检测到的局域网/热点网卡: ${ips.length ? ips.join(' | ') : '仅本机 127.0.0.1'}`);

if (
  !process.env.ANDROID_HOME &&
  !fs.existsSync(path.join(os.homedir(), 'Library/Android/sdk/platforms')) &&
  !fs.existsSync('/opt/homebrew/share/android-commandlinetools/platforms')
) {
  console.log('\n💡 Android 原生编译提示：如需编译 Android APK，请安装 Android Studio 或执行：');
  console.log('   brew install --cask android-commandlinetools && 配置 ANDROID_HOME');
}
console.log('');
