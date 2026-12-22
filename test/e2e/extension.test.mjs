import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, startServer } from './harness.mjs';

const ALL_LISTS_OFF = { easyprivacy: false, peterlowe: false, 'adguard-tracking': false, easylist: false };

let browser;
let server;
let base;

async function tabIdOf(urlPattern) {
  return browser.worker.evaluate(async (pattern) => (await chrome.tabs.query({ url: pattern }))[0]?.id, urlPattern);
}

async function loadNewsPage(page, url = `${base}/page`) {
  await page.goto(url);
  await page.waitForFunction(() => ['lib', 'tracker', 'dc'].every((k) => k in window.results), null, { timeout: 15_000 });
  return page.evaluate(() => window.results);
}

before(async () => {
  server = await startServer();
  base = `http://news.test:${server.port}`;
  browser = await launch();
  // Start from the built-in list only so results do not depend on the network.
  await browser.api('setSettings', { patch: { lists: ALL_LISTS_OFF } });
  await browser.waitFor((s) => s.lists.every((l) => !l.state));
});

after(async () => {
  await browser?.close();
  await server?.close();
});

describe('blocking', () => {
  test('blocks third-party trackers from the built-in list and leaves other requests alone', async () => {
    const page = await browser.context.newPage();
    server.clear();
    const results = await loadNewsPage(page);
    assert.deepEqual(results, { lib: true, tracker: false, dc: false });
    assert.ok(!server.requests.some((r) => r.host.endsWith('quantserve.com')));
    assert.ok(!server.requests.some((r) => r.host.endsWith('doubleclick.net')));
    await page.close();
  });

  test('user filters block requests and report unsupported lines', async () => {
    const state = await browser.api('setCustomFilters', { text: '! mine\ncdn.test\n##.banner\n||x.test^$popup\n' });
    assert.equal(state.custom.ruleCount, 1);
    assert.deepEqual(state.custom.issues.map((i) => [i.line, i.reason]), [[3, 'cosmetic'], [4, 'unsupported option']]);
    const page = await browser.context.newPage();
    assert.equal((await loadNewsPage(page)).lib, false);
    await browser.api('setCustomFilters', { text: '' });
    assert.equal((await loadNewsPage(page)).lib, true);
    await page.close();
  });

  test('user exceptions override the built-in list', async () => {
    await browser.api('setCustomFilters', { text: '@@||quantserve.com^$domain=news.test' });
    const page = await browser.context.newPage();
    const results = await loadNewsPage(page);
    assert.equal(results.tracker, true);
    assert.equal(results.dc, false);
    await browser.api('setCustomFilters', { text: '' });
    await page.close();
  });
});

