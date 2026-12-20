import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface LocalTlsBundle {
  key: Buffer;
  cert: Buffer;
  caCertPath: string;
  caCert: Buffer;
  sanIps: string[];
}

function getAllLocalIpv4s(): string[] {
  const ips = new Set<string>(['127.0.0.1']);
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const info of entries ?? []) {
      if (info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.')) {
        ips.add(info.address);
      }
    }
  }
  return Array.from(ips).sort();
}

/**
 * Generates (or reuses) a proper 2-tier Local TLS PKI inside `certDir`:
 *   1. `cinelan-root-ca.pem` — Trustable Root CA (downloadable via `/ca.crt` so iOS/Android
 *      trust it once and get a warning-free green padlock on LAN HTTPS!)
 *   2. `lan.cert.pem` + `lan.key.pem` — Leaf TLS certificate signed by the Root CA with
 *      full Subject Alternative Names (SAN) for every detected LAN/Hotspot IPv4 address.
 *
 * Regenerates the leaf cert automatically whenever the host's LAN/Hotspot IP list changes.
 */
export function ensureLocalCaAndLanCert(certDir: string): LocalTlsBundle | null {
  try {
    fs.mkdirSync(certDir, { recursive: true });
    const caKeyPath = path.join(certDir, 'cinelan-root-ca.key.pem');
    const caCertPath = path.join(certDir, 'cinelan-root-ca.pem');
    const caExtPath = path.join(certDir, 'ca.ext.cnf');
    const keyPath = path.join(certDir, 'lan.key.pem');
    const csrPath = path.join(certDir, 'lan.csr.pem');
    const certPath = path.join(certDir, 'lan.cert.pem');
    const sanExtPath = path.join(certDir, 'san.ext.cnf');
    const ipsMetaPath = path.join(certDir, 'san.ips.json');

    const sanIps = getAllLocalIpv4s();
    const hostname = os.hostname().replace(/[^a-zA-Z0-9.-]/g, '');

    // 1. Create persistent Root CA once (valid 10 years, basicConstraints=CA:TRUE)
    if (!fs.existsSync(caKeyPath) || !fs.existsSync(caCertPath)) {
      fs.writeFileSync(
        caExtPath,
        [
          '[req]',
          'distinguished_name = dn',
          'x509_extensions = v3_ca',
          'prompt = no',
          '[dn]',
          'CN = CineLAN Local Root CA',
          'O = CineLAN Studio',
          '[v3_ca]',
          'subjectKeyIdentifier = hash',
          'authorityKeyIdentifier = keyid:always,issuer',
          'basicConstraints = critical, CA:true',
          'keyUsage = critical, digitalSignature, cRLSign, keyCertSign',
        ].join('\n'),
        'utf8'
      );

      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          caKeyPath,
          '-out',
          caCertPath,
          '-days',
          '3650',
          '-config',
          caExtPath,
        ],
        { stdio: 'ignore' }
      );
    }

    // 2. Check if existing leaf cert covers current LAN/Hotspot IP addresses
    let needLeaf = !fs.existsSync(keyPath) || !fs.existsSync(certPath);
    if (!needLeaf && fs.existsSync(ipsMetaPath)) {
      try {
        const cached = JSON.parse(fs.readFileSync(ipsMetaPath, 'utf8')) as string[];
        if (sanIps.some((ip) => !cached.includes(ip))) {
          needLeaf = true;
        }
      } catch {
        needLeaf = true;
      }
    } else if (!fs.existsSync(ipsMetaPath)) {
      needLeaf = true;
    }

    // 3. Generate & sign leaf cert with IP SAN entries (required by iOS Safari & Chrome)
    if (needLeaf) {
      const altNames = [
        'DNS.1 = localhost',
        ...(hostname ? [`DNS.2 = ${hostname}`] : []),
        ...sanIps.map((ip, i) => `IP.${i + 1} = ${ip}`),
      ];

      fs.writeFileSync(
        sanExtPath,
        [
          'authorityKeyIdentifier=keyid,issuer',
          'basicConstraints=CA:FALSE',
          'keyUsage=digitalSignature,keyEncipherment',
          'extendedKeyUsage=serverAuth',
          'subjectAltName=@alt_names',
          '[alt_names]',
          ...altNames,
        ].join('\n'),
        'utf8'
      );

      execFileSync(
        'openssl',
        [
          'req',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          keyPath,
          '-out',
          csrPath,
          '-subj',
          '/CN=CineLAN-LAN-Director',
        ],
        { stdio: 'ignore' }
      );

      execFileSync(
        'openssl',
        [
          'x509',
          '-req',
          '-in',
          csrPath,
          '-CA',
          caCertPath,
          '-CAkey',
          caKeyPath,
          '-CAcreateserial',
          '-out',
          certPath,
          '-days',
          '825',
          '-extfile',
          sanExtPath,
        ],
        { stdio: 'ignore' }
      );

      fs.writeFileSync(ipsMetaPath, JSON.stringify(sanIps), 'utf8');
    }

    return {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
      caCertPath,
      caCert: fs.readFileSync(caCertPath),
      sanIps,
    };
  } catch (err) {
    console.warn('[CineLAN TLS] Failed to generate local CA / SAN certificate:', err);
    return null;
  }
}
