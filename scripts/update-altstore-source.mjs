import fs from 'node:fs';
import path from 'node:path';

const [, , versionArg, downloadUrlArg, ipaPathOrSizeArg, notesArg] = process.argv;

if (!versionArg || !downloadUrlArg || !ipaPathOrSizeArg) {
  console.error(
    'Usage: node scripts/update-altstore-source.mjs <version> <downloadURL> <ipaPath|sizeBytes> [releaseNotes]'
  );
  process.exit(1);
}

const version = versionArg.replace(/^v/, '');
const size = fs.existsSync(ipaPathOrSizeArg)
  ? fs.statSync(ipaPathOrSizeArg).size
  : Number.parseInt(ipaPathOrSizeArg, 10);

if (!Number.isFinite(size) || size <= 0) {
  console.error(`Invalid IPA size: ${ipaPathOrSizeArg}`);
  process.exit(1);
}

const sourcePath = path.resolve(import.meta.dirname, '../altstore-source.json');
const source = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
const app = source.apps[0];
const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

const existingIdx = app.versions.findIndex((v) => v.version === version);
const nextBuild =
  existingIdx >= 0
    ? String(Number.parseInt(app.versions[existingIdx].buildVersion || '1', 10) + 1)
    : String(app.versions.length + 1);

const entry = {
  version,
  buildVersion: nextBuild,
  date: nowIso,
  localizedDescription: notesArg || `CineLAN v${version} release.`,
  downloadURL: downloadUrlArg,
  size,
  minOSVersion: '15.1',
};

if (existingIdx >= 0) {
  app.versions[existingIdx] = entry;
} else {
  app.versions.unshift(entry);
}

fs.writeFileSync(sourcePath, `${JSON.stringify(source, null, 2)}\n`, 'utf8');
console.log(`[CineLAN] Updated altstore-source.json -> v${version} (build ${nextBuild}, ${size} bytes)`);
