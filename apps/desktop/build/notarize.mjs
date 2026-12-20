import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Electron Builder `afterSign` hook for macOS:
 * 1) When Developer ID code signing is skipped (e.g. `CSC_IDENTITY_AUTO_DISCOVERY=false`),
 *    re-applies a clean, valid deep ad-hoc signature so Apple Silicon macOS never reports
 *    "code has no resources but signature indicates they must be present" / "is damaged".
 * 2) When signed with a Developer ID Application certificate and Apple credentials are present,
 *    submits the app to Apple Notary Service via native `xcrun notarytool` and staples the ticket.
 *
 * Supported notarization credential modes:
 * - Keychain profile: APPLE_KEYCHAIN_PROFILE="cinelan-notary"
 * - App Store Connect API Key: APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER
 * - Apple ID + App-Specific Password: APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID
 */
export default async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);
  const entitlementsPath = path.resolve(import.meta.dirname, 'entitlements.mac.plist');

  let signatureValid = false;
  try {
    execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'ignore' });
    signatureValid = true;
  } catch {
    signatureValid = false;
  }

  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false' || !signatureValid) {
    console.log(`[CineLAN Sign] Applying clean deep ad-hoc signature to ${appPath}...`);
    const args = ['--force', '--deep', '--sign', '-'];
    if (fs.existsSync(entitlementsPath)) {
      args.push('--entitlements', entitlementsPath);
    }
    args.push(appPath);
    execFileSync('codesign', args, { stdio: 'inherit' });
    execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], {
      stdio: 'inherit',
    });
    console.log('[CineLAN Sign] Deep ad-hoc signature verified cleanly.');
    return;
  }

  if (process.env.SKIP_NOTARIZE === '1') {
    console.log('[CineLAN Notarize] Skipped (SKIP_NOTARIZE=1).');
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
