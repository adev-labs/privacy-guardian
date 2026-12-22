// Captures the README screenshots (docs/*.png) from a real browser session.
// The popup is opened in a tab, where Chrome grants no activeTab access, so a
// temporary copy of the extension gets declarativeNetRequestFeedback to show
// per-page counts. The shipped manifest is not changed.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startServer } from '../test/e2e/harness.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const docs = path.join(root, 'docs');
const work = await mkdtemp(path.join(tmpdir(), 'pg-shots-'));
const extension = path.join(work, 'extension');

for (const entry of ['manifest.json', 'src', 'rules', 'icons']) {
  await cp(path.join(root, entry), path.join(extension, entry), { recursive: true });
}
const manifestPath = path.join(extension, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
manifest.permissions.push('declarativeNetRequestFeedback');
await writeFile(manifestPath, JSON.stringify(manifest, null, 2));

const server = await startServer();
const context = await chromium.launchPersistentContext(path.join(work, 'profile'), {
  channel: 'chromium',
  headless: true,
  colorScheme: 'light',
  deviceScaleFactor: 2,
  args: [
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    '--host-resolver-rules=MAP *.test 127.0.0.1, MAP *.quantserve.com 127.0.0.1, MAP *.doubleclick.net 127.0.0.1, MAP *.scorecardresearch.com 127.0.0.1',
    '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable',
  ],
});

try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  const optionsUrl = `chrome-extension://${id}/src/options/options.html`;
  const options = context.pages().find((p) => p.url().startsWith(optionsUrl)) || await context.newPage();
  if (!options.url().startsWith(optionsUrl)) await options.goto(optionsUrl);
  const api = (type, payload = {}) => options.evaluate(([t, p]) => chrome.runtime.sendMessage({ type: t, ...p }), [type, payload]);

  // Wait for the default lists to download.
  for (let i = 0; i < 240; i++) {
    const { result } = await api('getState');
    if (result.lists.filter((l) => l.enabled).every((l) => l.state?.ruleCount || l.state?.error)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  await api('setSiteProtection', { site: 'forum.example.org', enabled: false });
  await api('setCustomFilters', { text: '! Block a widget everywhere\nwidgets.example.net\n||cdn.example.com/beacon.js$script\n' });

  const site = await context.newPage();
  await site.goto(`http://news.test:${server.port}/page`);
  await site.waitForFunction(() => ['lib', 'tracker', 'dc'].every((k) => k in window.results));
  await site.goto(`http://news.test:${server.port}/page?utm_source=newsletter`);
  await site.waitForFunction(() => ['lib', 'tracker', 'dc'].every((k) => k in window.results));
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: '*://news.test/*' }))[0].id);

  const popup = await context.newPage();
  await popup.setViewportSize({ width: 340, height: 420 });
  await popup.goto(`chrome-extension://${id}/src/popup/popup.html?tabId=${tabId}`);
  await popup.waitForSelector('#log:not([hidden])');
  await popup.click('#log summary');
  await popup.click('.log-host summary');
  await popup.waitForTimeout(300);
  const height = await popup.evaluate(() => document.documentElement.scrollHeight);
  await popup.setViewportSize({ width: 340, height });
  await popup.screenshot({ path: path.join(docs, 'popup.png') });

  await options.setViewportSize({ width: 1120, height: 900 });
  await options.reload();
  await options.waitForTimeout(800);
  await options.evaluate(() => document.getElementById('lists').scrollIntoView());
  await options.waitForTimeout(300);
  await options.screenshot({ path: path.join(docs, 'options-lists.png') });
  console.log('Screenshots written to docs/');
} finally {
  await context.close();
  await server.close();
  await rm(work, { recursive: true, force: true });
}
