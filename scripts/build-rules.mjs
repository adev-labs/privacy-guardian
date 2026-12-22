// Compiles rules/src/core.txt into the static ruleset rules/core.json.
// Usage: node scripts/build-rules.mjs [--check]
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseFilterList } from '../src/shared/filter-parser.js';
import { withIds } from '../src/shared/rule-layout.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const sourcePath = `${root}rules/src/core.txt`;
const outputPath = `${root}rules/core.json`;

export async function compileCore() {
  const text = await readFile(sourcePath, 'utf8');
  const { rules, unsupported, issues } = parseFilterList(text, { collectIssues: true });
  if (unsupported > 0) {
    const details = issues.map((i) => `  line ${i.line}: ${i.reason}: ${i.text}`).join('\n');
    throw new Error(`core.txt has filters that cannot be converted:\n${details}`);
  }
  const lines = withIds(rules, 1).map((rule) => `  ${JSON.stringify(rule)}`);
  return { json: `[\n${lines.join(',\n')}\n]\n`, count: rules.length };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const { json, count } = await compileCore();
  if (process.argv.includes('--check')) {
    const current = await readFile(outputPath, 'utf8').catch(() => '');
    if (current.replace(/\r\n/g, '\n') !== json) {
      console.error('rules/core.json is out of date. Run: npm run build:rules');
      process.exit(1);
    }
    console.log(`rules/core.json is up to date (${count} rules)`);
  } else {
    await writeFile(outputPath, json);
    console.log(`Wrote rules/core.json (${count} rules)`);
  }
}
