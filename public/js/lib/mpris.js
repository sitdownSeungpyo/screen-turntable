// MPRIS events (Spotify desktop app on this computer, via the helper WebSocket) -> what the page shows.
// They cost no Web API request; the page shows the change at once and confirms it with one poll. DOM-free.

export const MPRIS = {
  CONFIRM_MS: 700, // the confirming GET /me/player this long after an MPRIS change
  MIN_GAP_MS: 3000, // at most one MPRIS-triggered poll per this
  GRACE_MS: 2500, // a poll this soon that still shows the state before the change is Web API lag: look once more
};

/** Playing / Paused with a Spotify track: the only events the page acts on. */
export function isUsable(ev) {
  return !!ev && (ev.status === 'Playing' || ev.status === 'Paused') && typeof ev.trackUri === 'string' && ev.trackUri.startsWith('spotify:track:');
}

/**
 * What to do with an MPRIS event.
 * ev: the new event; prev: the previous one this page saw (undefined = this is the first after connecting);
 * shown: {trackUri, isPlaying} the page shows now; busy: a user command is in flight or its optimistic hold is
 * active (the command's own re-poll will settle it).
 * -> {track: show ev's track, playing: true|false|null (null = leave), confirm: ask for one confirming poll}
 *
 * Only a change between two events counts: the first event after connecting (e.g. the desktop app idle on an old
 * track while a phone plays something else) and repeats are ignored, so a stale desktop app never overrides polls.
 */
export function decideMpris({ ev, prev, shown, busy }) {
  const none = { track: false, playing: null, confirm: false };
  if (!isUsable(ev) || prev === undefined || busy) return none;
  if (isUsable(prev)) {
    if (prev.trackUri === ev.trackUri && prev.status === ev.status) return none;
  } else if (ev.status !== 'Playing') {
    return none; // the app just appeared (or the bridge reconnected) paused: nothing new happened
  }
  const playing = ev.status === 'Playing';
  const track = ev.trackUri !== (shown && shown.trackUri);
  const statusDiff = playing !== !!(shown && shown.isPlaying);
  if (!track && !statusDiff) return none;
  return { track, playing, confirm: true };
}

/** MPRIS event -> the player's track object (normalizeItem shape). Keeps album details from `current` when the album is the same. */
export function mprisTrack(ev, current) {
  const id = ev.trackUri.slice('spotify:track:'.length);
  const sameAlbum = !!current && !!ev.album && current.album === ev.album && (!ev.artUrl || current.image === ev.artUrl);
  return {
    id,
    uri: ev.trackUri,
    type: 'track',
    name: ev.title || '제목 없음',
    artists: (ev.artists || []).join(', '),
    album: ev.album || '',
    albumId: sameAlbum ? current.albumId : `mpris:${ev.album || ''}|${ev.artUrl || ''}`,
    year: sameAlbum ? current.year : '',
    albumTracks: sameAlbum ? current.albumTracks : 0,
    image: ev.artUrl || '',
    thumb: ev.artUrl || '',
    durationMs: Number(ev.lengthMs) || 0,
    isLocal: false,
    fromMpris: true,
  };
}
