// Fingerprint shield, injected into the page's main world at document_start.
//
// Canvas, WebGL and audio readouts get a small amount of deterministic noise.
// The noise is derived from a key chosen once per browser session (see
// syncContentScripts) and the top-level site, so a site sees one stable
// fingerprint until the browser restarts, and different sites, including
// third-party frames on them, see different ones. Nothing is replaced with
// invented values: the WebGL unmasked vendor/renderer queries return the
// browser's generic VENDOR/RENDERER strings instead of the GPU model.
(() => {
  'use strict';

  const MARK = Symbol.for('privacy-guardian.fingerprint');
  const KEY_SLOT = Symbol.for('privacy-guardian.key');
  const MAX_PIXELS = 4_000_000;
  const MAX_SAMPLES = 2_000_000;
  const originals = new WeakMap();

  function takeKey() {
    const key = globalThis[KEY_SLOT];
    delete globalThis[KEY_SLOT];
    return Array.isArray(key) && key.length > 0 ? key.join('.') : null;
  }

  function topSite() {
    try {
      const ancestors = location.ancestorOrigins;
      const origin = ancestors && ancestors.length ? ancestors[ancestors.length - 1] : location.origin;
      return new URL(origin).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  }

  function hashString(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return h >>> 0;
  }

  const key = takeKey();
  const seed = key ? hashString(`${key}|${topSite()}`) : crypto.getRandomValues(new Uint32Array(1))[0];

  function mix(...values) {
    let h = seed;
    for (const v of values) {
      h = Math.imul(h ^ (v >>> 0), 0x9e3779b1);
      h ^= h >>> 15;
    }
    return h >>> 0;
  }

  function prng(state) {
    let a = state | 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function safe(fn) {
    try {
      return fn();
    } catch {
      return null;
    }
  }

  // Flips the lowest bit of one colour channel in about one visible pixel in
  // ten, and in at least one visible pixel.
  function noisePixels(data, width, height) {
    if (!data || width * height > MAX_PIXELS) return;
    const rand = prng(mix(width, height));
    let flipped = false;
    let firstVisible = -1;
    for (let i = 0; i + 3 < data.length; i += 4) {
      const r = rand();
      if (data[i + 3] === 0) continue;
      if (firstVisible < 0) firstVisible = i;
      if (r < 0.1) {
        data[i + (Math.floor(r * 30) % 3)] ^= 1;
        flipped = true;
      }
    }
    if (!flipped && firstVisible >= 0) data[firstVisible + (seed % 3)] ^= 1;
  }

  function noiseSamples(data, amplitude, ...salt) {
    if (!data || data.length > MAX_SAMPLES) return;
    const rand = prng(mix(data.length, ...salt));
    for (let i = 0; i < data.length; i++) {
      const delta = (rand() - 0.5) * 2 * amplitude;
      if (data[i] !== 0) data[i] += delta;
    }
  }

  function replaceMethod(proto, name, makeImpl) {
    const descriptor = proto && Object.getOwnPropertyDescriptor(proto, name);
    if (!descriptor || typeof descriptor.value !== 'function') return;
    const original = descriptor.value;
    const impl = makeImpl(original);
    const wrapper = {
      [name](...args) {
        return impl.call(this, args);
      },
    }[name];
    Object.defineProperty(wrapper, 'length', { value: original.length });
    originals.set(wrapper, original);
    Object.defineProperty(proto, name, { ...descriptor, value: wrapper });
  }

  function replaceGetter(proto, name, makeImpl) {
    const descriptor = proto && Object.getOwnPropertyDescriptor(proto, name);
    if (!descriptor || typeof descriptor.get !== 'function') return;
    const original = descriptor.get;
    const impl = makeImpl(original);
    const getter = Object.getOwnPropertyDescriptor({
      get [name]() {
        return impl.call(this);
      },
    }, name).get;
    originals.set(getter, original);
    Object.defineProperty(proto, name, { ...descriptor, get: getter });
  }

  function patchToString(win) {
    replaceMethod(win.Function.prototype, 'toString', (original) => function () {
      return original.call(originals.get(this) || this);
    });
  }

  function patchCanvas(win) {
    const Canvas = win.HTMLCanvasElement;
    const Context2D = win.CanvasRenderingContext2D;
    if (!Canvas || !Context2D) return;
    const createElement = win.Document.prototype.createElement;
    const getContext = Canvas.prototype.getContext;
    const drawImage = Context2D.prototype.drawImage;
    const getImageData = Context2D.prototype.getImageData;
    const putImageData = Context2D.prototype.putImageData;

    const noisedCopy = (canvas) => {
      const { width, height } = canvas;
      if (!width || !height || width * height > MAX_PIXELS) return null;
      const copy = createElement.call(canvas.ownerDocument || win.document, 'canvas');
      copy.width = width;
      copy.height = height;
      const ctx = getContext.call(copy, '2d');
      if (!ctx) return null;
      drawImage.call(ctx, canvas, 0, 0);
      const image = getImageData.call(ctx, 0, 0, width, height);
      noisePixels(image.data, width, height);
      putImageData.call(ctx, image, 0, 0);
      return copy;
    };

    const exportThroughCopy = (original) => function (args) {
      const copy = safe(() => noisedCopy(this));
      return original.apply(copy || this, args);
    };
    replaceMethod(Canvas.prototype, 'toDataURL', exportThroughCopy);
    replaceMethod(Canvas.prototype, 'toBlob', exportThroughCopy);

    const noisyRead = (original) => function (args) {
      const image = original.apply(this, args);
      safe(() => noisePixels(image.data, image.width, image.height));
      return image;
    };
    replaceMethod(Context2D.prototype, 'getImageData', noisyRead);

    const Offscreen = win.OffscreenCanvas;
    const OffscreenContext2D = win.OffscreenCanvasRenderingContext2D;
    if (Offscreen && OffscreenContext2D) {
      const offGetContext = Offscreen.prototype.getContext;
      const offDrawImage = OffscreenContext2D.prototype.drawImage;
      const offGetImageData = OffscreenContext2D.prototype.getImageData;
      const offPutImageData = OffscreenContext2D.prototype.putImageData;
      replaceMethod(Offscreen.prototype, 'convertToBlob', (original) => function (args) {
        const copy = safe(() => {
          const { width, height } = this;
          if (!width || !height || width * height > MAX_PIXELS) return null;
          const canvas = new Offscreen(width, height);
          const ctx = offGetContext.call(canvas, '2d');
          offDrawImage.call(ctx, this, 0, 0);
          const image = offGetImageData.call(ctx, 0, 0, width, height);
          noisePixels(image.data, width, height);
          offPutImageData.call(ctx, image, 0, 0);
          return canvas;
        });
        return original.apply(copy || this, args);
      });
      replaceMethod(OffscreenContext2D.prototype, 'getImageData', noisyRead);
    }
  }

  function patchWebGL(win) {
    const UNMASKED_VENDOR = 0x9245;
    const UNMASKED_RENDERER = 0x9246;
    const VENDOR = 0x1f00;
    const RENDERER = 0x1f01;
    const RGBA = 0x1908;
    const UNSIGNED_BYTE = 0x1401;
    for (const name of ['WebGLRenderingContext', 'WebGL2RenderingContext']) {
      const Context = win[name];
      if (!Context) continue;
      replaceMethod(Context.prototype, 'getParameter', (original) => function (args) {
        if (args[0] === UNMASKED_VENDOR) return original.call(this, VENDOR);
        if (args[0] === UNMASKED_RENDERER) return original.call(this, RENDERER);
        return original.apply(this, args);
      });
      replaceMethod(Context.prototype, 'readPixels', (original) => function (args) {
        const result = original.apply(this, args);
        const [, , width, height, format, type, pixels] = args;
        if (format === RGBA && type === UNSIGNED_BYTE && ArrayBuffer.isView(pixels) && pixels.BYTES_PER_ELEMENT === 1) {
          safe(() => noisePixels(pixels, width, height));
        }
        return result;
      });
    }
  }

  function patchAudio(win) {
    const Buffer = win.AudioBuffer;
    if (Buffer) {
      const getChannelData = Buffer.prototype.getChannelData;
      const noised = new WeakSet();
      const channelWithNoise = (buffer, channel) => {
        const data = getChannelData.call(buffer, channel);
        if (!noised.has(data)) {
          noised.add(data);
          noiseSamples(data, 1e-7, channel, buffer.sampleRate);
        }
        return data;
      };
      replaceMethod(Buffer.prototype, 'getChannelData', () => function (args) {
        return channelWithNoise(this, args[0]);
      });
      replaceMethod(Buffer.prototype, 'copyFromChannel', (original) => function (args) {
        safe(() => channelWithNoise(this, args[1]));
        return original.apply(this, args);
      });
    }

    const Analyser = win.AnalyserNode;
    if (Analyser) {
      replaceMethod(Analyser.prototype, 'getFloatFrequencyData', (original) => function (args) {
        const result = original.apply(this, args);
        safe(() => noiseSamples(args[0], 1e-4, 1));
        return result;
      });
      replaceMethod(Analyser.prototype, 'getFloatTimeDomainData', (original) => function (args) {
        const result = original.apply(this, args);
        safe(() => noiseSamples(args[0], 1e-7, 2));
        return result;
      });
    }
  }

  // Scripts often read fingerprints through a freshly created same-origin
  // iframe before any content script has run in it.
  function patchFrames(win) {
    const Frame = win.HTMLIFrameElement;
    if (!Frame) return;
    replaceGetter(Frame.prototype, 'contentWindow', (original) => function () {
      const child = original.call(this);
      if (child) safe(() => protect(child));
      return child;
    });
    replaceGetter(Frame.prototype, 'contentDocument', (original) => function () {
      const doc = original.call(this);
      if (doc && doc.defaultView) safe(() => protect(doc.defaultView));
      return doc;
    });
  }

  function protect(win) {
    try {
      if (!win.HTMLCanvasElement || Object.prototype.hasOwnProperty.call(win, MARK)) return;
    } catch {
      return; // Cross-origin window.
    }
    Object.defineProperty(win, MARK, { value: true });
    safe(() => patchToString(win));
    safe(() => patchCanvas(win));
    safe(() => patchWebGL(win));
    safe(() => patchAudio(win));
    safe(() => patchFrames(win));
  }

  protect(window);
})();
