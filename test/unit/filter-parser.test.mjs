import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRIORITY, USER_PRIORITY_OFFSET, parseExpires, parseFilter, parseFilterList, toAsciiHost,
} from '../../src/shared/filter-parser.js';

const rule = (line, options) => {
  const result = parseFilter(line, options);
  assert.ok(result && result.rule, `expected a rule for ${line}, got ${JSON.stringify(result)}`);
  return result.rule;
};
const skip = (line, options) => parseFilter(line, options)?.skip;

test('ignores blank lines, comments and headers', () => {
  for (const line of ['', '   ', '! comment', '[Adblock Plus 2.0]', '# hosts comment', '#']) {
    assert.equal(parseFilter(line), null, line);
  }
});

test('converts a domain anchor', () => {
  assert.deepEqual(rule('||tracker.example^'), {
    priority: PRIORITY.block,
    action: { type: 'block' },
    condition: { urlFilter: '||tracker.example^' },
  });
});

test('keeps substring and wildcard patterns, trimming redundant wildcards', () => {
  assert.equal(rule('/banner/*/ad.js').condition.urlFilter, '/banner/*/ad.js');
  assert.equal(rule('**/pixel.gif*').condition.urlFilter, '/pixel.gif');
  assert.equal(rule('|https://ads.example/').condition.urlFilter, '|https://ads.example/');
  assert.equal(rule('||example.com/track|').condition.urlFilter, '||example.com/track|');
});

test('maps third-party, first-party and resource types', () => {
  const r = rule('||cdn.example^$third-party,script,xhr,subdocument');
  assert.equal(r.condition.domainType, 'thirdParty');
  assert.deepEqual(r.condition.resourceTypes, ['script', 'xmlhttprequest', 'sub_frame']);
  assert.equal(rule('||a.example^$1p').condition.domainType, 'firstParty');
  assert.equal(rule('||a.example^$~third-party').condition.domainType, 'firstParty');
});

test('turns negated types into an explicit list without main_frame', () => {
  const types = rule('||a.example^$~script,~image').condition.resourceTypes;
  assert.ok(!types.includes('script'));
  assert.ok(!types.includes('image'));
  assert.ok(!types.includes('main_frame'));
  assert.ok(types.includes('xmlhttprequest'));
});

test('removes negated types from positive ones and skips empty results', () => {
  assert.deepEqual(rule('||a.example^$script,image,~image').condition.resourceTypes, ['script']);
  assert.equal(skip('||a.example^$script,~script'), 'no resource types');
});

test('$all includes top-level documents', () => {
  assert.ok(rule('||a.example^$all').condition.resourceTypes.includes('main_frame'));
});

test('parses domain= into initiator domains', () => {
  const r = rule('/ads.js$domain=news.example|~blog.news.example');
  assert.deepEqual(r.condition.initiatorDomains, ['news.example']);
  assert.deepEqual(r.condition.excludedInitiatorDomains, ['blog.news.example']);
});

test('skips filters whose positive domains are all unsupported entities', () => {
  assert.equal(skip('/ads.js$domain=google.*'), 'unsupported domain');
  assert.deepEqual(rule('/ads.js$domain=google.*|news.example').condition.initiatorDomains, ['news.example']);
});

test('supports to=, denyallow= and method=', () => {
  const r = rule('*$script,domain=site.example,denyallow=cdn.example|static.example');
  assert.deepEqual(r.condition.excludedRequestDomains, ['cdn.example', 'static.example']);
  assert.equal(r.condition.urlFilter, undefined);
  assert.deepEqual(rule('*$to=ads.example,domain=site.example').condition.requestDomains, ['ads.example']);
  const m = rule('||api.example/collect$method=post|~get');
  assert.deepEqual(m.condition.requestMethods, ['post']);
  assert.deepEqual(m.condition.excludedRequestMethods, ['get']);
  assert.equal(skip('||api.example^$method=fetch'), 'unsupported option');
});

test('exceptions become allow rules that outrank blocks', () => {
  const r = rule('@@||cdn.example/lib.js');
  assert.equal(r.action.type, 'allow');
  assert.ok(r.priority > PRIORITY.block);
});

test('$important blocks outrank exceptions', () => {
  const r = rule('||ads.example^$important');
  assert.equal(r.action.type, 'block');
  assert.ok(r.priority > PRIORITY.allow);
});

test('document exceptions allow every request on the page', () => {
  const r = rule('@@||shop.example^$document');
  assert.equal(r.action.type, 'allowAllRequests');
  assert.deepEqual(r.condition.resourceTypes, ['main_frame']);
});

test('match-case sets case-sensitive matching', () => {
  assert.equal(rule('/AdBanner.$match-case').condition.isUrlFilterCaseSensitive, true);
});

