import { el, formatNumber, plural, send, timeAgo, untilText } from '../ui/common.js';

const $ = (id) => document.getElementById(id);

const FEATURES = [
  {
    key: 'linkCleaning',
    title: 'Link cleaning',
    desc: 'Removes tracking parameters such as utm_source, gclid and fbclid from links before the page loads.',
  },
  {
    key: 'gpc',
    title: 'Global Privacy Control',
    desc: 'Asks sites not to sell or share your data, through the Sec-GPC header and navigator.globalPrivacyControl. Some privacy laws require sites to honour it.',
  },
  {
    key: 'webrtc',
    title: 'WebRTC IP protection',
    desc: 'Stops WebRTC from revealing your local network address. Video calls keep working.',
  },
  {
    key: 'fingerprint',
    title: 'Fingerprint shield',
    badge: 'Optional',
    desc: 'Adds slight noise to canvas, WebGL and audio readouts and hides your GPU model, so they cannot be used to recognise you across sites. Each site sees the same noise until the browser restarts. Applies from the next page load.',
  },
  {
    key: 'badge',
    title: 'Blocked count on the toolbar icon',
    desc: 'Shows how many requests were blocked on the current page.',
  },
];

const WEBRTC_NOTES = {
  other_extension: 'Another extension controls this setting.',
  policy: 'This setting is managed by your browser or organisation.',
};

let state = null;
let core = { rules: 0, filters: 0 };
let filtersDirty = false;
let toastTimer = null;

function toast(message, { error = false, action = null } = {}) {
  const node = $('toast');
  const hide = () => { node.hidden = true; };
  node.replaceChildren(el('span', { text: message }), action && el('button', {
    class: 'link-button',
    type: 'button',
    text: action.label,
    onclick: () => { hide(); action.run(); },
  }));
  node.classList.toggle('error', error);
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, error || action ? 6000 : 2500);
}

async function run(promise, success, action) {
  try {
    state = await promise;
    render();
    if (success) toast(success, { action });
    return true;
  } catch (error) {
    toast(error.message, { error: true });
    render();
    return false;
  }
}

function switchControl(checked, onChange, { disabled = false, label } = {}) {
  const input = el('input', { type: 'checkbox', checked, disabled, 'aria-label': label, onchange: onChange });
  return el('span', { class: 'switch' }, input, el('span'));
}

function renderFeatures() {
  const { settings } = state;
  const rows = FEATURES.map((feature) => {
    const locked = feature.key === 'webrtc' && WEBRTC_NOTES[state.webrtc];
    return el('label', { class: 'row' },
      el('div', { class: 'row-main' },
        el('div', { class: 'row-title' }, feature.title, feature.badge && el('span', { class: 'badge', text: feature.badge })),
        el('div', { class: 'row-desc', text: feature.desc }),
        locked && el('div', { class: 'row-meta warn', text: WEBRTC_NOTES[state.webrtc] })),
      switchControl(settings[feature.key], (e) => run(send('setSettings', { patch: { [feature.key]: e.target.checked } })), {
        disabled: settings.paused || Boolean(locked),
        label: feature.title,
      }));
  });
  $('features').replaceChildren(...rows);
}

function listMeta(list) {
  const s = list.state;
  if (!list.enabled) return null;
  if (!s || (!s.ruleCount && !s.error)) {
    return el('div', { class: 'row-meta status' }, el('span', { class: 'spinner' }), 'Downloading…');
  }
  const parts = [];
  if (s.error && !s.ruleCount) return el('div', { class: 'row-meta error', text: `Download failed: ${s.error}` });
  const details = [plural(s.filterCount ?? s.ruleCount, 'filter'), `updated ${timeAgo(s.updatedAt)}`];
  const skipped = (s.unsupported || 0) + (s.cosmetic || 0);
  parts.push(el('div', {
    class: 'row-meta',
    text: details.join(' \u00b7 '),
    title: `Stored as ${plural(s.ruleCount, 'Chrome rule')}. ${formatNumber(skipped)} filters skipped: cosmetic or not supported by Chrome.`,
  }));
  if (s.error) parts.push(el('div', { class: 'row-meta warn', text: `Last update failed (${s.error}). Using the previous version.` }));
  if (s.rejected) parts.push(el('div', { class: 'row-meta warn', text: `${plural(s.rejected, 'rule')} rejected by Chrome.` }));
  if (s.truncated) {
    parts.push(el('div', { class: 'row-meta warn', text: `${plural(s.truncated, 'filter')} did not fit into Chrome's rule limit. Turn off an overlapping list to make room.` }));
  }
  return parts;
}

