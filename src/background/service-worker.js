import { FILTER_LISTS } from '../shared/lists.js';
import { USER_PRIORITY_OFFSET, parseFilterList } from '../shared/filter-parser.js';
import { CUSTOM_RANGE, customRange } from '../shared/rule-layout.js';
import {
  MAX_CUSTOM_FILTERS_LENGTH, applyPatch, entriesCovering, normalizeSettings, normalizeSite,
} from '../shared/settings.js';
import {
  availableFor, countDynamicRules, dynamicRuleLimit, filterCount, orderForRange, replaceRange, syncSystemRules,
} from './dnr.js';
import { listsToUpdate, pruneDisabledLists, removeList, updateList } from './filter-lists.js';
import {
  syncAction, syncActionForTab, syncContentScripts, syncStaticRules, syncWebRtc, webRtcControl,
} from './protections.js';
import { getTabLog, refreshBadges, startRequestLog } from './request-log.js';
import {
  dropExpiredPauses, isResumeAlarm, loadPauses, pauseSite, resumeSite, syncPauseRules,
} from './site-pauses.js';
import { loadCustomState, loadListState, loadSettings, saveCustomState, saveSettings } from './store.js';

const LIST_ALARM = 'filter-lists';

// Every state change goes through one queue so rule updates never interleave.
let tail = Promise.resolve();
function serial(task) {
  const run = tail.then(task, task);
  tail = run.catch(() => {});
  return run;
}

startRequestLog({ isBadgeEnabled: async () => (await loadSettings()).badge });

/** Allowlisted and temporarily paused sites. */
function offSites(settings, pauses) {
  return [...new Set([...settings.allowlist, ...Object.keys(pauses)])];
}

async function applySettings(settings) {
  const pauses = await loadPauses();
  const off = offSites(settings, pauses);
  await syncSystemRules(settings);
  await syncPauseRules(pauses);
  await syncStaticRules(settings);
  await syncContentScripts(settings, off);
  await syncWebRtc(settings);
  await syncAction(settings, off);
}

async function compileCustomFilters(text) {
  const { rules, issues } = parseFilterList(text, {
    priorityOffset: USER_PRIORITY_OFFSET,
    plainHostnames: true,
    collectIssues: true,
  });
  const range = customRange();
  const budget = Math.min(CUSTOM_RANGE.size, await availableFor(range));
  const kept = rules.slice(0, budget);
  const { ordered, blockRules } = orderForRange(kept);
  const result = await replaceRange(range, ordered);
  const state = {
    ruleCount: result.added,
    filterCount: filterCount(kept),
    blockRules: Math.min(blockRules, result.added),
    rejected: result.rejected,
    truncated: filterCount(rules.slice(budget)),
    issues,
  };
  await saveCustomState(state);
  return state;
}

// Lists are queued one by one so settings changes are not held up behind a
// long download.
async function refreshLists(options = {}) {
  let ids;
  try {
    ids = await listsToUpdate(await loadSettings(), options);
  } catch (error) {
    console.warn('Filter lists were not checked:', error);
    return;
  }
  for (const id of ids) {
    await serial(async () => {
      const settings = await loadSettings();
      if (settings.lists[id]) await updateList(id, { force: options.force });
    }).catch((error) => console.warn(`Filter list ${id} was not updated:`, error));
  }
}

async function ensureAlarm() {
  if (!(await chrome.alarms.get(LIST_ALARM))) {
    await chrome.alarms.create(LIST_ALARM, { periodInMinutes: 60, delayInMinutes: 1 });
  }
}

async function getState() {
  const [settings, listState, custom, used, webrtc, pauses] = await Promise.all([
    loadSettings(), loadListState(), loadCustomState(), countDynamicRules(), webRtcControl(), loadPauses(),
  ]);
  return {
    version: chrome.runtime.getManifest().version,
    settings,
    lists: FILTER_LISTS.map((list) => ({ ...list, enabled: settings.lists[list.id], state: listState[list.id] || null })),
    custom,
    rules: { used, limit: dynamicRuleLimit() },
    webrtc,
    pausedSites: Object.entries(pauses).map(([site, until]) => ({ site, until })).sort((a, b) => a.site.localeCompare(b.site)),
  };
}