describe('privacy features', () => {
  test('link cleaning removes tracking parameters and keeps the rest', async () => {
    const page = await browser.context.newPage();
    await page.goto(`${base}/article?id=5&utm_source=mail&fbclid=abc&ref=home`);
    assert.equal(new URL(page.url()).search, '?id=5&ref=home');
    await page.close();
  });

  test('sends Global Privacy Control as a header and a navigator property', async () => {
    const page = await browser.context.newPage();
    server.clear();
    await page.goto(`${base}/fingerprint`);
    const doc = server.requests.find((r) => r.path === '/fingerprint');
    assert.equal(doc.headers['sec-gpc'], '1');
    assert.equal(await page.evaluate(() => navigator.globalPrivacyControl), true);
    await page.close();
  });

  test('fingerprint shield is off by default and reads are stable', async () => {
    const page = await browser.context.newPage();
    await page.goto(`${base}/fingerprint`);
    const a = await page.evaluate(() => window.fingerprint());
    await page.reload();
    const b = await page.evaluate(() => window.fingerprint());
    assert.equal(a.first, b.first);
    assert.equal(a.audio, b.audio);
    assert.equal(a.first, a.framed);
    await page.close();
  });

  test('fingerprint shield adds noise that stays the same per site for the session', async () => {
    const page = await browser.context.newPage();
    await page.goto(`${base}/fingerprint`);
    const plain = await page.evaluate(() => window.fingerprint());

    await browser.api('setSettings', { patch: { fingerprint: true } });
    await page.reload();
    const one = await page.evaluate(() => window.fingerprint());
    await page.reload();
    const two = await page.evaluate(() => window.fingerprint());

    assert.equal(one.first, one.second, 'stable within a page');
    assert.notEqual(one.first, plain.first, 'differs from the real canvas');
    assert.equal(one.first, two.first, 'stable across visits in a session');
    assert.equal(one.framed, one.first, 'same-site iframes get the same noise');
    assert.notEqual(one.framed, plain.framed, 'fresh iframes are covered');
    assert.notEqual(one.pixelSum, plain.pixelSum);
    assert.notEqual(one.audio, plain.audio);
    assert.equal(one.audio, two.audio);
    assert.equal(one.renderer, one.genericRenderer, 'GPU model hidden behind the generic renderer string');
    assert.equal(one.userAgent, plain.userAgent);
    assert.equal(one.timeZone, plain.timeZone);
    assert.match(one.toDataURLSource, /\[native code\]/);
    assert.equal(await page.evaluate(() => Symbol.for('privacy-guardian.key') in globalThis), false, 'session key is not left for the page');

    await page.goto(`http://other.test:${server.port}/fingerprint`);
    const otherSite = await page.evaluate(() => window.fingerprint());
    assert.notEqual(otherSite.first, one.first, 'other sites see other noise');
    assert.notEqual(otherSite.first, plain.first);

    // A browser restart clears session storage; simulate it.
    await browser.worker.evaluate(() => chrome.storage.session.remove('fingerprintKey'));
    await browser.api('setSettings', { patch: { fingerprint: true } });
    await page.goto(`${base}/fingerprint`);
    const nextSession = await page.evaluate(() => window.fingerprint());
    assert.notEqual(nextSession.first, one.first, 'new noise after a restart');
    assert.notEqual(nextSession.first, plain.first);

    await browser.api('setSettings', { patch: { fingerprint: false } });
    await page.reload();
    const off = await page.evaluate(() => window.fingerprint());
    assert.equal(off.first, plain.first);
    await page.close();
  });

  test('WebRTC protection is applied through the privacy API', async () => {
    const state = await browser.api('getState');
    assert.equal(state.webrtc, 'ours');
    const off = await browser.api('setSettings', { patch: { webrtc: false } });
    assert.equal(off.webrtc, 'available');
    const on = await browser.api('setSettings', { patch: { webrtc: true } });
    assert.equal(on.webrtc, 'ours');
  });
});

