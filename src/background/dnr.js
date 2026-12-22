import {
  FALLBACK_DYNAMIC_RULE_LIMIT, RESERVED_RULES, SYSTEM_RULE_IDS, buildSystemRules, inRange, withIds,
} from '../shared/rule-layout.js';

const MAX_REJECTED = 500;

export function dynamicRuleLimit() {
  return chrome.declarativeNetRequest.MAX_NUMBER_OF_DYNAMIC_RULES || FALLBACK_DYNAMIC_RULE_LIMIT;
}

/** Number of dynamic rules a range may use, given everything else installed. */
export async function availableFor(range) {
  const current = await chrome.declarativeNetRequest.getDynamicRules();
  const others = current.filter((rule) => !inRange(rule.id, range)).length;
  return Math.max(0, dynamicRuleLimit() - RESERVED_RULES - others);
}

/**
 * Puts block rules before allow rules so the UI can tell them apart by ID,
 * and returns how many block rules lead the list.
 */
export function orderForRange(rules) {
  const blocks = rules.filter((r) => r.action.type === 'block');
  const others = rules.filter((r) => r.action.type !== 'block');
  return { ordered: [...blocks, ...others], blockRules: blocks.length };
}

/**
 * Replaces every dynamic rule in the ID range with the given rules.
 * If Chrome rejects the batch, the rules are added in halves until the
 * invalid ones are isolated, so one bad rule cannot disable a whole list.
 */
export async function replaceRange(range, rules) {
  const current = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = current.filter((rule) => inRange(rule.id, range)).map((rule) => rule.id);
  const addRules = withIds(rules, range.start);

  try {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
    return { added: addRules.length, rejected: 0 };
  } catch (error) {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
    let added = 0;
    let rejected = 0;
    const tryAdd = async (batch) => {
      if (rejected > MAX_REJECTED) return;
      try {
        await chrome.declarativeNetRequest.updateDynamicRules({ addRules: batch });
        added += batch.length;
      } catch {
        if (batch.length === 1) {
          rejected++;
          return;
        }
        const mid = Math.ceil(batch.length / 2);
        await tryAdd(batch.slice(0, mid));
        await tryAdd(batch.slice(mid));
      }
    };
    await tryAdd(addRules);
    if (rejected > MAX_REJECTED) throw error;
    return { added, rejected };
  }
}

/** Number of filters a set of rules stands for (merged rules hold many domains). */
export function filterCount(rules) {
  return rules.reduce((sum, rule) => sum + (rule.condition.requestDomains?.length || 1), 0);
}

export async function syncSystemRules(settings) {
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: SYSTEM_RULE_IDS,
    addRules: buildSystemRules(settings),
  });
}

export async function countDynamicRules() {
  return (await chrome.declarativeNetRequest.getDynamicRules()).length;
}
