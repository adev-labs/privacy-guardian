import { isAllowlisted } from '../shared/settings.js';
import { STATIC_RULESET_ID } from '../shared/rule-layout.js';

const SCRIPT_PREFIX = 'pg-';
const PAGE_MATCHES = ['http://*/*', 'https://*/*'];
const KEY_STORAGE = 'fingerprintKey';
const KEY_FILES = 16;

const ICONS = {
  on: { 16: '/icons/icon-16.png', 32: '/icons/icon-32.png', 48: '/icons/icon-48.png', 128: '/icons/icon-128.png' },
  off: { 16: '/icons/icon-off-16.png', 32: '/icons/icon-off-32.png', 48: '/icons/icon-off-48.png', 128: '/icons/icon-off-128.png' },
};

function excludePatterns(sites) {
  return sites.flatMap((site) => [`*://${site}/*`, `*://*.${site}/*`]);
}

/**
 * The fingerprint shield keeps the same noise for a site until the browser
 * restarts. Registered scripts cannot take arguments, so the per-session key
 * is a random order of src/content/key/0.js ... f.js, which run before the
 * shield and leave their digits for it to read. Chrome keeps the order of the
 * files in a registration.
 */
async function sessionKey() {
  const { [KEY_STORAGE]: stored } = await chrome.storage.session.get(KEY_STORAGE);
  if (Array.isArray(stored) && stored.length === KEY_FILES) return stored;
  const key = [...Array(KEY_FILES).keys()];
  const random = crypto.getRandomValues(new Uint32Array(KEY_FILES));
  for (let i = KEY_FILES - 1; i > 0; i--) {
    const j = random[i] % (i + 1);
    [key[i], key[j]] = [key[j], key[i]];
  }
  await chrome.storage.session.set({ [KEY_STORAGE]: key });
  return key;
}

/**
 * Registers the page-world scripts (fingerprint shield, GPC property) that
 * settings ask for. offSites are the allowlisted and temporarily paused sites.
 */
export async function syncContentScripts(settings, offSites) {
  const registered = await chrome.scripting.getRegisteredContentScripts();
  const ids = registered.map((s) => s.id).filter((id) => id.startsWith(SCRIPT_PREFIX));
  if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
  if (settings.paused) return;

  const common = {
    matches: PAGE_MATCHES,
    excludeMatches: excludePatterns(offSites),
    runAt: 'document_start',
    allFrames: true,
    matchOriginAsFallback: true,
    world: 'MAIN',
    persistAcrossSessions: true,
  };
  const scripts = [];
  if (settings.gpc) scripts.push({ id: `${SCRIPT_PREFIX}gpc`, js: ['src/content/gpc.js'], ...common });
  if (settings.fingerprint) {
    const keyFiles = (await sessionKey()).map((digit) => `src/content/key/${digit.toString(16)}.js`);
    scripts.push({ id: `${SCRIPT_PREFIX}fingerprint`, js: [...keyFiles, 'src/content/fingerprint.js'], ...common });
  }
  if (scripts.length) await chrome.scripting.registerContentScripts(scripts);
}

export async function syncStaticRules(settings) {
  const enabled = await chrome.declarativeNetRequest.getEnabledRulesets();
  const isOn = enabled.includes(STATIC_RULESET_ID);
  if (settings.paused && isOn) {
    await chrome.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds: [STATIC_RULESET_ID] });
  } else if (!settings.paused && !isOn) {
    await chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: [STATIC_RULESET_ID] });
  }
}

const webRtcSetting = () => chrome.privacy?.network?.webRTCIPHandlingPolicy;

/** Hides local network addresses from WebRTC without disabling calls. */
export async function syncWebRtc(settings) {
  const setting = webRtcSetting();
  if (!setting) return;
  const details = await setting.get({});
  if (details.levelOfControl === 'not_controllable' || details.levelOfControl === 'controlled_by_other_extensions') return;
  if (settings.webrtc && !settings.paused) {
    await setting.set({ value: 'default_public_interface_only' });
  } else {
    await setting.clear({});
  }
}

/** 'ours', 'available', 'other_extension' or 'policy'. */
export async function webRtcControl() {
  const setting = webRtcSetting();
  if (!setting) return 'policy';
  const { levelOfControl } = await setting.get({});
  if (levelOfControl === 'controlled_by_this_extension') return 'ours';
  if (levelOfControl === 'controlled_by_other_extensions') return 'other_extension';
  if (levelOfControl === 'not_controllable') return 'policy';
  return 'available';
}

function protectedHere(url, settings, offSites) {
  if (settings.paused) return false;
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== 'http:' && protocol !== 'https:') return true;
    return !isAllowlisted(hostname, offSites);
  } catch {
    return true;
  }
}

export async function syncActionForTab(tabId, url, settings, offSites) {
  const state = protectedHere(url, settings, offSites) ? 'on' : 'off';
  try {
    await chrome.action.setIcon({ tabId, path: ICONS[state] });
  } catch {
    // The tab closed in the meantime.
  }
}

export async function syncAction(settings, offSites) {
  // Chrome's automatic action count also counts the GPC header rule, so it
  // would show every request on the page; the request log sets the badge.
  await chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: false });
  await chrome.action.setBadgeBackgroundColor({ color: '#067a53' });
  await chrome.action.setBadgeTextColor?.({ color: '#ffffff' });
  await chrome.action.setIcon({ path: settings.paused ? ICONS.off : ICONS.on });
  await chrome.action.setTitle({ title: settings.paused ? 'Privacy Guardian (paused)' : 'Privacy Guardian' });
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.filter((t) => t.url).map((t) => syncActionForTab(t.id, t.url, settings, offSites)));
}