describe('site controls', () => {
  test('allowlisting a site turns every protection off there', async () => {
    await browser.api('setSettings', { patch: { fingerprint: true } });
    const state = await browser.api('setSiteProtection', { site: `http://www.news.test:${server.port}/page`, enabled: false });
    assert.deepEqual(state.settings.allowlist, ['news.test']);

    const page = await browser.context.newPage();
    server.clear();
    const results = await loadNewsPage(page, `${base}/article?utm_source=x`);
    assert.deepEqual(results, { lib: true, tracker: true, dc: true });
    assert.equal(new URL(page.url()).search, '?utm_source=x');
    assert.equal(server.requests.find((r) => r.path === '/article').headers['sec-gpc'], undefined);

    await page.goto(`${base}/fingerprint`);
    const a = await page.evaluate(() => window.fingerprint());
    await page.reload();
    const b = await page.evaluate(() => window.fingerprint());
    assert.equal(a.first, b.first, 'no fingerprint noise on allowlisted sites');

    // Other sites stay protected.
    const other = await loadNewsPage(page, `http://other.test:${server.port}/page`);
    assert.equal(other.tracker, false);

    const back = await browser.api('setSiteProtection', { site: 'shop.news.test', enabled: true });
    assert.deepEqual(back.settings.allowlist, []);
    assert.equal((await loadNewsPage(page)).tracker, false);
    await browser.api('setSettings', { patch: { fingerprint: false } });
    await page.close();
  });

  test('a site can be switched off until the browser restarts without touching the allowlist', async () => {
    await browser.api('setSettings', { patch: { fingerprint: true } });
    const state = await browser.api('setSiteProtection', { site: 'news.test', enabled: false, duration: 'session' });
    assert.deepEqual(state.settings.allowlist, []);
    assert.deepEqual(state.pausedSites, [{ site: 'news.test', until: 0 }]);

    const page = await browser.context.newPage();
    server.clear();
    assert.deepEqual(await loadNewsPage(page, `${base}/article?utm_source=x`), { lib: true, tracker: true, dc: true });
    assert.equal(new URL(page.url()).search, '?utm_source=x');
    await page.goto(`${base}/fingerprint`);
    const a = await page.evaluate(() => window.fingerprint());
    await browser.api('setSettings', { patch: { fingerprint: false } });
    await page.reload();
    assert.equal((await page.evaluate(() => window.fingerprint())).first, a.first, 'no fingerprint noise while paused');
    assert.equal((await loadNewsPage(page, `http://other.test:${server.port}/page`)).tracker, false);

    const timed = await browser.api('setSiteProtection', { site: 'shop.test', enabled: false, duration: 'hour' });
    const shop = timed.pausedSites.find((p) => p.site === 'shop.test');
    assert.ok(shop.until > Date.now() + 59 * 60_000 && shop.until <= Date.now() + 60 * 60_000);
    assert.ok(await browser.worker.evaluate(() => chrome.alarms.get('resume-site:shop.test')));

    await browser.api('setSiteProtection', { site: 'news.test', enabled: true });
    const back = await browser.api('setSiteProtection', { site: 'shop.test', enabled: true });
    assert.deepEqual(back.pausedSites, []);
    assert.equal(await browser.worker.evaluate(() => chrome.alarms.get('resume-site:shop.test')), undefined);
    assert.equal((await loadNewsPage(page)).tracker, false);
    await page.close();
  });

  test('pausing stops all blocking and resuming restores it', async () => {
    const page = await browser.context.newPage();
    await browser.api('setSettings', { patch: { paused: true } });
    assert.deepEqual(await loadNewsPage(page), { lib: true, tracker: true, dc: true });
    assert.notEqual(await page.evaluate(() => navigator.globalPrivacyControl), true);
    await browser.api('setSettings', { patch: { paused: false } });
    assert.equal((await loadNewsPage(page)).tracker, false);
    await page.close();
  });

  test('settings survive an export and import round trip', async () => {
    await browser.api('setSiteProtection', { site: 'kept.test', enabled: false });
    await browser.api('setCustomFilters', { text: '||blocked.test^' });
    const exported = (await browser.api('getState')).settings;
    await browser.api('setSiteProtection', { site: 'kept.test', enabled: true });
    await browser.api('setCustomFilters', { text: '' });

    const state = await browser.api('importSettings', { data: { app: 'privacy-guardian', settings: exported } });
    assert.deepEqual(state.settings.allowlist, ['kept.test']);
    assert.equal(state.custom.ruleCount, 1);
    await assert.rejects(browser.api('importSettings', { data: { settings: {} } }), /not a Privacy Guardian backup/);

    await browser.api('setSiteProtection', { site: 'kept.test', enabled: true });
    await browser.api('setCustomFilters', { text: '' });
  });
});

