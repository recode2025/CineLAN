import * as esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', 'ws', 'bonjour-service', 'qrcode', 'bufferutil', 'utf-8-validate'],
};

await Promise.all([
  esbuild.build({
    ...shared,
    entryPoints: [path.join(rootDir, 'electron/main.ts')],
    outfile: path.join(rootDir, 'dist-electron/main.cjs'),
  }),
  esbuild.build({
    ...shared,
    entryPoints: [path.join(rootDir, 'electron/preload.ts')],
    outfile: path.join(rootDir, 'dist-electron/preload.cjs'),
  }),
]);

console.log('[CineLAN] Built Electron main & preload bundles.');
