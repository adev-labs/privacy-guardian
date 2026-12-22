// Converts Adblock Plus / uBlock Origin network filters into Chrome
// declarativeNetRequest rules. Cosmetic filters, scriptlets, regex filters and
// modifiers that DNR cannot express are skipped rather than approximated, so a
// converted rule never blocks more than the original filter would.

export const RESOURCE_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport',
  'webbundle', 'other',
];

const TYPE_OPTIONS = {
  script: 'script',
  image: 'image',
  stylesheet: 'stylesheet',
  css: 'stylesheet',
  object: 'object',
  'object-subrequest': 'object',
  xmlhttprequest: 'xmlhttprequest',
  xhr: 'xmlhttprequest',
  subdocument: 'sub_frame',
  frame: 'sub_frame',
  ping: 'ping',
  beacon: 'ping',
  websocket: 'websocket',
  media: 'media',
  font: 'font',
  other: 'other',
  document: 'main_frame',
  doc: 'main_frame',
};

const METHODS = new Set(['connect', 'delete', 'get', 'head', 'options', 'patch', 'post', 'put']);

// Exception-only modifiers that concern cosmetic filtering or ABP features.
const COSMETIC_EXCEPTIONS = new Set([
  'elemhide', 'ehide', 'generichide', 'ghide', 'specifichide', 'shide',
  'genericblock', 'content', 'jsinject', 'urlblock', 'extension', 'stealth',
]);

// Base priorities. Exceptions outrank blocks, $important blocks outrank
// exceptions. User filters are shifted above every list rule.
export const PRIORITY = { block: 1, allow: 2, important: 3 };
export const USER_PRIORITY_OFFSET = 3;

