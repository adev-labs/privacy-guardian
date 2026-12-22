# Privacy Guardian

A Manifest V3 extension for Chrome and other Chromium browsers that blocks trackers with open filter lists, removes tracking parameters from links, sends Global Privacy Control and, if you turn it on, adds noise to browser fingerprints.

Blocking runs on Chrome's built-in `declarativeNetRequest` engine: the browser matches requests itself. The extension observes only the requests that end up blocked, to list them in the popup.

<p>
  <img src="docs/popup.png" alt="Toolbar popup" width="300">
  <img src="docs/options-lists.png" alt="Filter list settings" width="520">
</p>

## Features

- **Tracker blocking.** A built-in list of about 140 major analytics, ad and data broker domains works offline. On top of it you can turn on EasyPrivacy, Peter Lowe's Blocklist, AdGuard Tracking Protection and EasyList. Lists are downloaded from their maintainers and refreshed when their `Expires` header says so.
- **Blocked requests log.** The popup shows how many requests were blocked on the page, which lists blocked them, and the blocked addresses grouped by domain. The count also appears on the toolbar icon (you can turn that off).
- **Per-site switch.** Turn protection off for a site from the popup for an hour, until the browser restarts, or always. "Always" adds the site to Allowed sites, and the popup offers to undo it. Blocking, link cleaning, GPC and the fingerprint shield all stop there, and the toolbar icon turns grey.
- **Link cleaning.** `utm_*`, `gclid`, `fbclid`, `msclkid` and about 40 other tracking parameters are removed before the page loads. Parameters that sites rely on, such as `ref` or `source`, are kept.
- **Global Privacy Control.** Sends the `Sec-GPC: 1` header and sets `navigator.globalPrivacyControl`.
- **WebRTC IP protection.** Uses Chrome's privacy API so WebRTC no longer exposes your local network address. Video calls keep working.
- **Fingerprint shield** (optional, off by default). See [Fingerprint shield](#fingerprint-shield).
- **Your own filters.** Write rules in Adblock Plus / uBlock Origin syntax. The settings page lists any line it cannot convert and says why.
- **Backup.** Export your settings, allowed sites and filters to JSON and import them again.
- Light and dark themes follow the system setting.

## Install

1. Clone or download this repository. The extension has no build step.
2. In Chrome, open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the repository folder.

`npm run package` builds a zip with only the files the browser needs, for example for the Chrome Web Store. Node.js is needed only for tests and scripts.

Requires Chrome, Edge, Brave or another Chromium browser, version 121 or later, on Windows, macOS or Linux.

## How it works

### Filter conversion

[`src/shared/filter-parser.js`](src/shared/filter-parser.js) converts network filters into declarativeNetRequest rules. It supports:

- domain anchors and wildcards;
- exceptions (`@@`) and `$important`;
- resource types and their negations;
- `$third-party` and `$domain=`;
- `$to=`, `$denyallow=`, `$method=` and `$match-case`;
- `$document` exceptions;
- `$badfilter`;
- hosts-file lines.

Some filters cannot be converted exactly: cosmetic filters, scriptlets, regex filters, `$redirect`, `$removeparam` and other modifiers that declarativeNetRequest cannot express. The parser skips them. A converted rule never blocks more than the original filter would.

Chrome allows an extension 30,000 dynamic rules. Big lists are mostly lists of hostnames, so filters that differ only in the hostname are merged into one rule with a `requestDomains` list. Matching stays the same: the domain and its subdomains. The rule count drops sharply:

| List | Filters | Chrome rules |
| --- | ---: | ---: |
| EasyPrivacy | 57,048 | 9,428 |
| Peter Lowe's Blocklist | 3,580 | 4 |
| EasyList | 56,272 | 3,840 |
| AdGuard Tracking Protection | 546,275 | 10,288 |

Snapshot of December 2026. All four lists fit together, and the end-to-end tests check that Chrome accepts every rule.

### Rule priorities

| Priority | Source |
| ---: | --- |
| 10000 | Global pause (`allowAllRequests`) |
| 9000 | Allowed sites and sites switched off for now (`allowAllRequests`) |
| 4 to 6 | Your filters: block, exception, important block |
| 1 to 3 | List filters: block, exception, important block |

Each source has its own range of rule IDs. When a page is open, the popup maps the rules that matched back to the list they came from. Sites switched off for an hour or until a restart use a session rule, which Chrome drops when the browser closes.

### Blocked requests log

declarativeNetRequest reports which rules matched, but not the addresses they blocked. To show them, the service worker listens to `webRequest.onErrorOccurred` without blocking anything and records requests that failed with `net::ERR_BLOCKED_BY_CLIENT`. The log is kept per tab in session storage, starts over when the tab navigates to a new page, and is deleted when the tab closes or the browser exits.

### Fingerprint shield

When it is on, a script runs in the page at `document_start`. It adds a small amount of deterministic noise to the data a fingerprinting script can read back:

- canvas `toDataURL`, `toBlob` and `getImageData`, including `OffscreenCanvas`;
- WebGL `readPixels`;
- audio buffers and analyser output.

The noise comes from a random key chosen once per browser session, mixed with the top-level site. A site reads the same values on every visit until the browser restarts, so the shield does not stand out by changing on every page load. Different sites, including third-party frames embedded in them, see different values, so they cannot match you to each other. Canvases are copied before the noise is added, so the page's own pixels stay unchanged.

Registered page scripts cannot receive arguments, so the session key travels as the order of 16 one-line scripts (`src/content/key/`) that run just before the shield. The shield reads the key and deletes it before any page script runs.

The WebGL "unmasked" vendor and renderer queries return the browser's generic `VENDOR` and `RENDERER` strings instead of the GPU model. The shield does not invent values: the user agent, screen size, language and time zone stay real, because a made-up value that contradicts the rest of the browser makes you easier to identify.

Same-origin iframes created by a script are covered as soon as the script touches them.

## Permissions

| Permission | Why |
| --- | --- |
| `declarativeNetRequest` | Blocking rules, link cleaning and the GPC header |
| `host_permissions: <all_urls>` | Redirecting cleaned links and adding the GPC header on every site |
| `scripting` | Registering the GPC and fingerprint shield page scripts |
| `privacy` | WebRTC IP handling policy |
| `webRequest` | Observing blocked requests for the log and the toolbar count; nothing is blocked or changed through it |
| `storage`, `alarms` | Settings, scheduled list updates and the end of timed pauses |
| `activeTab` | Per-list counts in the popup for the tab you opened it on |

The extension collects nothing and sends nothing anywhere. Its only network requests download the filter lists you turned on.

## Development

```sh
npm install
npm run lint                     # ESLint
npm test                         # unit tests (Node.js 22+)
npx playwright install chromium  # once, for browser tests
npm run test:e2e                 # loads the extension into Chromium
npm run package                  # dist/privacy-guardian-<version>.zip
```

The end-to-end tests point a set of test hostnames at a local server, so tracker requests never leave the machine. One test downloads all four real lists; set `PG_E2E_OFFLINE=1` to skip it. On Windows, set the variable with `set PG_E2E_OFFLINE=1` (cmd) or `$env:PG_E2E_OFFLINE=1` (PowerShell).

Other scripts:

- `npm run build:rules` compiles [`rules/src/core.txt`](rules/src/core.txt) into the static ruleset.
- `npm run build:icons` redraws the icons from the logo outline.
- `npm run screenshots` captures the images in `docs/`.

```
src/
  background/   service worker: settings sync, list updates, rule budget, request log
  content/      page scripts: fingerprint shield and its session key, GPC property
  shared/       filter parser, rule layout, settings (also used by tests and scripts)
  popup/        toolbar popup
  options/      settings page
  ui/           shared styles and helpers
rules/          built-in ruleset and its source
test/unit/      parser, settings, rule layout, project checks
test/e2e/       Playwright tests against a real Chromium
```

## License

MIT, see [LICENSE](LICENSE). The filter lists are not part of this repository. They are downloaded from their maintainers at runtime and remain under their own licenses.
