import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CUSTOM_RANGE, LIST_RANGE_SIZE, PRIORITY_ALLOWLIST, RULE_ID, TRACKING_PARAMS, buildPauseRules, buildSystemRules,
  customRange, listRange, sourceOfRule,
} from '../../src/shared/rule-layout.js';
import { FILTER_LISTS } from '../../src/shared/lists.js';
import { defaultSettings } from '../../src/shared/settings.js';

test('list slots are unique and their ranges do not overlap other ranges', () => {
  const slots = FILTER_LISTS.map((l) => l.slot);
  assert.equal(new Set(slots).size, slots.length);
  assert.ok(slots.every((s) => Number.isInteger(s) && s >= 1));
  assert.ok(customRange().end <= listRange(1).start);
  assert.ok(Math.max(...Object.values(RULE_ID)) < CUSTOM_RANGE.start);
});

test('default settings produce link cleaning and GPC rules', () => {
  const ids = buildSystemRules(defaultSettings()).map((r) => r.id);
  assert.deepEqual(ids, [RULE_ID.linkCleaning, RULE_ID.gpc]);
});

test('pause and allowlist rules outrank everything else', () => {
  const rules = buildSystemRules({ ...defaultSettings(), paused: true, allowlist: ['example.com'] });
  const pause = rules.find((r) => r.id === RULE_ID.pause);
  const allow = rules.find((r) => r.id === RULE_ID.allowlist);
  assert.equal(pause.action.type, 'allowAllRequests');
  assert.deepEqual(allow.condition.requestDomains, ['example.com']);
  assert.ok(pause.priority > allow.priority);
  assert.ok(allow.priority > 100);
});

test('link cleaning removes the listed parameters from URLs with a query', () => {
  const rule = buildSystemRules(defaultSettings()).find((r) => r.id === RULE_ID.linkCleaning);
  assert.deepEqual(rule.action.redirect.transform.queryTransform.removeParams, TRACKING_PARAMS);
  assert.equal(rule.condition.urlFilter, '?');
  assert.deepEqual(rule.condition.resourceTypes, ['main_frame', 'sub_frame']);
  for (const p of ['source', 'ref', 'from', 'id']) assert.ok(!TRACKING_PARAMS.includes(p), p);
});

test('sourceOfRule maps rule IDs back to their source', () => {
  assert.equal(sourceOfRule('core', 5), 'core');
  assert.equal(sourceOfRule('_dynamic', RULE_ID.linkCleaning), 'linkCleaning');
  assert.equal(sourceOfRule('_dynamic', RULE_ID.gpc), null);
  assert.equal(sourceOfRule('_dynamic', CUSTOM_RANGE.start + 3), 'custom');
  assert.equal(sourceOfRule('_dynamic', 2 * LIST_RANGE_SIZE + 17), 2);
  assert.equal(sourceOfRule('_session', 1), null);
});

test('paused sites become one session allow rule at allowlist priority', () => {
  assert.deepEqual(buildPauseRules([]), []);
  const [rule] = buildPauseRules(['a.com', 'b.com']);
  assert.equal(rule.action.type, 'allowAllRequests');
  assert.equal(rule.priority, PRIORITY_ALLOWLIST);
  assert.deepEqual(rule.condition, { requestDomains: ['a.com', 'b.com'], resourceTypes: ['main_frame'] });
  assert.equal(sourceOfRule('_session', rule.id), null);
});
