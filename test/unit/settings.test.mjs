import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  allowlistEntryFor, applyPatch, defaultSettings, entriesCovering, isAllowlisted, normalizeSettings, normalizeSite,
} from '../../src/shared/settings.js';
import { activePauses, pauseUntil } from '../../src/shared/pauses.js';

test('defaults enable tracker lists and leave the fingerprint shield off', () => {
  const s = defaultSettings();
  assert.equal(s.lists.easyprivacy, true);
  assert.equal(s.lists.easylist, false);
  assert.equal(s.fingerprint, false);
  assert.equal(s.linkCleaning, true);
  assert.equal(s.badge, true);
  assert.deepEqual(s.allowlist, []);
});

test('normalizeSite accepts hostnames and URLs', () => {
  assert.equal(normalizeSite('Example.com'), 'example.com');
  assert.equal(normalizeSite('www.example.com'), 'example.com');
  assert.equal(normalizeSite('https://news.example.com/path?q=1'), 'news.example.com');
  assert.equal(normalizeSite('example.com/path'), 'example.com');
  assert.equal(normalizeSite('example.com:8080'), 'example.com');
  assert.equal(normalizeSite('b\u00fccher.example'), 'xn--bcher-kva.example');
  assert.equal(normalizeSite('localhost'), 'localhost');
});

test('normalizeSite rejects junk', () => {
  for (const value of ['', '   ', 'not a host', 'ftp://example.com', 'chrome://settings', 'nodot']) {
    assert.equal(normalizeSite(value), null, value);
  }
});

test('allowlist matching covers subdomains only', () => {
  const list = ['example.com'];
  assert.equal(isAllowlisted('example.com', list), true);
  assert.equal(isAllowlisted('shop.example.com', list), true);
  assert.equal(isAllowlisted('badexample.com', list), false);
  assert.equal(allowlistEntryFor('a.b.example.com', list), 'example.com');
  assert.equal(allowlistEntryFor('other.org', list), null);
});

test('normalizeSettings drops unknown keys and repairs types', () => {
  const s = normalizeSettings({
    paused: 'yes',
    fingerprint: true,
    lists: { easylist: true, unknown: true, easyprivacy: 'no' },
    allowlist: ['WWW.Example.com', 'example.com', 'bad host', 42],
    customFilters: 7,
    extra: 1,
  });
  assert.equal(s.paused, false);
  assert.equal(s.fingerprint, true);
  assert.equal(s.lists.easylist, true);
  assert.equal(s.lists.easyprivacy, true);
  assert.equal('unknown' in s.lists, false);
  assert.deepEqual(s.allowlist, ['example.com']);
  assert.equal(s.customFilters, '');
  assert.equal('extra' in s, false);
});

test('applyPatch changes only what it is given', () => {
  const base = defaultSettings();
  const next = applyPatch(base, { lists: { easylist: true }, gpc: false, customFilters: 'ignored' });
  assert.equal(next.lists.easylist, true);
  assert.equal(next.lists.easyprivacy, true);
  assert.equal(next.gpc, false);
  assert.equal(next.customFilters, '');
  assert.equal(base.lists.easylist, false);
});

test('entriesCovering finds the site and its parent domains only', () => {
  const sites = ['example.com', 'shop.example.com', 'other.com', 'ample.com'];
  assert.deepEqual(entriesCovering('shop.example.com', sites), ['example.com', 'shop.example.com']);
  assert.deepEqual(entriesCovering('example.com', sites), ['example.com']);
  assert.deepEqual(entriesCovering('unrelated.org', sites), []);
});

test('pauses last an hour or until the browser restarts, and expire', () => {
  const now = 1_000_000;
  assert.equal(pauseUntil('hour', now), now + 3_600_000);
  assert.equal(pauseUntil('session', now), 0);
  assert.throws(() => pauseUntil('forever', now), /Unknown duration/);
  assert.throws(() => pauseUntil('toString', now), /Unknown duration/);
  const pauses = { 'a.com': now + 1, 'b.com': now - 1, 'c.com': 0, 'd.com': 'soon' };
  assert.deepEqual(activePauses(pauses, now), { 'a.com': now + 1, 'c.com': 0 });
  assert.deepEqual(activePauses(undefined, now), {});
});
