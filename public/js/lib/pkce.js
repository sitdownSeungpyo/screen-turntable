// PKCE helpers (RFC 7636). Uses WebCrypto: works in browsers and node >= 20.

const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'; // 64 -> no modulo bias

export function randomString(length = 64, cryptoObj = globalThis.crypto) {
  const bytes = new Uint8Array(length);
  cryptoObj.getRandomValues(bytes);
  let s = '';
  for (let i = 0; i < length; i++) s += CHARS[bytes[i] & 63];
  return s;
}

export function base64url(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function challengeFromVerifier(verifier, cryptoObj = globalThis.crypto) {
  const data = new TextEncoder().encode(verifier);
  const digest = await cryptoObj.subtle.digest('SHA-256', data);
  return base64url(digest);
}