function renderLists() {
  const { settings } = state;
  const coreRow = el('div', { class: 'row' },
    el('div', { class: 'row-main' },
      el('div', { class: 'row-title' }, 'Core trackers', el('span', { class: 'badge accent', text: 'Built in' })),
      el('div', { class: 'row-desc', text: 'Major analytics, ad and data broker domains. Works offline and is always on.' }),
      el('div', { class: 'row-meta', text: plural(core.filters, 'filter') })),
    switchControl(true, null, { disabled: true, label: 'Core trackers' }));

  const rows = state.lists.map((list) => el('div', { class: 'row' },
    el('div', { class: 'row-main' },
      el('div', { class: 'row-title' }, el('a', { href: list.homepage, target: '_blank', rel: 'noopener', text: list.name })),
      el('div', { class: 'row-desc', text: list.description }),
      listMeta(list)),
    switchControl(list.enabled, (e) => run(send('setSettings', { patch: { lists: { [list.id]: e.target.checked } } })), {
      disabled: settings.paused,
      label: list.name,
    })));
  $('list-panel').replaceChildren(coreRow, ...rows);

  const { used, limit } = state.rules;
  const ratio = limit ? used / limit : 0;
  $('meter-fill').style.width = `${Math.min(100, ratio * 100).toFixed(1)}%`;
  $('meter').classList.toggle('full', ratio > 0.95);
  $('meter-text').textContent = `${formatNumber(used)} of ${formatNumber(limit)} Chrome rules in use by downloaded lists and your filters`;
}

function siteRow(site, meta, buttonText, onclick) {
  return el('div', { class: 'row site-row' },
    el('span', { class: 'host', text: site }),
    meta && el('span', { class: 'site-meta', text: meta }),
    el('button', { class: 'button ghost', type: 'button', text: buttonText, 'aria-label': `${buttonText} ${site}`, onclick }));
}

function renderAllowlist() {
  const paused = state.pausedSites;
  $('paused-sites').hidden = paused.length === 0;
  $('paused-list').replaceChildren(...paused.map(({ site, until }) => siteRow(site, `Off ${untilText(until)}`, 'Turn on',
    () => run(send('setSiteProtection', { site, enabled: true }), `Protection is back on for ${site}`))));

  const sites = state.settings.allowlist;
  if (sites.length === 0) {
    $('site-list').replaceChildren(el('div', { class: 'empty', text: 'No sites yet. Protection is on everywhere.' }));
    return;
  }
  $('site-list').replaceChildren(...sites.map((site) => siteRow(site, null, 'Remove',
    () => run(send('setSiteProtection', { site, enabled: true }), `Removed ${site}`, {
      label: 'Undo',
      run: () => run(send('setSiteProtection', { site, enabled: false, duration: 'always' }), `${site} is allowed again`),
    }))));
}

function renderCustom() {
  const { custom, settings } = state;
  if (!filtersDirty) $('custom-filters').value = settings.customFilters;
  $('save-filters').disabled = !filtersDirty;
  const parts = [settings.customFilters.trim() ? `${plural(custom.filterCount ?? custom.ruleCount, 'filter')} active` : 'No filters yet'];
  if (custom.truncated) parts.push(`${formatNumber(custom.truncated)} over the limit`);
  if (custom.rejected) parts.push(`${formatNumber(custom.rejected)} rejected by Chrome`);
  $('filters-result').textContent = parts.join(' \u00b7 ');
  const issues = (custom.issues || []).map((issue) => el('li', {},
    el('span', { class: 'line', text: `Line ${issue.line}` }),
    el('code', { text: issue.text, title: issue.text }),
    el('span', { class: 'reason', text: issue.reason === 'cosmetic' ? 'cosmetic filters are not supported' : issue.reason })));
  $('filters-issues').replaceChildren(...issues);
}

