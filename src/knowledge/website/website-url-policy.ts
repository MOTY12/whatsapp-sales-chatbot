import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

const blocked = new BlockList();
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
])
  blocked.addSubnet(cidr.split('/')[0], Number(cidr.split('/')[1]), 'ipv4');
for (const cidr of [
  '::/128',
  '::1/128',
  '64:ff9b::/96',
  '64:ff9b:1::/48',
  '100::/64',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
  'fc00::/7',
  'fe80::/10',
  'ff00::/8',
])
  blocked.addSubnet(cidr.split('/')[0], Number(cidr.split('/')[1]), 'ipv6');

export type PinnedAddress = { address: string; family: 4 | 6 };

export function canonicalWebsiteUrl(raw: string, preserveQuery = false): URL {
  if (
    typeof raw !== 'string' ||
    raw.length > 2048 ||
    [...raw].some((character) => character <= ' ' || character === '\\')
  )
    throw new Error('URL_INVALID');
  const rawPath = /^https:\/\/[^/?#]*(\/[^?#]*)?/i.exec(raw)?.[1] ?? '/';
  if (/%(?:2f|5c|00|2e|25)/i.test(rawPath))
    throw new Error('URL_ENCODING_NOT_ALLOWED');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('URL_INVALID');
  }
  if (
    /%(?:2f|5c|00|2e|25)/i.test(url.pathname) ||
    /%(?![0-9a-f]{2})/i.test(raw)
  )
    throw new Error('URL_ENCODING_NOT_ALLOWED');
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443')
  )
    throw new Error('URL_NOT_ALLOWED');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const ipHost = host.replace(/^\[|\]$/g, '');
  if (
    !host ||
    host.length > 253 ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  )
    throw new Error('HOST_NOT_ALLOWED');
  if (isIP(ipHost)) {
    if (!isPublicAddress(ipHost)) throw new Error('ADDRESS_NOT_PUBLIC');
  } else if (
    !host.includes('.') ||
    host
      .split('.')
      .some(
        (label) =>
          !label ||
          label.length > 63 ||
          label.startsWith('-') ||
          label.endsWith('-'),
      ) ||
    !/^[a-z0-9.-]+$/.test(host)
  ) {
    throw new Error('HOST_INVALID');
  }
  url.hostname = host;
  url.hash = '';
  if (!preserveQuery) url.search = '';
  else if (
    url.search.length > 512 ||
    [...url.searchParams.keys()].some((key) =>
      /^(?:token|session|auth|password|code|key|signature)$/i.test(key),
    )
  )
    throw new Error('QUERY_NOT_ALLOWED');
  url.pathname = url.pathname.replace(/\/{2,}/g, '/');
  if (url.href.length > 2048) throw new Error('URL_TOO_LONG');
  return url;
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) {
    const normalized = address.toLowerCase();
    // Global unicast only; excludes mapped, unique-local, link-local and special-use ranges.
    return normalized.startsWith('2') || normalized.startsWith('3')
      ? !blocked.check(address, 'ipv6')
      : false;
  }
  return false;
}

export async function resolvePublicAddresses(
  hostname: string,
): Promise<PinnedAddress[]> {
  if (isIP(hostname)) {
    if (!isPublicAddress(hostname)) throw new Error('ADDRESS_NOT_PUBLIC');
    return [{ address: hostname, family: isIP(hostname) as 4 | 6 }];
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error('DNS_LOOKUP_FAILED');
  }
  if (
    !addresses.length ||
    addresses.some(({ address }) => !isPublicAddress(address))
  )
    throw new Error('ADDRESS_NOT_PUBLIC');
  return addresses.map(({ address, family }) => ({
    address,
    family: family as 4 | 6,
  }));
}
