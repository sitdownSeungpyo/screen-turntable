// Entry: localhost -> 127.0.0.1 redirect (Spotify only accepts the loopback
// IP), OAuth callback, onboarding vs main turntable, demo mode.

import { App } from './app.js';
import { handleCallback, getClientId, isLoggedIn, scheduleRefresh } from './auth.js';
import { showOnboarding } from './ui/onboarding.js';

async function boot() {
  const params = new URLSearchParams(location.search);
  if (params.get('demo') === '1') {
    const app = new App({
      demo: true, empty: params.get('empty') === '1', noscope: params.get('noscope') === '1', mpris: params.get('mpris') === '1',
    });
    window.lpDemo = app; // demo only: handle for manual inspection in devtools
    app.start();
    return;
  }
  if (params.get('expired') === '1') {
    history.replaceState(null, '', '/');
    showOnboarding('로그인이 만료되었어요. 다시 로그인해 주세요.');
    return;
  }
  if (location.pathname === '/callback') {
    const res = await handleCallback(params);
    history.replaceState(null, '', '/');
    if (!res.ok && !(getClientId() && isLoggedIn())) {
      showOnboarding(res.message);
      return;
    }
    // A cancelled re-login (new permissions) keeps the existing login working.
    if (!res.ok) sessionStorage.setItem('lp.notice', res.message);
  }
  if (!getClientId() || !isLoggedIn()) {
    showOnboarding();
    return;
  }
  scheduleRefresh();
  new App().start();
}

const host = location.hostname;
if (host === 'localhost' || host === '[::1]') {
  location.replace(location.href.replace(location.host, `127.0.0.1${location.port ? `:${location.port}` : ''}`));
} else {
  boot();
}
