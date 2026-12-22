// Sites switched off for a limited time: { [site]: expiresAt }, where 0 means
// "until the browser restarts". Stored in session storage, so a restart always
// turns protection back on.

const PAUSE_DURATIONS = { hour: 60 * 60 * 1000, session: 0 };

export function pauseUntil(duration, now = Date.now()) {
  if (!Object.hasOwn(PAUSE_DURATIONS, duration)) throw new Error('Unknown duration');
  const ms = PAUSE_DURATIONS[duration];
  return ms ? now + ms : 0;
}

/** Drops expired and malformed entries. */
export function activePauses(pauses, now = Date.now()) {
  const out = {};
  if (!pauses || typeof pauses !== 'object') return out;
  for (const [site, until] of Object.entries(pauses)) {
    if (Number.isFinite(until) && (until === 0 || until > now)) out[site] = until;
  }
  return out;
}
