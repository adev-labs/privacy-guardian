// Dynamic rule ID layout and the rules derived directly from settings.
//
//   1          global pause (allowAllRequests, highest priority)
//   2          allowlisted sites (allowAllRequests)
//   3          link cleaning (query parameter removal)
//   4          Global Privacy Control request header
//   1000+      user filters
//   N * 100000 filter list in slot N
//
// Session rules (cleared when the browser closes):
//
//   1          sites switched off for a limited time

import { RESOURCE_TYPES } from './filter-parser.js';

export const STATIC_RULESET_ID = 'core';

export const RULE_ID = { pause: 1, allowlist: 2, linkCleaning: 3, gpc: 4 };
export const SYSTEM_RULE_IDS = Object.values(RULE_ID);
export const SESSION_RULE_ID = { pausedSites: 1 };

export const CUSTOM_RANGE = { start: 1000, size: 9000 };
export const LIST_RANGE_SIZE = 100_000;

export const PRIORITY_ALLOWLIST = 9000;
const PRIORITY_PAUSE = 10_000;

// Rules Chrome allows in total for dynamic rules when the browser does not
// report a value. Chrome 121+ reports 30,000.
export const FALLBACK_DYNAMIC_RULE_LIMIT = 5000;
// Headroom kept free for system rules.
export const RESERVED_RULES = 20;

export const TRACKING_PARAMS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'utm_name', 'utm_reader', 'utm_referrer', 'utm_social', 'utm_social-type',
  'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'srsltid',
  'fbclid', 'msclkid', 'twclid', 'ttclid', 'li_fat_id', 'igshid', 'epik',
  'mc_cid', 'mc_eid', '_hsenc', '_hsmi', '__hssc', '__hstc', '__hsfp', 'hsCtaTracking',
  'mkt_tok', 'yclid', 'ysclid', '_openstat', 'oly_anon_id', 'oly_enc_id',
  'vero_id', 'wickedid', 'rb_clickid', 's_cid',
];

export function listRange(slot) {
  const start = slot * LIST_RANGE_SIZE;
  return { start, end: start + LIST_RANGE_SIZE };
}

export function inRange(id, range) {
  return id >= range.start && id < range.end;
}

export function customRange() {
  return { start: CUSTOM_RANGE.start, end: CUSTOM_RANGE.start + CUSTOM_RANGE.size };
}

export function withIds(rules, startId) {
  return rules.map((rule, index) => ({ id: startId + index, ...rule }));
}

/** Rules that follow from settings alone; ordered by ID. */
export function buildSystemRules(settings) {
  const rules = [];
  if (settings.paused) {
    rules.push({
      id: RULE_ID.pause,
      priority: PRIORITY_PAUSE,
      action: { type: 'allowAllRequests' },
      condition: { resourceTypes: ['main_frame', 'sub_frame'] },
    });
  }
  if (settings.allowlist.length > 0) {
    rules.push({
      id: RULE_ID.allowlist,
      priority: PRIORITY_ALLOWLIST,
      action: { type: 'allowAllRequests' },
      condition: { requestDomains: [...settings.allowlist], resourceTypes: ['main_frame'] },
    });
  }
  if (settings.linkCleaning) {
    rules.push({
      id: RULE_ID.linkCleaning,
      priority: 1,
      action: {
        type: 'redirect',
        redirect: { transform: { queryTransform: { removeParams: [...TRACKING_PARAMS] } } },
      },
      // Chrome skips the redirect when the transform leaves the URL unchanged,
      // so matching every URL with a query string is enough (and avoids
      // Chrome's 2 KB limit on compiled regex rules).
      condition: {
        urlFilter: '?',
        resourceTypes: ['main_frame', 'sub_frame'],
      },
    });
  }
  if (settings.gpc) {
    rules.push({
      id: RULE_ID.gpc,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [{ header: 'Sec-GPC', operation: 'set', value: '1' }],
      },
      condition: { resourceTypes: [...RESOURCE_TYPES] },
    });
  }
  return rules;
}

/** Session rules for sites switched off for a limited time. */
export function buildPauseRules(sites) {
  if (sites.length === 0) return [];
  return [{
    id: SESSION_RULE_ID.pausedSites,
    priority: PRIORITY_ALLOWLIST,
    action: { type: 'allowAllRequests' },
    condition: { requestDomains: [...sites], resourceTypes: ['main_frame'] },
  }];
}

/**
 * Maps a matched rule (from declarativeNetRequest.getMatchedRules) to the
 * source that produced it: 'core', 'custom', 'linkCleaning', a list slot
 * number, or null for rules that do not block anything.
 */
export function sourceOfRule(rulesetId, ruleId) {
  if (rulesetId === STATIC_RULESET_ID) return 'core';
  if (rulesetId !== '_dynamic') return null; // '_session' holds only allow rules.
  if (ruleId === RULE_ID.linkCleaning) return 'linkCleaning';
  if (SYSTEM_RULE_IDS.includes(ruleId)) return null;
  if (inRange(ruleId, customRange())) return 'custom';
  if (ruleId >= LIST_RANGE_SIZE) return Math.floor(ruleId / LIST_RANGE_SIZE);
  return null;
}