function render() {
  const { settings } = state;
  document.body.classList.toggle('is-paused', settings.paused);
  $('version').textContent = `v${state.version}`;
  $('protection-on').checked = !settings.paused;
  $('pause-label').textContent = settings.paused ? 'Paused' : 'Protection on';
  $('paused-banner').hidden = !settings.paused;
  $('logo').classList.toggle('off', settings.paused);
  $('update-lists').disabled = settings.paused || !state.lists.some((l) => l.enabled);
  renderFeatures();
  renderLists();
  renderAllowlist();
  renderCustom();
}

function exportSettings() {
  const data = {
    app: 'privacy-guardian',
    version: state.version,
    exportedAt: new Date().toISOString(),
    settings: state.settings,
  };
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: `privacy-guardian-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importSettings(file) {
  $('import-error').hidden = true;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    $('import-error').textContent = 'The file is not valid JSON.';
    $('import-error').hidden = false;
    return;
  }
  filtersDirty = false;
  const ok = await run(send('importSettings', { data }), 'Settings imported');
  if (!ok) {
    $('import-error').textContent = 'This file is not a Privacy Guardian backup.';
    $('import-error').hidden = false;
  }
}

function trackSections() {
  const links = new Map([...document.querySelectorAll('.side a')].map((a) => [a.getAttribute('href').slice(1), a]));
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const a of links.values()) a.classList.remove('active');
      links.get(entry.target.id)?.classList.add('active');
    }
  }, { rootMargin: '-80px 0px -60% 0px' });
  for (const id of links.keys()) observer.observe($(id));
}

let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    state = await send('getState');
    render();
  }, 150);
}

async function init() {
  const [initial, coreRules] = await Promise.all([
    send('getState'),
    fetch(chrome.runtime.getURL('rules/core.json')).then((r) => r.json()).catch(() => []),
  ]);
  state = initial;
  core = {
    rules: coreRules.length,
    filters: coreRules.reduce((n, r) => n + (r.condition.requestDomains?.length || 1), 0),
  };
  render();
  trackSections();

  $('protection-on').addEventListener('change', (e) => run(send('setSettings', { patch: { paused: !e.target.checked } })));

  $('update-lists').addEventListener('click', async () => {
    const button = $('update-lists');
    button.disabled = true;
    button.replaceChildren(el('span', { class: 'spinner' }), 'Updating…');
    await run(send('updateLists'), 'Filter lists are up to date');
    button.replaceChildren('Update now');
    button.disabled = false;
  });

  $('add-site').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('site-input');
    const value = input.value.trim();
    if (!value) return;
    $('site-error').hidden = true;
    const ok = await run(send('setSiteProtection', { site: value, enabled: false }));
    if (ok) input.value = '';
    else {
      $('site-error').textContent = 'Enter a domain such as example.com or a full address.';
      $('site-error').hidden = false;
    }
  });

  $('custom-filters').addEventListener('input', () => {
    filtersDirty = $('custom-filters').value !== state.settings.customFilters;
    $('save-filters').disabled = !filtersDirty;
  });

  $('save-filters').addEventListener('click', async () => {
    const text = $('custom-filters').value;
    filtersDirty = false;
    await run(send('setCustomFilters', { text }), 'Filters saved');
  });

  $('export').addEventListener('click', exportSettings);
  $('import').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', (event) => {
    const [file] = event.target.files;
    if (file) importSettings(file);
    event.target.value = '';
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' || (area === 'session' && 'pausedSites' in changes)) scheduleRefresh();
  });
}

init();