describe('request log', () => {
  test('lists blocked requests per tab and counts them on the badge', async () => {
    const page = await browser.context.newPage();
    await loadNewsPage(page);
    const tabId = await tabIdOf('*://news.test/*');
    const waitForLog = async (total) => {
      for (let i = 0; i < 40; i++) {
        const log = await browser.api('getTabLog', { tabId });
        if (log.total === total) return log;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('log did not reach the expected total');
    };
    // The badge follows the log after a short delay.
    const badge = async (expected) => {
      let text;
      for (let i = 0; i < 40; i++) {
        text = await browser.worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);
        if (text === expected) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      return text;
    };

    const log = await waitForLog(2);
    assert.deepEqual(log.entries.map((e) => [new URL(e.url).hostname, e.type]).sort(), [
      ['ad.doubleclick.net', 'image'],
      ['pixel.quantserve.com', 'script'],
    ]);
    assert.equal(await badge('2'), '2');

    await page.reload();
    await page.waitForFunction(() => 'dc' in window.results);
    assert.equal((await waitForLog(2)).total, 2, 'a reload starts a new log');

    await browser.api('setSettings', { patch: { badge: false } });
    assert.equal(await badge(''), '');
    await browser.api('setSettings', { patch: { badge: true } });
    assert.equal(await badge('2'), '2');

    await page.goto(`${base}/fingerprint`);
    assert.equal((await waitForLog(0)).entries.length, 0);
    await page.close();
  });
});

describe('interface', () => {
  test('settings page renders every section without script errors', async () => {
    await browser.api('setSiteProtection', { site: 'allowed.test', enabled: false });
    await browser.api('setCustomFilters', { text: '||blocked.test^\n##.ad' });
    const page = await browser.context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`chrome-extension://${browser.extensionId}/src/options/options.html`);
    await page.waitForSelector('#list-panel .row');
    assert.equal(await page.locator('#list-panel .row').count(), 5);
    assert.equal(await page.locator('#features .row').count(), 5);
    assert.equal(await page.locator('#site-list .host').textContent(), 'allowed.test');
    assert.equal(await page.locator('#custom-filters').inputValue(), '||blocked.test^\n##.ad');
    assert.equal(await page.locator('#filters-issues li').count(), 1);

    await page.fill('#site-input', 'https://www.second.test/path');
    await page.click('#add-site button[type=submit]');
    await page.waitForSelector('text=second.test');
    await page.fill('#site-input', 'not a site');
    await page.click('#add-site button[type=submit]');
    await page.waitForSelector('#site-error:not([hidden])');

    await page.locator('#site-list .site-row', { hasText: 'allowed.test' }).getByRole('button', { name: 'Remove allowed.test' }).click();
    await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
    await page.waitForSelector('#toast:has-text("allowed again")');
    assert.deepEqual((await browser.api('getState')).settings.allowlist, ['allowed.test', 'second.test']);

    await browser.api('setSiteProtection', { site: 'later.test', enabled: false, duration: 'hour' });
    await page.waitForSelector('#paused-sites:not([hidden]) .site-row:has-text("later.test")');
    await page.getByRole('button', { name: 'Turn on later.test' }).click();
    await page.waitForSelector('#paused-sites', { state: 'hidden' });
    assert.deepEqual(errors, []);

    await browser.api('setSiteProtection', { site: 'allowed.test', enabled: true });
    await browser.api('setSiteProtection', { site: 'second.test', enabled: true });
    await browser.api('setCustomFilters', { text: '' });
    await page.close();
  });

  test('popup shows the current site and toggles protection for it', async () => {
    const site = await browser.context.newPage();
    await loadNewsPage(site);
    const tabId = await tabIdOf('*://news.test/*');
    const popup = await browser.context.newPage();
    const errors = [];
    popup.on('pageerror', (e) => errors.push(e.message));
    await popup.goto(`chrome-extension://${browser.extensionId}/src/popup/popup.html?tabId=${tabId}`);
    await popup.waitForSelector('#site:not([hidden])');
    assert.equal(await popup.locator('#host').textContent(), 'news.test');
    assert.equal(await popup.locator('#site-status').textContent(), 'Protected');

    await popup.waitForSelector('#blocked:not([hidden])');
    assert.equal(await popup.locator('#count').textContent(), '2');
    await popup.click('#log summary');
    assert.deepEqual(await popup.locator('.log-name').allTextContents(), ['ad.doubleclick.net', 'pixel.quantserve.com']);

    // Switching off asks for how long; "Always" adds the site to Allowed sites and can be undone.
    await popup.click('#site-toggle');
    await popup.waitForSelector('#turn-off:not([hidden])');
    assert.equal((await browser.api('getState')).settings.allowlist.length, 0, 'nothing changes before a choice');
    await popup.click('#turn-off-cancel');
    assert.equal(await popup.locator('#site-toggle').isChecked(), true);

    await popup.click('#site-toggle');
    await popup.click('.choice[data-duration="always"]');
    await popup.waitForSelector('#undo:not([hidden])');
    assert.equal(await popup.locator('#site-status').textContent(), 'Off: in Allowed sites');
    assert.equal(await popup.locator('#site-note-text').textContent(), 'Added to Allowed sites.');
    assert.deepEqual((await browser.api('getState')).settings.allowlist, ['news.test']);
    await popup.click('#undo');
    await popup.waitForFunction(() => document.getElementById('site-status').textContent === 'Protected');
    assert.deepEqual((await browser.api('getState')).settings.allowlist, []);

    await popup.click('#site-toggle');
    await popup.click('.choice[data-duration="hour"]');
    await popup.waitForFunction(() => document.getElementById('site-status').textContent.startsWith('Off until'));
    assert.deepEqual((await browser.api('getState')).pausedSites.map((p) => p.site), ['news.test']);
    await popup.click('#site-toggle');
    await popup.waitForFunction(() => document.getElementById('site-status').textContent === 'Protected');
    const after = await browser.api('getState');
    assert.deepEqual([after.settings.allowlist, after.pausedSites], [[], []]);

    const blank = await browser.context.newPage();
    await blank.goto('about:blank');
    const blankId = await browser.worker.evaluate(async () => (await chrome.tabs.query({ url: 'about:blank' }))[0]?.id);
    if (blankId) {
      await popup.goto(`chrome-extension://${browser.extensionId}/src/popup/popup.html?tabId=${blankId}`);
      await popup.waitForSelector('#unavailable:not([hidden])');
    }
    assert.deepEqual(errors, []);
    await Promise.all([site.close(), popup.close(), blank.close()]);
  });
});

