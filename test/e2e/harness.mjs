// Loads the unpacked extension into Playwright's Chromium and serves test
// pages. Every *.test host and a few real tracker hosts resolve to a local
// server, so tracker requests never leave the machine.
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const EXTENSION_PATH = fileURLToPath(new URL('../../', import.meta.url));

// Tracker hosts outside Chrome's HSTS preload list, so plain-HTTP test
// requests are not upgraded to HTTPS before they reach the local server.
const MAPPED_HOSTS = ['*.test', '*.quantserve.com', '*.doubleclick.net'];
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

function pageHtml(port) {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>News</title>
<script>window.results = {};</script>
<script src="http://cdn.test:${port}/lib.js" onload="results.lib = true" onerror="results.lib = false"></script>
<script src="http://pixel.quantserve.com:${port}/quant.js" onload="results.tracker = true" onerror="results.tracker = false"></script>
</head><body>
<h1>News</h1>
<img src="http://ad.doubleclick.net:${port}/pixel.gif" onload="results.dc = true" onerror="results.dc = false">
</body></html>`;
}

const FINGERPRINT_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Fingerprint</title></head><body>
<script>
function draw(doc) {
  const canvas = doc.createElement('canvas');
  canvas.width = 220;
  canvas.height = 40;
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'top';
  ctx.font = '16px Arial';
  ctx.fillStyle = '#f60';
  ctx.fillRect(10, 5, 120, 24);
  ctx.fillStyle = '#069';
  ctx.fillText('Privacy Guardian', 4, 10);
  return canvas;
}
window.fingerprint = async () => {
  const canvas = draw(document);
  const first = canvas.toDataURL();
  const second = canvas.toDataURL();
  const pixels = canvas.getContext('2d').getImageData(0, 0, 220, 40).data;
  let pixelSum = 0;
  for (let i = 0; i < pixels.length; i++) pixelSum = (pixelSum * 31 + pixels[i]) >>> 0;

  const frame = document.createElement('iframe');
  document.body.append(frame);
  const framed = draw(frame.contentWindow.document).toDataURL();

  const gl = document.createElement('canvas').getContext('webgl');
  const info = gl && gl.getExtension('WEBGL_debug_renderer_info');

  const audio = new OfflineAudioContext(1, 5000, 44100);
  const osc = audio.createOscillator();
  osc.type = 'triangle';
  osc.frequency.value = 10000;
  const comp = audio.createDynamicsCompressor();
  osc.connect(comp);
  comp.connect(audio.destination);
  osc.start(0);
  const buffer = await audio.startRendering();
  const samples = buffer.getChannelData(0);
  let audioSum = 0;
  for (let i = 4500; i < 5000; i++) audioSum += Math.abs(samples[i]);

  return {
    first,
    second,
    pixelSum,
    framed,
    renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null,
    genericRenderer: gl ? gl.getParameter(gl.RENDERER) : null,
    audio: audioSum,
    userAgent: navigator.userAgent,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    toDataURLSource: HTMLCanvasElement.prototype.toDataURL.toString(),
    gpc: navigator.globalPrivacyControl,
  };
};
</script></body></html>`;

export async function startServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const host = (req.headers.host || '').replace(/:\d+$/, '');
    const url = new URL(req.url, `http://${req.headers.host}`);
    requests.push({ host, path: url.pathname, search: url.search, headers: req.headers });
    const port = server.address().port;
    if (url.pathname === '/page' || url.pathname === '/article') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(pageHtml(port));
    } else if (url.pathname === '/fingerprint') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(FINGERPRINT_PAGE);
    } else if (url.pathname.endsWith('.js')) {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      res.end('/* script */');
    } else if (url.pathname.endsWith('.gif')) {
      res.writeHead(200, { 'content-type': 'image/gif' });
      res.end(GIF);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    requests,
    clear: () => { requests.length = 0; },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export async function launch() {
  const userDataDir = await mkdtemp(path.join(tmpdir(), 'pg-e2e-'));
  const hostRules = `${MAPPED_HOSTS.map((h) => `MAP ${h} 127.0.0.1`).join(', ')}`;
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: !process.env.HEADED,
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      `--host-resolver-rules=${hostRules}`,
      '--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable',
    ],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const extensionId = new URL(worker.url()).host;

  // The options page opens on install; reuse it to talk to the extension.
  const optionsUrl = `chrome-extension://${extensionId}/src/options/options.html`;
  let extPage = context.pages().find((p) => p.url().startsWith(optionsUrl));
  if (!extPage) {
    extPage = await context.newPage();
    await extPage.goto(optionsUrl);
  }

  async function api(type, payload = {}) {
    const response = await extPage.evaluate(([t, p]) => chrome.runtime.sendMessage({ type: t, ...p }), [type, payload]);
    if (!response?.ok) throw new Error(`${type} failed: ${response?.error}`);
    return response.result;
  }

  async function waitFor(predicate, { timeout = 60_000, interval = 250 } = {}) {
    const deadline = Date.now() + timeout;
    for (;;) {
      const state = await api('getState');
      if (predicate(state)) return state;
      if (Date.now() > deadline) throw new Error('Timed out waiting for extension state');
      await new Promise((r) => setTimeout(r, interval));
    }
  }

  return {
    context,
    worker,
    extensionId,
    extPage,
    api,
    waitFor,
    close: async () => {
      await context.close();
      await rm(userDataDir, { recursive: true, force: true });
    },
  };
}
