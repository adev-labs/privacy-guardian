import { FILTER_LISTS } from '../shared/lists.js';
import { allowlistEntryFor, normalizeSite } from '../shared/settings.js';
import { CUSTOM_RANGE, listRange, sourceOfRule } from '../shared/rule-layout.js';
import { el, formatNumber, send, timeAgo, untilText } from '../ui/common.js';

const $ = (id) => document.getElementById(id);
const MAX_URLS_PER_HOST = 20;
const SOURCE_NAMES = { core: 'Core trackers', custom: 'Your filters' };
const ELLIPSIS = '\u2026';

let state = null;
let tab = null;
let site = null;
let choosing = false;
let justAllowed = false;

async function currentTab() {
  // ?tabId= lets the popup be opened in a normal tab for debugging.
  const requested = Number(new URLSearchParams(location.search).get('tabId'));
  if (requested) return chrome.tabs.get(requested).catch(() => null);
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  return active || null;
}

function siteFromTab(t) {
  if (!t?.url) return null;
  try {
    const url = new URL(t.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return { hostname: url.hostname, key: normalizeSite(url.hostname) };
  } catch {
    return null;
  }
}

/** Why protection is off on the current site, if it is. */
function siteOff() {
  if (!site) return null;
  const entry = allowlistEntryFor(site.hostname, state.settings.allowlist);
  if (entry) return { kind: 'allowlist', entry };
  const pause = state.pausedSites.find((p) => allowlistEntryFor(site.hostname, [p.site]));
  if (pause) return { kind: 'pause', entry: pause.site, until: pause.until };
  return null;
}

async function matchedSources() {
  let matched;
  try {
    ({ rulesMatchedInfo: matched } = await chrome.declarativeNetRequest.getMatchedRules({ tabId: tab.id }));
  } catch {
    return null; // No activeTab grant (popup opened outside the toolbar) or quota reached.
  }
  const listBySlot = new Map(state.lists.map((l) => [l.slot, l]));
  const counts = new Map();
  for (const { rule } of matched) {
    let source = sourceOfRule(rule.rulesetId, rule.ruleId);
    if (source === null) continue;
    if (typeof source === 'number') {
      const list = listBySlot.get(source);
      if (!list?.state || rule.ruleId - listRange(source).start >= (list.state.blockRules ?? Infinity)) continue;
      source = list.id;
    } else if (source === 'custom' && rule.ruleId - CUSTOM_RANGE.start >= state.custom.blockRules) {
      continue;
    }
    counts.set(source, (counts.get(source) || 0) + 1);
  }
  return counts;
}

function sourceName(source) {
  return SOURCE_NAMES[source] || FILTER_LISTS.find((l) => l.id === source)?.name || source;
}

/**
 * Fits a path and query into max characters. The query is cut first; a path
 * that still does not fit loses its middle, so the file name stays visible.
 * The full URL is in the tooltip.
 */
function fitPath(path, search, max) {
  const full = path + search;
  if (full.length <= max) return full;
  if (path.length + 2 <= max) return `${full.slice(0, max - 1)}${ELLIPSIS}`;
  const suffix = search ? `?${ELLIPSIS}` : '';
  const budget = Math.max(2, max - suffix.length - 1);
  const head = Math.ceil(budget * 0.4);
  return `${path.slice(0, head)}${ELLIPSIS}${path.slice(-(budget - head))}${suffix}`;
}

function splitUrl(url) {
  try {
    const u = new URL(url);
    return { host: u.hostname, path: u.pathname, search: u.search };
  } catch {
    return { host: url, path: '', search: '' };
  }
}

let charWidth = 0;
function measureCharWidth(sample) {
  if (charWidth) return charWidth;
  const probe = el('span', { class: 'log-path', text: '0'.repeat(50) });
  probe.style.cssText = 'position:absolute;visibility:hidden;overflow:visible';
  sample.append(probe);
  charWidth = probe.getBoundingClientRect().width / 50;
  probe.remove();
  return charWidth;
}

/** Shortens the paths of an opened domain to the space left in their rows. */
function fitPaths(group) {
  for (const node of group.querySelectorAll('.log-path')) {
    const row = node.parentElement;
    const space = row.getBoundingClientRect().right - node.getBoundingClientRect().left;
    const perChar = measureCharWidth(row);
    if (space <= 0 || !perChar) continue;
    const { path, search } = node.dataset;
    let max = Math.floor(space / perChar);
    node.textContent = fitPath(path, search, max);
    // Characters such as the ellipsis may be wider than the measured digit.
    while (node.scrollWidth > node.clientWidth && max > 4) {
      max -= 1;
      node.textContent = fitPath(path, search, max);
    }
  }
}

function renderLog(log) {
  const hosts = new Map();
  for (const entry of log.entries) {
    const { host, path, search } = splitUrl(entry.url);
    const group = hosts.get(host) || { count: 0, items: [] };
    group.count += entry.count;
    group.items.push({ ...entry, path, search });
    hosts.set(host, group);
  }
  const rows = [...hosts.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .map(([host, group]) => el('details', {
      class: 'log-host',
      // Widths are known only once the group is open.
      ontoggle: (event) => { if (event.target.open) fitPaths(event.target); },
    },
    el('summary', {}, el('span', { class: 'log-name', text: host }), el('span', { class: 'log-count', text: formatNumber(group.count) })),
    el('ul', {}, group.items.slice(0, MAX_URLS_PER_HOST).map((item) => el('li', { title: item.url },
      el('span', { class: 'log-type', text: item.type.replace('xmlhttprequest', 'xhr').replace('_frame', '') }),
      el('span', { class: 'log-path', 'data-path': item.path || '/', 'data-search': item.search, text: item.path || '/' }))))));
  $('log-list').replaceChildren(...rows);
  $('log').hidden = rows.length === 0;
}

async function renderBlocked(isProtected) {
  const box = $('blocked');
  if (!isProtected || !tab) {
    box.hidden = true;
    return;
  }
  const [log, counts] = await Promise.all([
    send('getTabLog', { tabId: tab.id }).catch(() => null),
    matchedSources(),
  ]);
  if (!log && !counts) {
    box.hidden = true;
    return;
  }
  const cleaned = counts?.get('linkCleaning') || 0;
  counts?.delete('linkCleaning');
  const total = log ? log.total : [...counts.values()].reduce((a, b) => a + b, 0);
  $('count').textContent = formatNumber(total);
  $('count-label').textContent = total === 1 ? 'request blocked on this page' : 'requests blocked on this page';
  const items = [...(counts || new Map()).entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([source, n]) => el('li', {}, sourceName(source), el('b', { text: formatNumber(n) })));
  if (cleaned) items.push(el('li', {}, 'Links cleaned', el('b', { text: formatNumber(cleaned) })));
  $('sources').replaceChildren(...items);
  if (log) renderLog(log);
  box.hidden = false;
}

function listsSummary() {
  const enabled = state.lists.filter((l) => l.enabled);
  if (enabled.length === 0) return 'Core list only';
  const updated = enabled.map((l) => l.state?.updatedAt).filter(Boolean);
  if (updated.length === 0) return 'Downloading filter lists…';
  return `Lists updated ${timeAgo(Math.min(...updated))}`;
}

function statusText(paused, off) {
  if (paused) return 'Paused everywhere';
  if (!off) return 'Protected';
  if (off.kind === 'allowlist') return 'Off: in Allowed sites';
  return `Off ${untilText(off.until)}`;
}

function noteText(off) {
  if (!off) return null;
  if (off.kind === 'allowlist' && justAllowed) return 'Added to Allowed sites.';
  if (off.entry !== site.key) return `Turned off for all of ${off.entry}.`;
  return null;
}

function render() {
  const { settings } = state;
  const paused = settings.paused;
  document.body.classList.toggle('is-paused', paused);
  $('paused').hidden = !paused;
  $('pause').setAttribute('aria-pressed', String(paused));
  $('pause').title = paused ? 'Resume protection' : 'Pause protection everywhere';

  $('fingerprint').checked = settings.fingerprint;
  $('linkCleaning').checked = settings.linkCleaning;
  $('fingerprint').disabled = paused;
  $('linkCleaning').disabled = paused;
  $('lists-status').textContent = listsSummary();

  $('unavailable').hidden = Boolean(site);
  $('site').hidden = !site;
  let isProtected = false;
  if (site) {
    const off = siteOff();
    isProtected = !paused && !off;
    $('host').textContent = site.hostname.replace(/^www\./, '');
    $('host').title = site.hostname;
    $('site-toggle').checked = !off && !choosing;
    $('site-toggle').disabled = paused;
    $('turn-off').hidden = !choosing;
    const status = $('site-status');
    status.textContent = statusText(paused, off);
    status.classList.toggle('off', !isProtected);
    const note = noteText(off);
    $('site-note').hidden = !note || choosing;
    $('site-note-text').textContent = note || '';
    $('undo').hidden = !(off?.kind === 'allowlist' && justAllowed);
  }
  $('logo').classList.toggle('off', site ? !isProtected : paused);
  renderBlocked(isProtected && !choosing);
}

async function act(promise) {
  try {
    state = await promise;
  } catch (error) {
    $('lists-status').textContent = error.message;
  }
  render();
}

async function setSite(enabled, duration) {
  choosing = false;
  justAllowed = !enabled && duration === 'always';
  await act(send('setSiteProtection', { site: site.hostname, enabled, duration }));
  if (tab) chrome.tabs.reload(tab.id);
}

async function init() {
  tab = await currentTab();
  site = siteFromTab(tab);
  state = await send('getState');
  render();

  $('pause').addEventListener('click', () => act(send('setSettings', { patch: { paused: !state.settings.paused } })));
  $('resume').addEventListener('click', () => act(send('setSettings', { patch: { paused: false } })));

  $('site-toggle').addEventListener('change', (event) => {
    if (event.target.checked) {
      if (choosing) {
        choosing = false;
        render();
      } else {
        setSite(true);
      }
      return;
    }
    choosing = true;
    render();
    document.querySelector('.choice').focus();
  });

  for (const button of document.querySelectorAll('.choice')) {
    button.addEventListener('click', () => setSite(false, button.dataset.duration));
  }

  $('turn-off-cancel').addEventListener('click', () => {
    choosing = false;
    render();
  });

  $('undo').addEventListener('click', () => setSite(true));

  for (const key of ['fingerprint', 'linkCleaning']) {
    $(key).addEventListener('change', async (event) => {
      await act(send('setSettings', { patch: { [key]: event.target.checked } }));
      $('reload-hint').hidden = !site;
    });
  }

  $('reload').addEventListener('click', () => {
    if (tab) chrome.tabs.reload(tab.id);
    $('reload-hint').hidden = true;
  });

  $('settings').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });

  // The popup stays open while the page reloads after a change.
  chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (tabId === tab?.id && change.status === 'complete') render();
  });
}

init();