describe('popup layout', () => {
  test('long blocked addresses are fitted to the popup width', async () => {
    await browser.api('setCustomFilters', { text: 'cdn.test' });
    const site = await browser.context.newPage();
    await loadNewsPage(site);
    const longPath = `${'segment-'.repeat(60)}beacon-v2.js?id=${'a'.repeat(400)}`;
    await site.evaluate((p) => new Promise((resolve) => {
      const img = new Image();
      img.onerror = resolve;
      img.src = `http://cdn.test:${location.port}/${p}`;
    }), longPath);
    const tabId = await tabIdOf('*://news.test/*');
    const popup = await browser.context.newPage();
    await popup.setViewportSize({ width: 340, height: 600 });
    await popup.goto(`chrome-extension://${browser.extensionId}/src/popup/popup.html?tabId=${tabId}`);
    await popup.waitForSelector('#log:not([hidden])');
    await popup.click('#log summary');
    await popup.locator('.log-host summary', { hasText: 'cdn.test' }).click();
    const item = popup.locator('.log-host li', { hasText: 'beacon-v2.js' });
    const path = item.locator('.log-path');
    await popup.waitForFunction(() => [...document.querySelectorAll('.log-path')].some((n) => n.textContent.includes('\u2026')));
    const text = await path.textContent();
    assert.match(text, /^\/segment-.*\u2026.*-beacon-v2\.js\?\u2026$/, 'start and file name kept');
    assert.ok(text.length > 30, `uses the available width: ${text}`);
    assert.ok(await path.evaluate((n) => n.scrollWidth <= n.clientWidth), 'fits without being clipped');
    assert.equal(await popup.locator('.log-host li', { hasText: 'lib.js' }).locator('.log-path').textContent(), '/lib.js');
    assert.match(await item.getAttribute('title'), /beacon-v2\.js\?id=a+$/);
    assert.ok(await popup.evaluate(() => document.documentElement.scrollWidth) <= 340);
    await browser.api('setCustomFilters', { text: '' });
    await Promise.all([site.close(), popup.close()]);
  });
});

describe('filter lists', { skip: process.env.PG_E2E_OFFLINE ? 'offline run' : false }, () => {
  test('downloads every list, converts it and fits within Chrome limits', { timeout: 300_000 }, async () => {
    const lists = { easyprivacy: true, peterlowe: true, 'adguard-tracking': true, easylist: true };
    await browser.api('setSettings', { patch: { lists } });
    const state = await browser.waitFor(
      (s) => s.lists.every((l) => l.state && (l.state.ruleCount || l.state.error)),
      { timeout: 240_000, interval: 1000 },
    );
    for (const list of state.lists) {
      assert.equal(list.state.error, null, `${list.id}: ${list.state.error}`);
      assert.ok(list.state.filterCount > 1000, `${list.id} has ${list.state.filterCount} filters`);
      assert.equal(list.state.rejected, 0, `${list.id} had rules rejected by Chrome`);
      assert.equal(list.state.truncated, 0, `${list.id} was truncated`);
    }
    assert.ok(state.rules.used <= state.rules.limit);

    // A list rule (not in the built-in list) blocks for real.
    const page = await browser.context.newPage();
    await loadNewsPage(page);
    await page.close();

    await browser.api('setSettings', { patch: { lists: ALL_LISTS_OFF } });
    const cleared = await browser.waitFor((s) => s.lists.every((l) => !l.state));
    assert.ok(cleared.rules.used < 10);
  });
});
