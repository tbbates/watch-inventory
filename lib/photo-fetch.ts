import { lookup } from 'node:dns';
import type { LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';

export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif' | 'image/gif';
export const extensions: Record<ImageMime, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif',
};
const MAX = 20 * 1024 * 1024;

export class FetchRefused extends Error {}

// Separate lists per family: the ::ffff:0:0/96 rule would otherwise match every IPv4 address.
const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked4.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 127], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['100::', 64], ['2001::', 23],
  ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) blocked6.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(address: string) {
  if (/^::ffff:/i.test(address)) return false;
  const family = isIP(address);
  if (family === 4) return !blocked4.check(address, 'ipv4');
  if (family === 6) return !blocked6.check(address, 'ipv6');
  return false;
}

export function checkImageUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchRefused('Not a valid URL.');
  }
  if (url.protocol !== 'https:') throw new FetchRefused('Only https addresses are allowed.');
  if (url.port !== '') throw new FetchRefused('Only the standard https port is allowed.');
  if (url.username || url.password) throw new FetchRefused('Addresses with a user name or password are not allowed.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicAddress(host)) throw new FetchRefused('That address is not public.');
  return url;
}

const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));

export function sniffImage(bytes: Uint8Array): ImageMime | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && ascii(bytes, 1, 4) === 'PNG') return 'image/png';
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  if (ascii(bytes, 4, 8) === 'ftyp' && ['avif', 'avis'].includes(ascii(bytes, 8, 12))) return 'image/avif';
  return null;
}

export function filenameFromUrl(url: URL, mime: ImageMime) {
  const ext = extensions[mime];
  let name = '';
  try {
    name = decodeURIComponent(url.pathname.split('/').pop() ?? '');
  } catch {
    name = '';
  }
  name = name.replace(/[\u0000-\u001f\\/]/g, '').trim().slice(0, 200) || 'photo';
  return name.toLowerCase().endsWith(`.${ext}`) || (ext === 'jpg' && /\.jpe?g$/i.test(name)) ? name : `${name}.${ext}`;
}

// Every resolved address must be public, and the socket connects to the address checked here.
function publicLookup(hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) {
  lookup(hostname, { all: true }, (error, addresses: LookupAddress[]) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) {
      return callback(new FetchRefused('That address is not public.'));
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

export function fetchImage(url: URL): Promise<{ bytes: Buffer; mime: ImageMime }> {
  return new Promise((resolve, reject) => {
    const fail = (message: string) => reject(new FetchRefused(message));
    const req = request(url, {
      method: 'GET', timeout: 10_000, lookup: publicLookup as never,
      headers: { 'User-Agent': 'ZeitSafe-photo-import', Accept: 'image/*' },
    }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        return fail('That address redirects; use the final image address.');
      }
      if (res.statusCode !== 200) {
        res.resume();
        return fail(`The site answered ${res.statusCode}.`);
      }
      if (Number(res.headers['content-length'] ?? 0) > MAX) {
        res.destroy();
        return fail('Larger than 20 MB.');
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX) {
          res.destroy();
          fail('Larger than 20 MB.');
        } else chunks.push(chunk);
      });
      res.on('end', () => {
        if (size > MAX) return;
        const bytes = Buffer.concat(chunks);
        const mime = sniffImage(bytes);
        if (!mime) return fail("HEIC and other formats aren't supported; upload on the Photos page.");
        resolve({ bytes, mime });
      });
      res.on('error', () => fail('The download stopped.'));
    });
    const overall = setTimeout(() => req.destroy(new FetchRefused('Timed out after 10 seconds.')), 10_000);
    req.on('close', () => clearTimeout(overall));
    req.on('timeout', () => req.destroy(new FetchRefused('Timed out after 10 seconds.')));
    req.on('error', (error) => reject(error instanceof FetchRefused ? error : new FetchRefused("Couldn't download that image.")));
    req.end();
  });
}
