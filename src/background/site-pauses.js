import { activePauses, pauseUntil } from '../shared/pauses.js';
import { SESSION_RULE_ID, buildPauseRules } from '../shared/rule-layout.js';
import { entriesCovering } from '../shared/settings.js';

const KEY = 'pausedSites';
const ALARM_PREFIX = 'resume-site:';

export function isResumeAlarm(name) {
  return name.startsWith(ALARM_PREFIX);
}

export async function loadPauses() {
  const { [KEY]: stored } = await chrome.storage.session.get(KEY);
  return activePauses(stored);
}

export async function syncPauseRules(pauses) {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: Object.values(SESSION_RULE_ID),
    addRules: buildPauseRules(Object.keys(pauses).sort()),
  });
}

async function savePauses(pauses) {
  await chrome.storage.session.set({ [KEY]: pauses });
}

export async function pauseSite(site, duration) {
  const pauses = await loadPauses();
  pauses[site] = pauseUntil(duration);
  if (pauses[site]) await chrome.alarms.create(ALARM_PREFIX + site, { when: pauses[site] });
  else await chrome.alarms.clear(ALARM_PREFIX + site);
  await savePauses(pauses);
}

/** Removes the pauses covering a hostname; returns true if there were any. */
export async function resumeSite(hostname) {
  const pauses = await loadPauses();
  const covering = entriesCovering(hostname, Object.keys(pauses));
  for (const site of covering) {
    delete pauses[site];
    await chrome.alarms.clear(ALARM_PREFIX + site);
  }
  await savePauses(pauses);
  return covering.length > 0;
}

/** Rewrites storage without expired entries. */
export async function dropExpiredPauses() {
  await savePauses(await loadPauses());
}
