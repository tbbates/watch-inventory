import assert from 'node:assert/strict';
import test from 'node:test';

test('isPublicAddress refuses private, local and reserved ranges', async () => {
  const { isPublicAddress } = await import('../lib/photo-fetch.ts');
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
    '64:ff9b::a00:1', 'not-an-ip']) assert.equal(isPublicAddress(ip), false, ip);
});

test('checkImageUrl allows plain https only', async () => {
  const { checkImageUrl, FetchRefused } = await import('../lib/photo-fetch.ts');
  assert.equal(checkImageUrl('https://example.com/a.jpg').hostname, 'example.com');
  assert.equal(checkImageUrl('https://example.com:443/a.jpg').port, '');
  for (const [raw, reason] of [
    ['http://example.com/a.jpg', /https/], ['https://example.com:8443/a.jpg', /port/], ['https://u:p@example.com/a.jpg', /password/],
    ['https://127.0.0.1/a.jpg', /not public/], ['https://[::1]/a.jpg', /not public/], ['nonsense', /valid/],
  ] as const) {
    assert.throws(() => checkImageUrl(raw), (e: unknown) => e instanceof FetchRefused && reason.test((e as Error).message), raw);
  }
});

test('sniffImage reads the type from the first bytes', async () => {
  const { sniffImage } = await import('../lib/photo-fetch.ts');
  const b = (...parts: (number[] | string)[]) => new Uint8Array(parts.flatMap((p) => typeof p === 'string' ? [...Buffer.from(p)] : p));
  assert.equal(sniffImage(b([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImage(b([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(sniffImage(b('GIF89a')), 'image/gif');
  assert.equal(sniffImage(b('RIFF', [0, 0, 0, 0], 'WEBP')), 'image/webp');
  assert.equal(sniffImage(b([0, 0, 0, 0x1c], 'ftypavif')), 'image/avif');
  assert.equal(sniffImage(b([0, 0, 0, 0x18], 'ftypheic')), null);
  assert.equal(sniffImage(b('<svg xmlns')), null);
  assert.equal(sniffImage(b([0xff])), null);
});

test('filenameFromUrl keeps a readable name with the right extension', async () => {
  const { filenameFromUrl } = await import('../lib/photo-fetch.ts');
  assert.equal(filenameFromUrl(new URL('https://x.test/img/Black%20Bay.jpg?w=1'), 'image/jpeg'), 'Black Bay.jpg');
  assert.equal(filenameFromUrl(new URL('https://x.test/img/photo'), 'image/webp'), 'photo.webp');
  assert.equal(filenameFromUrl(new URL('https://x.test/'), 'image/png'), 'photo.png');
  assert.equal(filenameFromUrl(new URL('https://x.test/a.png'), 'image/jpeg'), 'a.png.jpg');
  assert.ok(filenameFromUrl(new URL(`https://x.test/${'a'.repeat(400)}.jpg`), 'image/jpeg').length <= 255);
});
