import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Electron Builder `afterSign` hook for macOS Apple Notarization using native `xcrun notarytool`.
 *
 * Skips cleanly when signing is disabled (`CSC_IDENTITY_AUTO_DISCOVERY=false`),
 * `SKIP_NOTARIZE=1`, or no Apple notarization credentials are provided.
 *
 * Supported credential modes:
 * 1) Keychain profile (recommended for local Macs):
 *    APPLE_KEYCHAIN_PROFILE="cinelan-notary"
 *    (created via: xcrun notarytool store-credentials "cinelan-notary" ...)
 *
 * 2) App Store Connect API Key (recommended for CI/CD):
 *    APPLE_API_KEY="/path/to/AuthKey_XXXXXXXXXX.p8"
 *    APPLE_API_KEY_ID="XXXXXXXXXX"
 *    APPLE_API_ISSUER="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
 *
 * 3) Apple ID + App-Specific Password:
 *    APPLE_ID="you@example.com"
 *    APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"
 *    APPLE_TEAM_ID="752UCQ8U35"
 */
export default async function notarize(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  if (
    process.env.SKIP_NOTARIZE === '1' ||
    process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false'
  ) {
    console.log('[CineLAN Notarize] Skipped (unsigned / SKIP_NOTARIZE=1).');
    return;
  }

  const keychainProfile = process.env.APPLE_KEYCHAIN_PROFILE;
  const apiKey = process.env.APPLE_API_KEY;
  const apiKeyId = process.env.APPLE_API_KEY_ID;
  const apiIssuer = process.env.APPLE_API_ISSUER;
  const appleId = process.env.APPLE_ID;
  const applePassword = process.env.APPLE_APP_SPECIFIC_PASSWORD;
  const teamId = process.env.APPLE_TEAM_ID;

  let authArgs = null;
  if (keychainProfile) {
    authArgs = ['--keychain-profile', keychainProfile];
  } else if (apiKey && apiKeyId && apiIssuer) {
    authArgs = ['--key', apiKey, '--key-id', apiKeyId, '--issuer', apiIssuer];
  } else if (appleId && applePassword && teamId) {
    authArgs = ['--apple-id', appleId, '--password', applePassword, '--team-id', teamId];
  }

  if (!authArgs) {
    console.log(
      '[CineLAN Notarize] No Apple notarization credentials found in env; skipping notarization.'
    );
    return;
  }

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);
  const tmpZip = path.join(os.tmpdir(), `${appName.replace(/\s+/g, '-')}-notarize-${Date.now()}.zip`);

  try {
    console.log(`[CineLAN Notarize] Zipping ${appPath} for Apple notary service...`);
    execFileSync('ditto', ['-c', '-k', '--keepParent', appPath, tmpZip], { stdio: 'inherit' });

    console.log('[CineLAN Notarize] Submitting to Apple Notary Service (xcrun notarytool)...');
    execFileSync('xcrun', ['notarytool', 'submit', tmpZip, ...authArgs, '--wait'], {
      stdio: 'inherit',
    });

    console.log(`[CineLAN Notarize] Stapling notarization ticket to ${appPath}...`);
    execFileSync('xcrun', ['stapler', 'staple', appPath], { stdio: 'inherit' });

    console.log('[CineLAN Notarize] Verifying Gatekeeper assessment...');
    execFileSync('spctl', ['-a', '-vvv', '-t', 'exec', appPath], { stdio: 'inherit' });
    console.log('[CineLAN Notarize] Notarization & stapling succeeded!');
  } finally {
    if (fs.existsSync(tmpZip)) {
      fs.unlinkSync(tmpZip);
    }
  }
}