test('skips cosmetic filters and scriptlets', () => {
  for (const line of ['##.ad-banner', 'example.com##.ad', 'example.com#@#.ad', 'example.com##+js(nobab)',
    'example.com#?#div:has(.ad)', 'example.com#$#body { color: red }', 'example.com$$script']) {
    assert.equal(skip(line), 'cosmetic', line);
  }
  assert.equal(skip('@@||example.com^$elemhide'), 'cosmetic');
  assert.equal(skip('@@||example.com^$generichide'), 'cosmetic');
});

test('skips regex filters and options DNR cannot express', () => {
  assert.equal(skip('/^https?:\\/\\/ads\\./$script'), 'regex');
  for (const option of ['popup', 'redirect=noopjs', 'csp=script-src none', 'removeparam=utm_source', 'rewrite=abp-resource:blank-js', 'strict3p', 'header=x-ad']) {
    assert.equal(skip(`||ads.example^$${option}`), 'unsupported option', option);
  }
});

test('skips filters that would match too broadly', () => {
  assert.equal(skip('$third-party'), 'too broad');
  assert.equal(skip('*$script'), 'too broad');
  assert.equal(skip('ad'), 'too broad');
  assert.ok(rule('-ad-'));
});

test('rejects invalid patterns', () => {
  assert.equal(skip('||*.example.com^'), 'unsupported pattern');
  assert.equal(skip('ads|tracker'), 'unsupported pattern');
  assert.equal(skip('foo bar'), 'non-ASCII or whitespace');
});

test('converts internationalised domains to punycode', () => {
  assert.equal(rule('||b\u00fccher.example^').condition.urlFilter, '||xn--bcher-kva.example^');
  assert.equal(toAsciiHost('B\u00dcCHER.example'), 'xn--bcher-kva.example');
  assert.equal(toAsciiHost('bad host'), null);
});

test('reads hosts-file lines', () => {
  assert.equal(rule('0.0.0.0 ads.example').condition.urlFilter, '||ads.example^');
  assert.equal(rule('127.0.0.1 tracker.example # note').condition.urlFilter, '||tracker.example^');
  assert.equal(parseFilter('127.0.0.1 localhost'), null);
});

test('bare hostnames are anchored to the host, file names are not', () => {
  assert.equal(rule('tracker.example.com').condition.urlFilter, '||tracker.example.com^');
  assert.equal(rule('email.mg.example.com$image').condition.urlFilter, '||email.mg.example.com^');
  assert.equal(rule('ad.min.js').condition.urlFilter, 'ad.min.js');
  assert.equal(rule('banner.gif$image').condition.urlFilter, 'banner.gif');
  assert.equal(rule('cdn.example.js', { plainHostnames: true }).condition.urlFilter, '||cdn.example.js^');
});

test('hostname filters with the same options merge into requestDomains rules', () => {
  const lines = ['||a.example^', '||b.example^', 'c.example', '||d.example^$third-party', '||e.example/path', '@@||f.example^'];
  const { rules, filterCount } = parseFilterList(lines.join('\n'));
  assert.equal(filterCount, 6);
  assert.deepEqual(rules[0].condition, { requestDomains: ['a.example', 'b.example', 'c.example'] });
  assert.deepEqual(rules.map((r) => r.condition.urlFilter).filter(Boolean), ['||d.example^', '||f.example^', '||e.example/path']);
  assert.equal(rules.find((r) => r.condition.urlFilter === '||f.example^').action.type, 'allow');
});

test('merged rules are split into chunks', () => {
  const lines = Array.from({ length: 2500 }, (_, i) => `||host${i}.example^`);
  const { rules } = parseFilterList(lines.join('\n'));
  assert.deepEqual(rules.map((r) => r.condition.requestDomains.length), [1000, 1000, 500]);
});

test('priority offset lifts user filters above list filters', () => {
  assert.equal(rule('||a.example^', { priorityOffset: USER_PRIORITY_OFFSET }).priority, PRIORITY.block + USER_PRIORITY_OFFSET);
  assert.ok(rule('||a.example^', { priorityOffset: USER_PRIORITY_OFFSET }).priority > PRIORITY.important);
});

test('parseFilterList deduplicates, honours $badfilter and counts skips', () => {
  const text = [
    '! Title: test',
    '||a.example^',
    '||a.example^',
    '||b.example^$third-party',
    '||b.example^$third-party,badfilter',
    '##.ad',
    '||c.example^$popup',
    '',
  ].join('\r\n');
  const result = parseFilterList(text, { collectIssues: true });
  assert.deepEqual(result.rules.map((r) => r.condition.urlFilter), ['||a.example^']);
  assert.equal(result.cosmetic, 1);
  assert.equal(result.unsupported, 1);
  assert.deepEqual(result.issues.map((i) => i.line), [6, 7]);
});

test('parseExpires reads the list header', () => {
  assert.equal(parseExpires('[Adblock Plus 2.0]\n! Expires: 4 days (update frequency)\n'), 96);
  assert.equal(parseExpires('! Expires: 12 hours'), 12);
  assert.equal(parseExpires('! Title: no expiry'), null);
});
