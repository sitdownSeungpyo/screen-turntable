// Spotify JSON -> small app objects. DOM-free.

/** Smallest image at least `target` px wide, else the largest available. */
export function pickImage(images, target = 600) {
  if (!Array.isArray(images) || images.length === 0) return '';
  const withW = images.filter((i) => i && i.url);
  if (!withW.length) return '';
  const sorted = withW.slice().sort((a, b) => (a.width || 0) - (b.width || 0));
  const ok = sorted.find((i) => (i.width || 0) >= target);
  return (ok || sorted[sorted.length - 1]).url;
}

/** Track or episode object -> {id, uri, type, name, artists, album, albumId, albumUri, year, albumTracks, image, thumb, durationMs}. */
export function normalizeItem(item) {
  if (!item || typeof item !== 'object') return null;
  const type = item.type === 'episode' ? 'episode' : 'track';
  let images;
  let artists;
  let album;
  let albumId;
  let albumUri = '';
  let date = '';
  let albumTracks = 0;
  if (type === 'episode') {
    date = item.release_date || '';
    images = item.images && item.images.length ? item.images : item.show && item.show.images;
    artists = (item.show && (item.show.publisher || item.show.name)) || '';
    album = (item.show && item.show.name) || '';
    albumId = (item.show && item.show.id) || album;
  } else {
    images = item.album && item.album.images;
    artists = (item.artists || []).map((a) => a && a.name).filter(Boolean).join(', ');
    album = (item.album && item.album.name) || '';
    albumId = (item.album && (item.album.id || item.album.name)) || '';
    albumUri = (item.album && typeof item.album.uri === 'string' && item.album.uri.startsWith('spotify:album:') && item.album.uri) || '';
    date = (item.album && item.album.release_date) || '';
    albumTracks = (item.album && Number(item.album.total_tracks)) || 0;
  }
  return {
    id: item.id || item.uri || '',
    uri: item.uri || '',
    type,
    name: item.name || '제목 없음',
    artists,
    album,
    albumId,
    albumUri,
    year: /^\d{4}/.test(date) ? date.slice(0, 4) : '',
    albumTracks,
    image: pickImage(images, 600),
    thumb: pickImage(images, 250),
    durationMs: Number(item.duration_ms) || 0,
    isLocal: !!item.is_local,
  };
}

export function normalizeDevice(d) {
  if (!d) return null;
  return {
    id: d.id || null,
    name: d.name || '',
    type: d.type || '',
    volume: Number.isFinite(d.volume_percent) ? d.volume_percent : null,
    supportsVolume: d.supports_volume !== false,
    isActive: !!d.is_active,
    isRestricted: !!d.is_restricted,
  };
}

/**
 * GET /me/player -> playback snapshot (json null = 204 nothing active).
 * progressMs is null when Spotify sends progress_ms: null (unknown, not 0).
 */
export function normalizePlayback(json) {
  if (!json) return { active: false, isPlaying: false, progressMs: 0, track: null, device: null, contextUri: null };
  return {
    active: true,
    isPlaying: !!json.is_playing,
    progressMs: json.progress_ms === null || json.progress_ms === undefined ? null : Number(json.progress_ms) || 0,
    track: normalizeItem(json.item),
    device: normalizeDevice(json.device),
    contextUri: (json.context && json.context.uri) || null,
  };
}

/** Prefer a device named "GS66", then any Computer, then any usable device. Null if none. */
export function pickDevice(devices) {
  const list = (devices || []).filter((d) => d && d.id && !d.is_restricted);
  return (
    list.find((d) => /gs66/i.test(d.name || '')) ||
    list.find((d) => (d.type || '').toLowerCase() === 'computer') ||
    list.find((d) => !d.is_restricted) ||
    null
  );
}

export function normalizePlaylist(p, meId) {
  if (!p) return null;
  const total = (p.items && p.items.total) ?? (p.tracks && p.tracks.total) ?? 0;
  return {
    kind: 'playlist',
    id: p.id,
    uri: p.uri,
    name: p.name || '이름 없는 플레이리스트',
    sub: (p.owner && (p.owner.display_name || p.owner.id)) || '',
    image: pickImage(p.images, 250),
    total,
    own: !!(meId && p.owner && p.owner.id === meId),
    collaborative: !!p.collaborative,
  };
}

/** Playlist entry: Feb 2026 renamed `track` -> `item`; accept both. */
export function playlistEntryItem(entry) {
  if (!entry) return null;
  return entry.item || entry.track || null;
}

/** Local files (spotify:local:...) cannot be started through the Web API. */
export function isLocalUri(uri) {
  return typeof uri === 'string' && uri.startsWith('spotify:local:');
}

/** Track/episode -> crate sleeve object. */
export function toSleeve(item) {
  const t = item && item.uri !== undefined && item.artists !== undefined ? item : normalizeItem(item);
  if (!t || !t.uri) return null;
  return { kind: t.type, id: t.id, uri: t.uri, name: t.name, sub: t.artists, image: t.thumb || t.image, track: t };
}

/** Next offset from a paging object, or null. */
export function nextOffset(page, offset, limit) {
  if (!page || !page.next) return null;
  return offset + limit;
}

/** Album (search result) -> sleeve. */
export function albumSleeve(a) {
  if (!a || !a.uri) return null;
  const artists = (a.artists || []).map((x) => x && x.name).filter(Boolean).join(', ');
  const year = /^\d{4}/.test(a.release_date || '') ? a.release_date.slice(0, 4) : '';
  return { kind: 'album', id: a.id, uri: a.uri, name: a.name || '제목 없음', sub: [artists, year].filter(Boolean).join(' · '), image: pickImage(a.images, 250) };
}

/** Artist (search result) -> sleeve. */
export function artistSleeve(a) {
  if (!a || !a.uri) return null;
  return { kind: 'artist', id: a.id, uri: a.uri, name: a.name || '이름 없음', sub: '아티스트', image: pickImage(a.images, 250) };
}

/** GET /search -> {track, album, artist, playlist} sleeve lists (null entries, local files dropped). */
export function normalizeSearch(json, meId) {
  const items = (k) => (json && json[k] && Array.isArray(json[k].items) ? json[k].items : []);
  return {
    track: items('tracks').map((t) => toSleeve(normalizeItem(t))).filter((s) => s && !s.track.isLocal),
    album: items('albums').map(albumSleeve).filter(Boolean),
    artist: items('artists').map(artistSleeve).filter(Boolean),
    playlist: items('playlists').map((p) => (p && p.uri ? normalizePlaylist(p, meId) : null)).filter(Boolean),
  };
}
