import { FILTER_LISTS } from './lists.js';
import { toAsciiHost } from './filter-parser.js';

export const MAX_CUSTOM_FILTERS_LENGTH = 200_000;
const MAX_ALLOWLIST = 1000;

export function defaultSettings() {
  return {
    paused: false,
    lists: Object.fromEntries(FILTER_LISTS.map((l) => [l.id, l.enabledByDefault])),
    linkCleaning: true,
    gpc: true,
    webrtc: true,
    fingerprint: false,
    badge: true,
    allowlist: [],
    customFilters: '',
  };
}

const BOOLEAN_KEYS = ['paused', 'linkCleaning', 'gpc', 'webrtc', 'fingerprint', 'badge'];

/**
 * Accepts a hostname or URL typed by a user and returns the site key used in
 * the allowlist: lower-case ASCII hostname without a leading "www.".
 */
export function normalizeSite(input) {
  let value = String(input ?? '').trim();
  if (!value) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      value = url.hostname;
    } catch {
      return null;
    }
  } else {
    value = value.replace(/[/?#:].*$/, '');
  }
  const host = toAsciiHost(value.replace(/^\[|\]$/g, ''));
  if (!host || !host.includes('.') && host !== 'localhost') return null;
  return host.replace(/^www\./, '');
}

/** True when the hostname equals an allowlisted site or is a subdomain of one. */
export function isAllowlisted(hostname, allowlist) {
  const host = String(hostname || '').toLowerCase();
  return allowlist.some((site) => host === site || host.endsWith(`.${site}`));
}

/** Returns the allowlist entry covering the hostname, if any. */
export function allowlistEntryFor(hostname, allowlist) {
  const host = String(hostname || '').toLowerCase();
  return allowlist.find((site) => host === site || host.endsWith(`.${site}`)) || null;
}

/** Every entry that covers the hostname: the site itself and its parent domains. */
export function entriesCovering(hostname, sites) {
  const host = String(hostname || '').toLowerCase();
  return sites.filter((site) => host === site || host.endsWith(`.${site}`));
}

/** Repairs stored or imported settings: unknown keys are dropped, bad values reset. */
export function normalizeSettings(raw) {
  const defaults = defaultSettings();
  const input = raw && typeof raw === 'object' ? raw : {};
  const out = { ...defaults };

  for (const key of BOOLEAN_KEYS) {
    if (typeof input[key] === 'boolean') out[key] = input[key];
  }

  out.lists = { ...defaults.lists };
  if (input.lists && typeof input.lists === 'object') {
    for (const id of Object.keys(defaults.lists)) {
      if (typeof input.lists[id] === 'boolean') out.lists[id] = input.lists[id];
    }
  }

  if (Array.isArray(input.allowlist)) {
    const sites = input.allowlist.map(normalizeSite).filter(Boolean);
    out.allowlist = [...new Set(sites)].sort().slice(0, MAX_ALLOWLIST);
  }

  if (typeof input.customFilters === 'string') {
    out.customFilters = input.customFilters.slice(0, MAX_CUSTOM_FILTERS_LENGTH);
  }

  return out;
}

/** Applies a partial update coming from the UI. */
export function applyPatch(settings, patch) {
  const next = { ...settings, lists: { ...settings.lists } };
  if (!patch || typeof patch !== 'object') return next;
  for (const key of BOOLEAN_KEYS) {
    if (typeof patch[key] === 'boolean') next[key] = patch[key];
  }
  if (patch.lists && typeof patch.lists === 'object') {
    for (const id of Object.keys(next.lists)) {
      if (typeof patch.lists[id] === 'boolean') next.lists[id] = patch.lists[id];
    }
  }
  if (Array.isArray(patch.allowlist)) next.allowlist = patch.allowlist;
  return normalizeSettings(next);
}
