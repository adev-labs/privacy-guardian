import { defaultSettings, normalizeSettings } from '../shared/settings.js';

const KEYS = { settings: 'settings', lists: 'listState', custom: 'customState' };

export async function loadSettings() {
  const data = await chrome.storage.local.get(KEYS.settings);
  return data[KEYS.settings] ? normalizeSettings(data[KEYS.settings]) : defaultSettings();
}

export async function saveSettings(settings) {
  const normalized = normalizeSettings(settings);
  await chrome.storage.local.set({ [KEYS.settings]: normalized });
  return normalized;
}

/** Per-list download state: { [listId]: { updatedAt, checkedAt, ruleCount, ... } } */
export async function loadListState() {
  const data = await chrome.storage.local.get(KEYS.lists);
  return data[KEYS.lists] || {};
}

export async function saveListEntry(listId, entry) {
  const state = await loadListState();
  if (entry) state[listId] = entry;
  else delete state[listId];
  await chrome.storage.local.set({ [KEYS.lists]: state });
  return state;
}

/** Result of the last user filter compile: { ruleCount, blockRules, issues, truncated } */
export async function loadCustomState() {
  const data = await chrome.storage.local.get(KEYS.custom);
  return data[KEYS.custom] || { ruleCount: 0, blockRules: 0, issues: [], truncated: 0 };
}

export async function saveCustomState(state) {
  await chrome.storage.local.set({ [KEYS.custom]: state });
}