const HOST_RE = /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/;
const PLAIN_HOSTNAME_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.([a-z][a-z0-9-]*[a-z0-9])$/i;
// Endings that make "name.ext" a file name rather than a hostname.
const FILE_EXTENSIONS = new Set([
  'js', 'mjs', 'css', 'gif', 'png', 'jpg', 'jpeg', 'webp', 'svg', 'ico', 'bmp', 'swf', 'mp4', 'webm',
  'mp3', 'php', 'html', 'htm', 'shtml', 'asp', 'aspx', 'jsp', 'cgi', 'pl', 'json', 'xml', 'txt',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'map', 'wasm', 'gz', 'zip',
]);
const HOSTS_LINE_RE = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+([^\s#]+)/;
const HOSTS_IGNORED = new Set(['localhost', 'localhost.localdomain', 'local', 'broadcasthost', '0.0.0.0', 'ip6-localhost', 'ip6-loopback']);

export function toAsciiHost(value) {
  const host = String(value).trim().toLowerCase().replace(/\.$/, '');
  if (!host) return null;
  if (HOST_RE.test(host)) return host;
  try {
    const ascii = new URL(`http://${host}/`).hostname;
    return HOST_RE.test(ascii) ? ascii : null;
  } catch {
    return null;
  }
}

function isCosmetic(line) {
  return /#[@?$%]*#|\$@?\$/.test(line);
}

function parseDomainList(value) {
  const include = [];
  const exclude = [];
  let unsupportedInclude = false;
  for (const raw of value.split('|')) {
    let entry = raw.trim().toLowerCase();
    if (!entry) continue;
    const negated = entry.startsWith('~');
    if (negated) entry = entry.slice(1);
    const host = entry.endsWith('.*') || entry.startsWith('/') ? null : toAsciiHost(entry);
    if (!host) {
      if (!negated) unsupportedInclude = true;
      continue;
    }
    (negated ? exclude : include).push(host);
  }
  return { include, exclude, unsupportedInclude };
}

function normalizePattern(pattern, plainHostnames) {
  let p = pattern.replace(/\*+/g, '*');
  if (p.startsWith('*')) p = p.slice(1);
  if (p.endsWith('*')) p = p.slice(0, -1);
  if (p === '' || p === '|' || p === '||') return { urlFilter: undefined };

  // A bare hostname ("ads.example.com") is anchored to the host, as uBlock
  // Origin does. The anchored form matches a subset of what the substring
  // would, so this never blocks more than the original filter.
  const plain = PLAIN_HOSTNAME_RE.exec(p);
  if (plain && (plainHostnames || !FILE_EXTENSIONS.has(plain[2].toLowerCase()))) p = `||${p}^`;

  if (p.startsWith('||')) {
    if (p[2] === '*' || p[2] === '.') return { error: 'unsupported pattern' };
    const end = p.slice(2).search(/[/^*:?|]/);
    const host = end === -1 ? p.slice(2) : p.slice(2, 2 + end);
    const rest = end === -1 ? '' : p.slice(2 + end);
    if (!host) return { error: 'unsupported pattern' };
    // Wildcard-free host parts must be valid hostnames (punycode for IDN).
    const ascii = /[\u0080-\uffff]/.test(host) ? toAsciiHost(host) : host;
    if (!ascii) return { error: 'invalid hostname' };
    p = `||${ascii}${rest}`;
  }

  if (/[^\x21-\x7e]/.test(p)) return { error: 'non-ASCII or whitespace' };
  if (p.includes('#')) return { error: 'unsupported pattern' };
  const body = p.startsWith('||') ? p.slice(2) : p.startsWith('|') ? p.slice(1) : p;
  const inner = body.endsWith('|') ? body.slice(0, -1) : body;
  if (inner.includes('|')) return { error: 'unsupported pattern' };
  return { urlFilter: p };
}

function splitOptions(text) {
  // Options start at the last "$" unless the pattern is a regex literal.
  if (text.startsWith('/')) {
    const close = text.lastIndexOf('/$');
    if (close > 0) return [text.slice(0, close + 1), text.slice(close + 2)];
    if (text.length > 2 && text.endsWith('/')) return [text, ''];
  }
  const idx = text.lastIndexOf('$');
  if (idx === -1) return [text, ''];
  return [text.slice(0, idx), text.slice(idx + 1)];
}

/**
 * Parses one filter line. Bare hostnames are read as "||hostname^" unless they
 * end in a file extension; plainHostnames anchors those too (for hand-written
 * filters, where "example.js" is more likely a hostname than a file).
 * Returns null for blank lines and comments, { skip: reason } for filters that
 * cannot be converted, or { rule, key, badfilter } for a convertible filter.
 */
export function parseFilter(line, { priorityOffset = 0, plainHostnames = false } = {}) {
  let text = line.trim();
  if (!text || text.startsWith('!') || text.startsWith('[') || text === '#' || text.startsWith('# ')) return null;
  if (isCosmetic(text)) return { skip: 'cosmetic' };

  const hosts = HOSTS_LINE_RE.exec(text);
  if (hosts) {
    const host = toAsciiHost(hosts[1]);
    if (!host || HOSTS_IGNORED.has(host)) return null;
    text = `||${host}^`;
  }

  const isException = text.startsWith('@@');
  if (isException) text = text.slice(2);

  const [rawPattern, optionText] = splitOptions(text);
  if (rawPattern.length > 2 && rawPattern.startsWith('/') && rawPattern.endsWith('/')) return { skip: 'regex' };

  const options = optionText ? optionText.split(',').map((o) => o.trim()).filter(Boolean) : [];
  const positiveTypes = new Set();
  const negativeTypes = new Set();
  let domainType;
  let initiators = { include: [], exclude: [] };
  let requestDomains = { include: [], exclude: [] };
  const methods = { include: [], exclude: [] };
  let matchCase = false;
  let important = false;
  let badfilter = false;
  let allTypes = false;
  const keyOptions = [];

  for (const option of options) {
    const lower = option.toLowerCase();
    const eq = lower.indexOf('=');
    const name = eq === -1 ? lower : lower.slice(0, eq);
    const value = eq === -1 ? '' : option.slice(eq + 1);
    if (name !== 'badfilter') keyOptions.push(lower);

    if (name === 'badfilter') { badfilter = true; continue; }
    if (name === '_') continue;
    if (name === 'match-case') { matchCase = true; continue; }
    if (name === 'important') { important = true; continue; }
    if (name === 'all') { allTypes = true; continue; }
    if (name === 'third-party' || name === '3p') { domainType = 'thirdParty'; continue; }
    if (name === '~third-party' || name === '~3p' || name === 'first-party' || name === '1p') { domainType = 'firstParty'; continue; }

    if (name === 'domain' || name === 'from') {
      const parsed = parseDomainList(value);
      if (parsed.unsupportedInclude && parsed.include.length === 0) return { skip: 'unsupported domain' };
      initiators = parsed;
      continue;
    }
    if (name === 'to' || name === 'denyallow') {
      const parsed = parseDomainList(value);
      if (name === 'denyallow') {
        requestDomains.exclude.push(...parsed.include);
      } else {
        if (parsed.unsupportedInclude && parsed.include.length === 0) return { skip: 'unsupported domain' };
        requestDomains = { include: parsed.include, exclude: [...requestDomains.exclude, ...parsed.exclude] };
      }
      continue;
    }
    if (name === 'method') {
      for (const raw of value.toLowerCase().split('|')) {
        const negated = raw.startsWith('~');
        const method = negated ? raw.slice(1) : raw;
        if (!METHODS.has(method)) return { skip: 'unsupported option' };
        (negated ? methods.exclude : methods.include).push(method);
      }
      continue;
    }

    const negated = name.startsWith('~');
    const typeName = negated ? name.slice(1) : name;
    if (typeName in TYPE_OPTIONS && eq === -1) {
      (negated ? negativeTypes : positiveTypes).add(TYPE_OPTIONS[typeName]);
      continue;
    }
    if (isException && COSMETIC_EXCEPTIONS.has(name)) return { skip: 'cosmetic' };
    return { skip: 'unsupported option' };
  }

  const pattern = normalizePattern(rawPattern, plainHostnames);
  if (pattern.error) return { skip: pattern.error };

  // Resolve resource types into one explicit list: DNR forbids setting both
  // resourceTypes and excludedResourceTypes, and an exclusion-only list would
  // otherwise start matching top-level documents.
  let types;
  if (allTypes) {
    types = RESOURCE_TYPES.filter((t) => !negativeTypes.has(t));
  } else if (positiveTypes.size > 0) {
    types = [...positiveTypes].filter((t) => !negativeTypes.has(t));
  } else if (negativeTypes.size > 0) {
    types = RESOURCE_TYPES.filter((t) => t !== 'main_frame' && !negativeTypes.has(t));
  }
  if (types && types.length === 0) return { skip: 'no resource types' };

  let actionType = isException ? 'allow' : 'block';
  if (isException && types && types.includes('main_frame')) {
    actionType = 'allowAllRequests';
    types = types.filter((t) => t === 'main_frame' || t === 'sub_frame');
  }

  const condition = {};
  if (pattern.urlFilter) condition.urlFilter = pattern.urlFilter;
  if (matchCase && pattern.urlFilter) condition.isUrlFilterCaseSensitive = true;
  if (domainType) condition.domainType = domainType;
  if (initiators.include.length) condition.initiatorDomains = [...new Set(initiators.include)];
  if (initiators.exclude.length) condition.excludedInitiatorDomains = [...new Set(initiators.exclude)];
  if (requestDomains.include.length) condition.requestDomains = [...new Set(requestDomains.include)];
  if (requestDomains.exclude.length) condition.excludedRequestDomains = [...new Set(requestDomains.exclude)];
  if (methods.include.length) condition.requestMethods = [...new Set(methods.include)];
  if (methods.exclude.length) condition.excludedRequestMethods = [...new Set(methods.exclude)];
  if (types) condition.resourceTypes = types;

  // A filter with no URL pattern and no domain constraint would match every
  // request of its type; a pattern of one or two characters is just as broad.
  const scoped = condition.initiatorDomains || condition.requestDomains;
  const patternCore = (pattern.urlFilter || '').replace(/[|^*]/g, '');
  if (!scoped && patternCore.length < 3) return { skip: 'too broad' };

  let priority = PRIORITY.block;
  if (actionType !== 'block') priority = PRIORITY.allow;
  else if (important) priority = PRIORITY.important;

  const rule = { priority: priority + priorityOffset, action: { type: actionType }, condition };
  const key = `${isException ? '@@' : ''}${rawPattern}$${keyOptions.sort().join(',')}`;
  return { rule, key, badfilter };
}

const MAX_ISSUES = 50;

/**
 * Parses a whole filter list. Returns the rules, the number of filters they
 * stand for, counts of skipped cosmetic and unsupported filters and, with
 * collectIssues, the first skipped lines with the reason.
 * @param {string} text
 * @param {{ priorityOffset?: number, plainHostnames?: boolean, collectIssues?: boolean }} [opts]
 */
export function parseFilterList(text, { priorityOffset = 0, plainHostnames = false, collectIssues = false } = {}) {
  const lines = String(text).split(/\r?\n/);
  const parsed = [];
  const badfilters = new Set();
  const issues = [];
  let cosmetic = 0;
  let unsupported = 0;

  lines.forEach((line, index) => {
    const result = parseFilter(line, { priorityOffset, plainHostnames });
    if (!result) return;
    if (result.skip) {
      if (result.skip === 'cosmetic') cosmetic++;
      else unsupported++;
      if (collectIssues && issues.length < MAX_ISSUES) {
        issues.push({ line: index + 1, text: line.trim(), reason: result.skip });
      }
      return;
    }
    if (result.badfilter) badfilters.add(result.key);
    else parsed.push(result);
  });

  const seen = new Set();
  const unique = [];
  for (const { rule, key } of parsed) {
    if (badfilters.has(key)) continue;
    const signature = JSON.stringify([rule.priority, rule.action, rule.condition]);
    if (seen.has(signature)) continue;
    seen.add(signature);
    unique.push(rule);
  }

  return { rules: mergeDomainRules(unique), filterCount: unique.length, cosmetic, unsupported, issues };
}

const DOMAIN_ANCHOR_RE = /^\|\|([a-z0-9_.-]+)\^$/i;
const MAX_DOMAINS_PER_RULE = 1000;

/**
 * Folds "||domain^" rules that share every other property into rules with a
 * requestDomains list. Matching is identical (a domain and its subdomains),
 * but tens of thousands of hostname filters fit into a few dozen rules,
 * which keeps large lists inside Chrome's dynamic rule limit.
 * Merged rules come first so they survive any truncation.
 */
function mergeDomainRules(rules) {
  const groups = new Map();
  const rest = [];
  for (const rule of rules) {
    const { urlFilter, requestDomains, excludedRequestDomains, isUrlFilterCaseSensitive, ...shared } = rule.condition;
    const match = urlFilter && DOMAIN_ANCHOR_RE.exec(urlFilter);
    if (!match || requestDomains || excludedRequestDomains) {
      rest.push(rule);
      continue;
    }
    const key = JSON.stringify([rule.priority, rule.action, shared]);
    let group = groups.get(key);
    if (!group) {
      group = { priority: rule.priority, action: rule.action, shared, domains: new Set() };
      groups.set(key, group);
    }
    group.domains.add(match[1].toLowerCase());
  }

  const merged = [];
  for (const group of groups.values()) {
    const domains = [...group.domains];
    if (domains.length === 1) {
      merged.push({ priority: group.priority, action: group.action, condition: { urlFilter: `||${domains[0]}^`, ...group.shared } });
      continue;
    }
    for (let i = 0; i < domains.length; i += MAX_DOMAINS_PER_RULE) {
      merged.push({
        priority: group.priority,
        action: group.action,
        condition: { requestDomains: domains.slice(i, i + MAX_DOMAINS_PER_RULE), ...group.shared },
      });
    }
  }
  return [...merged, ...rest];
}

/** Parses the "! Expires: 4 days" / "! Expires: 12 hours" list header, in hours. */
export function parseExpires(text) {
  const head = String(text).slice(0, 4096);
  const match = /^!\s*Expires:\s*(\d+)\s*(day|hour)/im.exec(head);
  if (!match) return null;
  const n = Number(match[1]);
  return match[2].toLowerCase() === 'day' ? n * 24 : n;
}