async function changeSettings(patch) {
  const before = await loadSettings();
  const after = await saveSettings(applyPatch(before, patch));
  await applySettings(after);
  if (before.badge !== after.badge) await refreshBadges();
  for (const list of FILTER_LISTS) {
    if (before.lists[list.id] && !after.lists[list.id]) await removeList(list.id);
  }
  // Newly enabled lists download in the background; the UI follows storage.
  refreshLists({ onlyMissing: true });
  return after;
}

/**
 * Turns protection on for a site (removing every allowlist entry and pause
 * that covers it) or off: for an hour, until the browser restarts, or always,
 * which adds the site to the allowlist.
 */
async function setSiteProtection(site, enabled, duration = 'always') {
  const settings = await loadSettings();
  const host = normalizeSite(site);
  if (!host) throw new Error('Invalid site');
  let allowlist = settings.allowlist;
  if (enabled) {
    const covering = entriesCovering(host, allowlist);
    allowlist = allowlist.filter((s) => !covering.includes(s));
    await resumeSite(host);
  } else if (duration === 'always') {
    allowlist = [...allowlist, host];
    await resumeSite(host);
  } else {
    await pauseSite(host, duration);
  }
  return changeSettings({ allowlist });
}

async function setCustomFilters(text) {
  if (typeof text !== 'string') throw new Error('Filters must be text');
  if (text.length > MAX_CUSTOM_FILTERS_LENGTH) throw new Error('Custom filters are too long');
  const settings = await loadSettings();
  await saveSettings({ ...settings, customFilters: text });
  return compileCustomFilters(text);
}

async function importSettings(data) {
  if (!data || data.app !== 'privacy-guardian' || typeof data.settings !== 'object') {
    throw new Error('This file is not a Privacy Guardian backup');
  }
  const imported = normalizeSettings(data.settings);
  await saveSettings(imported);
  await applySettings(imported);
  await compileCustomFilters(imported.customFilters);
  await pruneDisabledLists(imported);
  refreshLists({ onlyMissing: true });
}

const handlers = {
  getState: () => getState(),
  setSettings: async ({ patch }) => { await changeSettings(patch); return getState(); },
  setSiteProtection: async ({ site, enabled, duration }) => { await setSiteProtection(site, enabled, duration); return getState(); },
  getTabLog: ({ tabId }) => getTabLog(Number(tabId)),
  updateLists: async () => { await refreshLists({ force: true }); return getState(); },
  setCustomFilters: async ({ text }) => { await setCustomFilters(text); return getState(); },
  importSettings: async ({ data }) => { await importSettings(data); return getState(); },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const fromExtensionPage = sender.id === chrome.runtime.id && sender.url?.startsWith(chrome.runtime.getURL(''));
  const handler = fromExtensionPage && message && Object.hasOwn(handlers, message.type) ? handlers[message.type] : null;
  if (!handler) return false;
  const direct = ['getState', 'getTabLog', 'updateLists'].includes(message.type);
  const task = direct ? handler(message) : serial(() => handler(message));
  task.then(
    (result) => sendResponse({ ok: true, result }),
    (error) => sendResponse({ ok: false, error: error.message || String(error) }),
  );
  return true;
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  serial(async () => {
    const settings = await saveSettings(await loadSettings());
    await applySettings(settings);
    await compileCustomFilters(settings.customFilters);
    await ensureAlarm();
    if (reason === 'install') chrome.runtime.openOptionsPage();
  })
    .catch((error) => console.error('Setup failed:', error))
    .then(() => refreshLists({ onlyMissing: true }));
});

chrome.runtime.onStartup.addListener(() => {
  serial(async () => {
    await applySettings(await loadSettings());
    await ensureAlarm();
  }).catch((error) => console.error('Startup sync failed:', error));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === LIST_ALARM) refreshLists({ onlyDue: true });
  if (isResumeAlarm(alarm.name)) {
    serial(async () => {
      await dropExpiredPauses();
      await applySettings(await loadSettings());
    }).catch((error) => console.error('Resuming a paused site failed:', error));
  }
});

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (!change.url && change.status !== 'loading') return;
  Promise.all([loadSettings(), loadPauses()])
    .then(([settings, pauses]) => syncActionForTab(tabId, tab.url, settings, offSites(settings, pauses)))
    .catch(() => {});
});
