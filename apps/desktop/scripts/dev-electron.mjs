import { spawn } from 'node:child_process';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const PORT = 5173;
const URL = `http://127.0.0.1:${PORT}`;

function waitForServer(url, timeoutMs = 30_000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`Timed out waiting for Vite dev server at ${url}`));
          return;
        }
        setTimeout(check, 250);
      });
    };
    check();
  });
}

// 1. Build Electron main & preload first
const buildProc = spawn(process.execPath, [path.join(__dirname, 'build-electron.mjs')], {
  cwd: desktopDir,
  stdio: 'inherit',
});
await new Promise((res, rej) => {
  buildProc.on('exit', (code) => (code === 0 ? res() : rej(new Error(`build-electron exited ${code}`))));
});

// 2. Start Vite dev server
const vitePkgPath = require.resolve('vite/package.json');
const viteBin = path.join(path.dirname(vitePkgPath), 'bin/vite.js');
const viteProc = spawn(process.execPath, [viteBin, '--port', String(PORT), '--host', '127.0.0.1'], {
  cwd: desktopDir,
  stdio: 'inherit',
});

const cleanup = () => {
  if (!viteProc.killed) viteProc.kill();
};
process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);

try {
  await waitForServer(URL);
} catch (err) {
  cleanup();
  throw err;
}

// 3. Launch Electron pointed at Vite dev server
const electronProc = spawn(String(electronPath), ['.', ...process.argv.slice(2)], {
  cwd: desktopDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'development',
    ELECTRON_RENDERER_URL: URL,
  },
});

electronProc.on('exit', (code) => {
  cleanup();
  process.exit(code ?? 0);
});
