// Host-header allowlist (DNS-rebinding guard): only loopback names with the exact listening port.

/** True if the Host header value is 127.0.0.1:<port>, localhost:<port> or [::1]:<port> (case-insensitive). */
export function isAllowedHost(host, port) {
  if (typeof host !== 'string') return false;
  const h = host.toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}` || h === `[::1]:${port}`;
}

/** True if the Origin header is exactly http://127.0.0.1:<port>, http://localhost:<port> or http://[::1]:<port>. */
export function isAllowedOrigin(origin, port) {
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}` || origin === `http://[::1]:${port}`;
}

/**
 * Gate for read-only GET endpoints a foreign page could otherwise trigger: refuses a present Sec-Fetch-Site other
 * than same-origin/none, and a present Origin that is not ours. Absent headers (curl, launcher) pass.
 */
export function isAllowedFetch(headers, port) {
  const site = headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  const origin = headers.origin;
  return origin === undefined || isAllowedOrigin(origin, port);
}
