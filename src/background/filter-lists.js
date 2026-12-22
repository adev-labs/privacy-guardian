import { FILTER_LISTS, DEFAULT_LIST_TTL_HOURS, MIN_LIST_TTL_HOURS, MAX_LIST_TTL_HOURS, findList } from '../shared/lists.js';
import { parseExpires, parseFilterList } from '../shared/filter-parser.js';
import { listRange } from '../shared/rule-layout.js';
import { availableFor, filterCount, orderForRange, replaceRange } from './dnr.js';
import { loadListState, saveListEntry } from './store.js';

const FETCH_TIMEOUT_MS = 60_000;
const MAX_LIST_BYTES = 40 * 1024 * 1024;
const HOUR = 3600_000;

async function download(list, previous, force) {
  const headers = {};
  if (!force && previous?.etag) headers['If-None-Match'] = previous.etag;
  if (!force && previous?.lastModified) headers['If-Modified-Since'] = previous.lastModified;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(list.url, {
      headers,
      cache: 'no-store',
      credentials: 'omit',
      signal: controller.signal,
    });
    if (response.status === 304) return { notModified: true };
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (Number(response.headers.get('Content-Length')) > MAX_LIST_BYTES) throw new Error('List is too large');
    const text = await response.text();
    // Lists are ASCII, so characters are bytes; this also covers compressed transfers.
    if (text.length > MAX_LIST_BYTES) throw new Error('List is too large');
    return {
      text,
      etag: response.headers.get('ETag'),
      lastModified: response.headers.get('Last-Modified'),
    };
  } catch (error) {
    throw new Error(error.name === 'AbortError' ? 'Download timed out' : error.message);
  } finally {
    clearTimeout(timer);
  }
}

function ttlHours(expires) {
  const hours = expires || DEFAULT_LIST_TTL_HOURS;
  return Math.min(MAX_LIST_TTL_HOURS, Math.max(MIN_LIST_TTL_HOURS, hours));
}

/** Downloads one list, converts it and installs its rules. */
export async function updateList(listId, { force = false } = {}) {
  const list = findList(listId);
  if (!list) throw new Error(`Unknown list: ${listId}`);
  const state = await loadListState();
  const previous = state[listId];
  const now = Date.now();

  let payload;
  try {
    payload = await download(list, previous, force);
  } catch (error) {
    return saveListEntry(listId, { ...previous, checkedAt: now, error: error.message });
  }

  if (payload.notModified && previous?.ruleCount) {
    return saveListEntry(listId, { ...previous, checkedAt: now, error: null });
  }
  if (payload.notModified) return updateList(listId, { force: true });

  const { rules, unsupported, cosmetic } = parseFilterList(payload.text);
  if (rules.length === 0) {
    return saveListEntry(listId, { ...previous, checkedAt: now, error: 'The list contains no usable rules' });
  }

  const range = listRange(list.slot);
  const budget = await availableFor(range);
  const kept = rules.slice(0, budget);
  const { ordered, blockRules } = orderForRange(kept);
  const result = await replaceRange(range, ordered);

  return saveListEntry(listId, {
    updatedAt: now,
    checkedAt: now,
    ruleCount: result.added,
    filterCount: filterCount(kept),
    blockRules: Math.min(blockRules, result.added),
    truncated: filterCount(rules.slice(budget)),
    rejected: result.rejected,
    unsupported,
    cosmetic,
    ttlHours: ttlHours(parseExpires(payload.text)),
    etag: payload.etag,
    lastModified: payload.lastModified,
    error: null,
  });
}

export async function removeList(listId) {
  const list = findList(listId);
  if (!list) return;
  await replaceRange(listRange(list.slot), []);
  await saveListEntry(listId, null);
}

/**
 * IDs of enabled lists to refresh, in slot order: earlier lists get the rule
 * budget first.
 */
export async function listsToUpdate(settings, { onlyDue = false, onlyMissing = false } = {}) {
  const state = await loadListState();
  const now = Date.now();
  return FILTER_LISTS.filter((list) => {
    if (!settings.lists[list.id]) return false;
    const entry = state[list.id];
    if (onlyMissing) return !entry?.ruleCount;
    if (onlyDue) return !entry?.checkedAt || now - entry.checkedAt >= ttlHours(entry.ttlHours) * HOUR;
    return true;
  }).map((list) => list.id);
}

/** Removes rules of lists that are disabled in settings. */
export async function pruneDisabledLists(settings) {
  const state = await loadListState();
  for (const list of FILTER_LISTS) {
    if (!settings.lists[list.id] && state[list.id]) await removeList(list.id);
  }
}
