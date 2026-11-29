import os from 'node:os';
import QRCode from 'qrcode';
import type { NetworkEndpoint } from '../shared/types.js';

const VIRTUAL_INTERFACE_PATTERNS = [
  /wsl/i,
  /vethernet/i,
  /hyper-v/i,
  /virtualbox/i,
  /vmware/i,
  /docker/i,
  /loopback/i,
  /pseudo/i,
];

const WIFI_PATTERNS = [/wi-?fi/i, /wlan/i, /wireless/i, /sem fio/i];

function isPrivateLanIpv4(ip: string): boolean {
  if (ip.startsWith('192.168.')) return true;
  if (ip.startsWith('10.')) return true;
  const match172 = /^172\.(\d+)\./.exec(ip);
  if (match172) {
    const second = Number(match172[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export function discoverLanEndpoints(port: number): NetworkEndpoint[] {
  const interfaces = os.networkInterfaces();
  const endpoints: NetworkEndpoint[] = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    if (VIRTUAL_INTERFACE_PATTERNS.some((re) => re.test(name))) continue;

    for (const info of addrs) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue; // Ignore APIPA

      const isWifi = WIFI_PATTERNS.some((re) => re.test(name));
      const isPrivate = isPrivateLanIpv4(info.address);

      endpoints.push({
        interfaceName: name,
        address: info.address,
        url: `http://${info.address}:${port}`,
        isPreferredWifi: isWifi && isPrivate,
      });
    }
  }

  // Sort: Wi-Fi private LAN first -> 192.168.x.x private LAN -> other active IPv4
  endpoints.sort((a, b) => {
    if (a.isPreferredWifi !== b.isPreferredWifi) return a.isPreferredWifi ? -1 : 1;
    const a192 = a.address.startsWith('192.168.');
    const b192 = b.address.startsWith('192.168.');
    if (a192 !== b192) return a192 ? -1 : 1;
    return a.interfaceName.localeCompare(b.interfaceName);
  });

  return endpoints;
}

export async function generateLanQrDataUrl(url: string): Promise<string> {
  return QRCode.toDataURL(url, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 220,
    color: {
      dark: '#11141C',
      light: '#F6F3EC',
    },
  });
}
