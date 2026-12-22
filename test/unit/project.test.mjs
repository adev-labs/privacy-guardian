import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { compileCore } from '../../scripts/build-rules.mjs';
import { RESOURCE_TYPES } from '../../src/shared/filter-parser.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const manifest = JSON.parse(await readFile(`${root}manifest.json`, 'utf8'));

async function exists(path) {
  return stat(`${root}${path}`).then(() => true, () => false);
}

test('every file referenced by the manifest exists', async () => {
  const paths = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.options_ui.page,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...manifest.declarative_net_request.rule_resources.map((r) => r.path),
    'src/content/fingerprint.js',
    'src/content/gpc.js',
    ...Array.from({ length: 16 }, (_, i) => `src/content/key/${i.toString(16)}.js`),
  ];
  for (const path of paths) assert.ok(await exists(path), path);
  for (const size of [16, 32, 48, 128]) assert.ok(await exists(`icons/icon-off-${size}.png`));
});

test('manifest asks only for the permissions the code uses', () => {
  assert.deepEqual([...manifest.permissions].sort(), ['activeTab', 'alarms', 'declarativeNetRequest', 'privacy', 'scripting', 'storage', 'webRequest']);
  assert.ok(manifest.description.length <= 132);
});

test('session key files each add their own digit', async () => {
  for (let i = 0; i < 16; i++) {
    const text = await readFile(`${root}src/content/key/${i.toString(16)}.js`, 'utf8');
    assert.equal(text, `(globalThis[Symbol.for('privacy-guardian.key')] ||= []).push(0x${i.toString(16)});\n`);
  }
});

test('rules/core.json is compiled from rules/src/core.txt', async () => {
  const { json } = await compileCore();
  const current = (await readFile(`${root}rules/core.json`, 'utf8')).replace(/\r\n/g, '\n');
  assert.equal(current, json, 'run npm run build:rules');
});

test('core rules are valid third-party block rules', async () => {
  const rules = JSON.parse(await readFile(`${root}rules/core.json`, 'utf8'));
  const filters = rules.reduce((n, r) => n + (r.condition.requestDomains?.length || 1), 0);
  assert.ok(filters >= 100);
  const ids = new Set();
  for (const rule of rules) {
    assert.ok(Number.isInteger(rule.id) && rule.id > 0 && !ids.has(rule.id));
    ids.add(rule.id);
    assert.equal(rule.action.type, 'block');
    assert.equal(rule.condition.domainType, 'thirdParty');
    if (rule.condition.requestDomains) {
      for (const domain of rule.condition.requestDomains) assert.match(domain, /^[a-z0-9.-]+$/);
    } else {
      assert.match(rule.condition.urlFilter, /^\|\|[a-z0-9.-]+[/^]/);
    }
    for (const type of rule.condition.resourceTypes || []) assert.ok(RESOURCE_TYPES.includes(type));
  }
});

// Typographic characters allowed in UI text: em dash, apostrophe, ellipsis, middle dot.
const ALLOWED_PUNCTUATION = '\u2014\u2019\u2026\u00b7';

test('source files are plain ASCII English', async () => {
  const offenders = [];
  async function walk(dir) {
    for (const entry of await readdir(`${root}${dir}`, { withFileTypes: true })) {
      const path = `${dir}${entry.name}`;
      if (entry.isDirectory()) {
        if (!['node_modules', '.git', 'dist'].includes(entry.name)) await walk(`${path}/`);
      } else if (/\.(js|mjs|json|html|css|md|txt|yml)$/.test(entry.name) && !path.startsWith('test/')) {
        const text = await readFile(`${root}${path}`, 'utf8');
        if ([...text].some((ch) => ch > '\x7f' && !ALLOWED_PUNCTUATION.includes(ch))) offenders.push(path);
      }
    }
  }
  await walk('');
  assert.deepEqual(offenders, []);
});
