// Spotify request budget for a 24/7 kiosk (development-mode apps have tight
// rolling limits). All intervals live here. DOM-free, unit-tested.
//
// Budget: playing <= ~7/min (6 polls + one after each track end), paused or
// nothing playing 2/min, night 1/min, hidden page 0. User commands add one
// coalesced re-poll each.

export const POLL = {
  PLAYING_MS: 10000, // GET /me/player while playing (progress is interpolated locally)
  PAUSED_MS: 30000, // paused or nothing playing
  NIGHT_MS: 60000, // night mode (dimmed after 10 min without playback)
  END_SLACK_MS: 1000, // extra poll this long after the predicted end of the track
  END_POLLS_PER_TRACK: 2, // a late track change gets one more early look, then normal pacing
  COMMAND_REPOLL_MS: 600, // one re-poll after user commands (coalesced)
  ERROR_MS: 15000, // after a non-429 error
  NETWORK_MS: 10000, // after a network error
  BLOCK_SLACK_MS: 500, // first poll after a rate-limit block ends
  AUDIO_DEBOUNCE_MS: 1500, // helper audio silent <-> sound must hold this long
  AUDIO_MIN_GAP_MS: 5000, // at most one audio-triggered poll per this
  LIBRARY_CACHE_MS: 60000, // queue / playlists / library lists in the record box
  SEARCH_CACHE_MS: 5 * 60000, // search results by query
  HOME_CACHE_MS: 10 * 60000, // search tab landing rows (recent / top / playlists / albums), one request per row
};

/**
 * Delay (ms) until the next GET /me/player, or null = do not poll (page hidden).
 * s: {hidden, blockedMs, night, active, playing, remainingMs (ms to the predicted
 *     track end, or null when no end poll is wanted), error: 'network'|'other'|null}
 */
export function nextPollDelay(s) {
  if (s.hidden) return null;
  if (s.blockedMs > 0) return s.blockedMs + POLL.BLOCK_SLACK_MS;
  let ms;
  if (s.night) ms = POLL.NIGHT_MS;
  else if (s.active && s.playing) ms = POLL.PLAYING_MS;
  else ms = POLL.PAUSED_MS;
  if (s.error === 'network') ms = Math.max(ms, POLL.NETWORK_MS);
  else if (s.error) ms = Math.max(ms, POLL.ERROR_MS);
  if (!s.error && s.playing && Number.isFinite(s.remainingMs) && s.remainingMs >= 0) {
    ms = Math.min(ms, s.remainingMs + POLL.END_SLACK_MS);
  }
  return ms;
}
