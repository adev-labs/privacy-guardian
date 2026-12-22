// Records the requests blocked in each tab, for the popup and the toolbar
// badge. webRequest is only observed, never used to block, and the log is kept
// in session storage: it is never sent anywhere and is gone when the browser
// closes. Chrome reports requests blocked by any extension the same way, so
// the log includes those of other content blockers too.

const BLOCKED = 'net::ERR_BLOCKED_BY_CLIENT';
const PREFIX = 'log:';
const MAX_ENTRIES = 500;
const MAX_URL_LENGTH = 1000;
const FLUSH_DELAY = 250;

const logs = new Map();
const dirty = new Set();
let flushTimer = null;
let badgeEnabled = async () => true;
let badgeQueue = Promise.resolve();

const emptyLog = () => ({ total: 0, entries: [] });

function load(tabId) {
  if (!logs.has(tabId)) {
    const key = PREFIX + tabId;
    logs.set(tabId, chrome.storage.session.get(key).then((data) => data[key] || emptyLog(), () => emptyLog()));
  }
  return logs.get(tabId);
}

function badgeText(total) {
  if (!total) return '';
  return total > 999 ? '999+' : String(total);
}

async function setBadge(tabId, total, enabled) {
  try {
    await chrome.action.setBadgeText({ tabId, text: enabled ? badgeText(total) : '' });
  } catch {
    // The tab closed in the meantime.
  }
}

// Badge updates run one at a time and read the setting when they run, so an
// older update cannot overwrite a newer one.
function updateBadges(tabIds) {
  badgeQueue = badgeQueue.then(async () => {
    const enabled = await badgeEnabled();
    await Promise.all(tabIds.map(async (tabId) => setBadge(tabId, (await load(tabId)).total, enabled)));
  }).catch(() => {});
  return badgeQueue;
}

async function flush() {
  flushTimer = null;
  const tabIds = [...dirty];
  dirty.clear();
  await Promise.all(tabIds.map(async (tabId) => {
    await chrome.storage.session.set({ [PREFIX + tabId]: await load(tabId) }).catch(() => {});
  }));
  await updateBadges(tabIds);
}

function markDirty(tabId) {
  dirty.add(tabId);
  flushTimer ??= setTimeout(flush, FLUSH_DELAY);
}

function reset(tabId) {
  logs.set(tabId, Promise.resolve(emptyLog()));
  markDirty(tabId);
}

async function record({ tabId, url, type, error, documentLifecycle }) {
  if (error !== BLOCKED || tabId < 0 || documentLifecycle === 'prerender') return;
  const log = await load(tabId);
  log.total += 1;
  const short = url.slice(0, MAX_URL_LENGTH);
  const entry = log.entries.find((e) => e.url === short);
  if (entry) entry.count += 1;
  else if (log.entries.length < MAX_ENTRIES) log.entries.push({ url: short, type, count: 1 });
  markDirty(tabId);
}

/** Must be called synchronously when the service worker starts. */
export function startRequestLog({ isBadgeEnabled }) {
  badgeEnabled = isBadgeEnabled;
  const urls = ['<all_urls>'];
  chrome.webRequest.onBeforeRequest.addListener((details) => {
    if (details.tabId >= 0 && details.documentLifecycle !== 'prerender') reset(details.tabId);
  }, { urls, types: ['main_frame'] });
  chrome.webRequest.onErrorOccurred.addListener((details) => { record(details); }, { urls });
  chrome.tabs.onRemoved.addListener((tabId) => {
    logs.delete(tabId);
    dirty.delete(tabId);
    chrome.storage.session.remove(PREFIX + tabId).catch(() => {});
  });
}

export async function getTabLog(tabId) {
  const { total, entries } = await load(tabId);
  return { total, entries: entries.map((e) => ({ ...e })) };
}

/** Re-applies badge text to every tab, after the badge setting changes. */
export async function refreshBadges() {
  const tabs = await chrome.tabs.query({});
  await updateBadges(tabs.map((tab) => tab.id));
}
