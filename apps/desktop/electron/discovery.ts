import os from 'node:os';
import { Bonjour, type Service } from 'bonjour-service';

export interface NetworkEndpoint {
  interfaceName: string;
  address: string;
  kind: 'wifi' | 'hotspot' | 'ethernet' | 'other';
  label: string;
}

/**
 * Enumerates local IPv4 addresses suitable for LAN or Mobile Hotspot direct connection.
 */
export function listLocalNetworkEndpoints(): NetworkEndpoint[] {
  const ifaces = os.networkInterfaces();
  const results: NetworkEndpoint[] = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue; // link-local unconfigured

      const lower = name.toLowerCase();
      let kind: NetworkEndpoint['kind'] = 'other';
      let label = `${name} (${info.address})`;

      if (lower.includes('bridge') || lower.includes('ap') || lower.includes('hotspot')) {
        kind = 'hotspot';
        label = `热点 / Hotspot (${name} · ${info.address})`;
      } else if (lower === 'en0' || lower.includes('wi-fi') || lower.includes('wlan')) {
        kind = 'wifi';
        label = `Wi-Fi / 局域网 (${name} · ${info.address})`;
      } else if (lower.startsWith('en') || lower.includes('eth')) {
        kind = 'ethernet';
        label = `有线局域网 (${name} · ${info.address})`;
      }

      results.push({
        interfaceName: name,
        address: info.address,
        kind,
        label,
      });
    }
  }

  // Sort Wi-Fi and Hotspot first
  const priority: Record<NetworkEndpoint['kind'], number> = {
    wifi: 0,
    hotspot: 1,
    ethernet: 2,
    other: 3,
  };
  results.sort((a, b) => priority[a.kind] - priority[b.kind]);

  if (results.length === 0) {
    results.push({
      interfaceName: 'lo0',
      address: '127.0.0.1',
      kind: 'other',
      label: '本机回环 (127.0.0.1)',
    });
  }

  return results;
}

/**
 * Broadcasts this desktop director console on the LAN/Hotspot via mDNS / Bonjour
 * (`_cinelan._tcp`) so iOS & Android CineLAN apps can auto-discover it without typing IP.
 */
export class LanDiscoveryService {
  private bonjour: Bonjour | null = null;
  private published: Service | null = null;

  start(params: {
    directorId: string;
    directorName: string;
    wsPort: number;
    httpsPort?: number;
    token: string;
  }): void {
    this.stop();
    try {
      this.bonjour = new Bonjour();
      this.published = this.bonjour.publish({
        name: params.directorName,
        type: 'cinelan',
        protocol: 'tcp',
        port: params.wsPort,
        txt: {
          directorId: params.directorId,
          wsPort: String(params.wsPort),
          httpsPort: params.httpsPort ? String(params.httpsPort) : '',
          token: params.token,
          version: '0.1.0',
        },
      });
    } catch (err) {
      console.warn('[CineLAN Discovery] Bonjour publish skipped:', err);
    }
  }

  stop(): void {
    try {
      this.published?.stop?.();
      this.bonjour?.unpublishAll?.();
      this.bonjour?.destroy?.();
    } catch {
      // ignore teardown errors
    } finally {
      this.published = null;
      this.bonjour = null;
    }
  }
}
