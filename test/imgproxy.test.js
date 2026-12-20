import test from 'node:test';
import assert from 'node:assert/strict';
import { validateImageUrl } from '../server/imgproxy.js';

test('accepts Spotify CDN https URLs', () => {
  for (const u of [
    'https://i.scdn.co/image/ab67616d0000b273abc',
    'https://mosaic.scdn.co/640/abc',
    'https://image-cdn-ak.spotifycdn.com/image/ab67616d0000b273abc',
    'https://I.SCDN.CO/image/x',
  ]) {
    assert.ok(validateImageUrl(u), u);
  }
});

test('rejects other hosts, schemes and tricks', () => {
  for (const u of [
    'https://evil.com/a.png',
    'https://scdn.co.evil.com/a.png',
    'http://i.scdn.co/image/x',
    'https://scdn.co/image/x',
    'https://spotifycdn.com/x',
    'https://evilscdn.co/x',
    'https://i.scdn.co.evil.com/x',
    'https://i.scdn.co@evil.com/x',
    'https://user:pw@i.scdn.co/x',
    'https://i.scdn.co:8443/x',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'not a url',
    '',
    null,
    undefined,
  ]) {
    assert.equal(validateImageUrl(u), null, String(u));
  }
});

test('isRasterType allows only raster image types', async () => {
  const { isRasterType } = await import('../server/imgproxy.js');
  for (const t of ['image/jpeg', 'image/png', 'image/webp', 'image/gif']) assert.equal(isRasterType(t), true, t);
  for (const t of ['image/svg+xml', 'image/x-icon', 'text/html', '', 'image/']) assert.equal(isRasterType(t), false, t);
});
