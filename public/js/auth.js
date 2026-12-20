// Spotify Authorization Code with PKCE, entirely in the browser (no secret).

import { randomString, challengeFromVerifier } from './lib/pkce.js';
import { Emitter } from './lib/util.js';

const AUTHORIZE = 'https://accounts.spotify.com/authorize';
const TOKEN = 'https://accounts.spotify.com/api/token';

export const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-recently-played',
  'user-top-read',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-library-read',
  'user-library-modify',
  'playlist-modify-private',
  'playlist-modify-public',
].join(' ');

const K = {
  clientId: 'lp.clientId',
  refresh: 'lp.refreshToken',
  access: 'lp.accessToken',
  expires: 'lp.expiresAt',
  scope: 'lp.scope',
  verifier: 'lp.pkceVerifier',
  state: 'lp.pkceState',
};

export const authEvents = new Emitter();

export class AuthError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const ls = {
  get: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      // ignore: storage unavailable
    }
  },
  del: (k) => {
    try {
      localStorage.removeItem(k);
    } catch {
      // ignore: storage unavailable
    }
  },
};

export const redirectUri = () => location.origin + '/callback';

export const getClientId = () => ls.get(K.clientId) || '';
export function setClientId(id) {
  ls.set(K.clientId, id.trim());
}
export function isValidClientId(id) {
  return /^[0-9a-f]{32}$/i.test((id || '').trim());
}
export const isLoggedIn = () => !!ls.get(K.refresh);

/**
 * False only when the stored token is known to lack `scope` (logged in before a
 * feature was added). Unknown (no scope stored yet) counts as true; Spotify's
 * 403 then tells.
 */
export function hasScope(scope) {
  const granted = ls.get(K.scope);
  return granted === null || granted.split(' ').includes(scope);
}

export async function beginLogin() {
  const clientId = getClientId();
  const verifier = randomString(64);
  const state = randomString(24);
  ls.set(K.verifier, verifier);
  ls.set(K.state, state);
  const challenge = await challengeFromVerifier(verifier);
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    scope: SCOPES,
    redirect_uri: redirectUri(),
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
  location.assign(`${AUTHORIZE}?${q}`);
}

/** Handle /callback?code=..&state=.. Returns {ok, message}. */
export async function handleCallback(params) {
  const error = params.get('error');
  const code = params.get('code');
  const state = params.get('state');
  const expected = ls.get(K.state);
  const verifier = ls.get(K.verifier);
  ls.del(K.state);
  ls.del(K.verifier);
  if (error) {
    return {
      ok: false,
      message: error === 'access_denied' ? '로그인이 취소되었어요. 다시 시도해 주세요.' : `로그인 오류: ${error}`,
    };
  }
  if (!code) return { ok: false, message: '로그인 응답에 코드가 없어요.' };
  if (!expected || state !== expected || !verifier) {
    return { ok: false, message: '로그인 상태 확인에 실패했어요(state 불일치). 다시 로그인해 주세요.' };
  }
  try {
    const tok = await tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri(),
      client_id: getClientId(),
      code_verifier: verifier,
    });
    storeTokens(tok);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: `토큰 발급 실패: ${e.message}` };
  }
}

async function tokenRequest(body) {
  let res;
  try {
    res = await fetch(TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    // TimeoutError / AbortError / offline
    throw new AuthError('network', '네트워크 오류');
  }
  let text;
  try {
    text = await res.text();
  } catch {
    throw new AuthError('network', '네트워크 오류');
  }
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  if (!res.ok) {
    const code = (data && data.error) || `http_${res.status}`;
    throw new AuthError(code, (data && data.error_description) || code);
  }
  if (!data || !data.access_token) throw new AuthError(`http_${res.status}`, '토큰 응답이 올바르지 않아요');
  return data;
}

function storeTokens(tok) {
  ls.set(K.access, tok.access_token);
  ls.set(K.expires, String(Date.now() + (tok.expires_in || 3600) * 1000));
  if (tok.refresh_token) ls.set(K.refresh, tok.refresh_token);
  if (typeof tok.scope === 'string') ls.set(K.scope, tok.scope);
  scheduleRefresh();
}

let refreshing = null;
let refreshTimer = null;

async function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    let rt = ls.get(K.refresh);
    if (!rt) {
      authEvents.emit('logout', { reason: 'no_refresh' });
      throw new AuthError('no_refresh', '로그인이 필요해요');
    }
    for (let attempt = 0; ; attempt++) {
      try {
        const tok = await tokenRequest({ grant_type: 'refresh_token', refresh_token: rt, client_id: getClientId() });
        storeTokens(tok);
        return tok.access_token;
      } catch (e) {
        if (e.code === 'invalid_grant' || e.code === 'invalid_client') {
          // Another tab may have rotated the refresh token meanwhile: retry once with it.
          const now = ls.get(K.refresh);
          if (e.code === 'invalid_grant' && attempt === 0 && now && now !== rt) {
            rt = now;
            continue;
          }
          logout();
          authEvents.emit('logout', { reason: e.code });
        }
        throw e;
      }
    }
  })();
  try {
    return await refreshing;
  } finally {
    refreshing = null;
  }
}

/**
 * Valid access token; refreshes ~60 s before expiry, or when forced after a
 * 401. A forced call passes the token that got the 401: if the stored token is
 * already a different, fresh one (refreshed by a parallel request), use it.
 */
export async function getAccessToken(force = false, staleToken = null) {
  const access = ls.get(K.access);
  const exp = Number(ls.get(K.expires) || 0);
  const fresh = access && Date.now() < exp - 60000;
  if (fresh && (!force || (staleToken && access !== staleToken))) return access;
  return refresh();
}

export function scheduleRefresh() {
  if (refreshTimer) clearTimeout(refreshTimer);
  const exp = Number(ls.get(K.expires) || 0);
  if (!exp || !ls.get(K.refresh)) return;
  const wait = Math.max(5000, exp - Date.now() - 60000);
  refreshTimer = setTimeout(() => {
    refresh().catch(() => {
      // Retry later (offline etc.); a forced refresh on 401 also covers this.
      refreshTimer = setTimeout(scheduleRefresh, 30000);
    });
  }, wait);
}

export function logout() {
  if (refreshTimer) clearTimeout(refreshTimer);
  ls.del(K.access);
  ls.del(K.refresh);
  ls.del(K.expires);
  ls.del(K.scope);
}

export function resetClientId() {
  logout();
  ls.del(K.clientId);
}
