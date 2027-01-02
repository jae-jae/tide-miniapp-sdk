// The `tide` object every mini app sees. Tide on the phone and the simulator on a computer inject THIS file
// unchanged, so a mini app cannot tell them apart. See MiniApps/SPEC.md. The host defines, just before it:
//   window.__tideHost = { platform: 'ios' | 'simulator', capsule: { width, height }, locale, strings: { key: text },
//     call(op, data) -> Promise<{ ok: true, value } | { ok: false, code, message }> }
// and talks back through window.__tideReceive(event, payload) and window.__tideSource(list, index).
(() => {
  'use strict';
  const host = window.__tideHost;
  if (!host || window.tide) return;
  delete window.__tideHost;

  class TideError extends Error {
    constructor(code, message) { super(message); this.name = 'TideError'; this.code = code; }
  }
  const call = async (op, data = {}) => {
    const reply = await host.call(op, data);
    if (reply?.ok) return reply.value;
    throw new TideError(reply?.code || 'internal', reply?.message || 'The call failed.');
  };
  const bad = message => { throw new TideError('bad_request', message); };
  const address = value => { try { return new URL(value).href; } catch { return bad(`Not a full address: ${value}`); } };

  // ----- language: the host has already chosen it and filled the gaps -----
  const strings = host.strings || {}, unknown = new Set();
  const t = (key, values) => {
    if (!Object.hasOwn(strings, key)) {
      if (!unknown.has(key)) console.warn(`i18n.json has no text "${key}".`);
      unknown.add(key);
      return String(key);
    }
    return strings[key].replace(/\{(\w+)\}/g, (all, name) => values && Object.hasOwn(values, name) ? String(values[name]) : all);
  };

  // ----- player -----
  let list = 0, source = null, lists = 0;
  const player = {
    onchange: null,
    async open(options) {
      const episodes = options?.episodes, index = options?.index ?? 0;
      if (typeof options?.source !== 'function') bad('player.open needs a source(index) function.');
      if (!Array.isArray(episodes) || !episodes.length) bad('player.open needs at least one episode.');
      if (!Number.isInteger(index) || !episodes[index]) bad('player.open: index is outside the episode list.');
      if (options.audio !== undefined && typeof options.audio !== 'boolean') bad('player.open: audio must be a boolean.');
      // The host may ask for the first source before it answers, so the new list counts at once; a refused one is undone.
      const before = [list, source], mine = list = ++lists;
      source = options.source;
      try {
        await call('player.open', { list, title: String(options.title ?? ''), index,
          titles: episodes.map(e => String(e?.title ?? '')), position: Math.max(0, Number(options.position) || 0),
          audio: Boolean(options.audio) });
      } catch (error) {
        if (list === mine) [list, source] = before;
        throw error;
      }
    },
    go: index => call('player.go', { index }),
    seek: async position => {
      if (typeof position !== 'number' || !Number.isFinite(position) || position < 0) bad('player.seek needs a non-negative number of seconds.');
      return call('player.seek', { position });
    },
    close: () => call('player.close'),
  };

  // The host asks where an episode is. A question about an older list gets no answer.
  const answerSource = async (asked, index) => {
    if (asked !== list || !source) return { ok: false, code: 'cancelled', message: 'The episode list has changed.' };
    try {
      const found = await source(index);
      const value = {};
      for (const key of ['url', 'embed', 'referer']) if (found?.[key]) value[key] = address(found[key]);
      if (!value.url === !value.embed) bad('source(index) must return either url or embed.');
      if (value.embed && !value.referer) bad('source(index): embed needs a referer.');
      return { ok: true, value };
    } catch (error) {
      return { ok: false, code: error?.code || 'internal', message: String(error?.message || error) };
    }
  };
  // ----- embed: the content of a site's page, which the host lays over an element of the mini app -----
  let embeds = 0, view = null;
  const selector = (value, name) => {
    if (typeof value !== 'string' || !value.trim() || value.length > 2000) bad(`embed: ${name} must be a CSS selector.`);
    // The host asks which elements contain it, and a selector with :has() cannot stand there.
    try { document.createDocumentFragment().querySelector(value); document.createDocumentFragment().querySelector(`:has(${value})`); } catch { bad(`embed: ${name} is not a selector that can be used here: ${value}`); }
    return value;
  };
  const embed = async (url, options) => {
    const page = address(url), content = selector(options?.content, 'content');
    const [hide, fill, whole, overlay] = ['hide', 'fill', 'whole', 'overlay'].map(name => options[name] == null ? undefined : selector(options[name], name));
    const background = options.background == null ? undefined : String(options.background);
    if (background !== undefined && !CSS.supports('color', background)) bad(`embed: background is not a colour: ${background}`);
    const into = typeof options.into === 'string' ? document.querySelector(options.into) : options.into;
    if (!(into instanceof Element) || !into.isConnected) bad('embed: into must be an element of the page, or a selector for one.');
    view?.close();
    const id = ++embeds;
    let sent = '', until = 0, frame = 0, gone = 0, isOpen = true;
    const measure = () => {
      const shown = into.isConnected && into.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && document.fullscreenElement === null;
      const box = shown ? into.getBoundingClientRect() : { x: 0, y: 0, width: 0, height: 0 };
      return [box.x, box.y, box.width, box.height].map(side => Math.round(side * 100) / 100);
    };
    // Follows the element while something moves, and rests otherwise.
    const follow = () => {
      frame = 0;
      if (!isOpen) return;
      const now = performance.now(), sides = measure(), next = sides.join();
      if (next !== sent) {
        sent = next;
        until = now + 500;
        host.call('embed.frame', { id, frame: sides }).catch(() => {});
      }
      if (now < until) frame = requestAnimationFrame(follow);
      if (into.isConnected) gone = 0;
      else gone ||= setTimeout(() => { if (!into.isConnected) self.close(); gone = 0; }, 3000);
    };
    const wake = () => {
      until = performance.now() + 500;
      if (!frame && isOpen) frame = requestAnimationFrame(follow);
    };
    const events = ['scroll', 'resize', 'transitionrun', 'transitionend', 'animationstart', 'animationend', 'fullscreenchange'];
    const sizes = new ResizeObserver(wake), changes = new MutationObserver(wake);
    const stop = () => {
      isOpen = false;
      if (view === self) view = null;
      cancelAnimationFrame(frame);
      clearTimeout(gone);
      sizes.disconnect();
      changes.disconnect();
      for (const event of events) removeEventListener(event, wake, true);
    };
    const now = { state: 'loading', url: page, overlay: false };
    const self = Object.seal({
      onchange: null,
      ontap: null,
      get state() { return now.state; },
      get url() { return now.url; },
      get overlay() { return now.overlay; },
      async load(next) {
        const url = address(next), before = { ...now };
        Object.assign(now, { state: 'loading', url, overlay: false });
        try { await call('embed.load', { id, url }); } catch (error) { Object.assign(now, before); throw error; }
      },
      close() {
        if (!isOpen) return;
        stop();
        host.call('embed.close', { id }).catch(() => {});
      },
    });
    views.set(self, { id, take({ type, ...rest }) {
      if (type === 'tap') return self.ontap?.(rest);
      Object.assign(now, rest);
      self.onchange?.({ ...now });
    } });
    view = self;
    sent = measure().join();
    try { await call('embed.open', { id, url: page, content, hide, background, fill, whole, overlay, frame: measure() }); } catch (error) { stop(); throw error; }
    if (!isOpen) return self;
    sizes.observe(into);
    sizes.observe(document.documentElement);
    changes.observe(document, { subtree: true, childList: true, attributes: true });
    for (const event of events) addEventListener(event, wake, { capture: true, passive: true });
    wake();
    return self;
  };
  const views = new WeakMap();
  // ----- app -----
  const app = { onresume: null };
  const receive = (event, payload) => {
    try {
      if (event === 'player') player.onchange?.(payload);
      else if (event === 'resume') app.onresume?.(payload);
      else if (event === 'embed' && view) {
        const { id, ...rest } = payload, shown = views.get(view);
        if (shown.id === id) shown.take(rest);
      }
    } catch (error) { console.error(error); }
  };

  // ----- cache: the host keeps text; everything else about it is decided here, the same on every host -----
  const named = key => (typeof key === 'string' && key.length >= 1 && key.length <= 200 ? key : bad('A cache key is a string of 1 to 200 characters.'));
  const cache = Object.freeze({
    async get(key) {
      const hit = await call('cache.get', { key: named(key) });
      return hit ? { value: JSON.parse(hit.text), savedAt: hit.savedAt } : null;
    },
    async set(key, value) {
      const text = JSON.stringify(value);
      if (text === undefined) bad('cache.set needs a value that JSON can hold.');
      await call('cache.set', { key: named(key), text });
    },
    async delete(key) { await call('cache.delete', { key: named(key) }); },
    async clear() { await call('cache.clear'); },
    async show(key, load, render, options) {
      named(key);
      if (typeof load !== 'function' || typeof render !== 'function') bad('cache.show needs a load and a render function.');
      // A cache that cannot be read or written must never keep the app from showing its content.
      const saved = await cache.get(key).catch(error => { console.warn(error); return null; });
      if (saved) {
        await render(saved.value, { cached: true, savedAt: saved.savedAt });
        const age = Date.now() - saved.savedAt;
        if (age >= 0 && age < (Number(options?.fresh) || 0)) return saved.value;
      }
      let value;
      try { value = await load(); } catch (error) {
        if (!saved) throw error;
        await render(saved.value, { cached: true, savedAt: saved.savedAt, error });
        return saved.value;
      }
      await cache.set(key, value).catch(error => console.warn(error));
      if (saved && JSON.stringify(saved.value) === JSON.stringify(value)) return saved.value;
      await render(value, { cached: false, savedAt: Date.now() });
      return value;
    },
  });

  // ----- pictures: an address of the mini app itself. The host requests the picture, and checks both sites each time it does -----
  const picture = '/__tide__/image?', taken = new WeakMap();
  // WebKit goes on loading a picture that no <img> shows any more, in place of the ones on screen. So the host is told to stop, and
  // an <img> that was taken out of the page before its picture was there gets its address back when it returns.
  const watchPictures = records => {
    const left = new Set();
    const each = (nodes, use) => { for (const node of nodes) if (node.nodeType === 1) for (const img of node.tagName === 'IMG' ? [node] : node.querySelectorAll('img')) use(img); };
    for (const { type, target, oldValue, removedNodes, addedNodes } of records) {
      if (type === 'attributes') {
        if (oldValue?.startsWith(picture)) left.add(oldValue);
        if (target.hasAttribute('src')) taken.delete(target);
        continue;
      }
      each(removedNodes, img => {
        const src = img.getAttribute('src');
        if (img.isConnected || img.complete || !src?.startsWith(picture)) return;
        taken.set(img, src);
        img.removeAttribute('src');
        left.add(src);
      });
      each(addedNodes, img => {
        if (!img.isConnected || !taken.has(img)) return;
        if (!img.hasAttribute('src')) img.setAttribute('src', taken.get(img));
        taken.delete(img);
      });
    }
    if (left.size) for (const img of document.images) left.delete(img.getAttribute('src'));
    if (left.size) host.call('image.stop', { addresses: [...left] }).catch(() => {});
  };
  let watcher = null;
  const asked = (url, options) => `url=${encodeURIComponent(address(url))}&referer=${encodeURIComponent(address(options.referer))}`;
  const image = (url, options) => {
    if (options?.referer == null) bad('image needs a referer: the address of a page the site shows the picture on.');
    const made = picture + asked(url, options);
    if (!watcher) {
      watcher = new MutationObserver(watchPictures);
      watcher.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'], attributeOldValue: true });
    }
    return made;
  };

  // ----- files: the same for bytes. Only a fetch can send this header, so nothing can run what a site sent as a script or a page -----
  const read = window.fetch?.bind(window);
  const file = async (url, options) => {
    if (options?.referer == null) bad('file needs a referer: the address of a page the site links the file on.');
    const from = `/__tide__/file?${asked(url, options)}`, signal = options.signal ?? undefined;
    let response;
    try { response = await read(from, { signal, headers: { 'X-Tide-File': '1' }, cache: 'no-store' }); } catch (error) {
      throw new TideError(signal?.aborted ? 'cancelled' : 'network', signal?.aborted ? 'The file was cancelled.' : String(error?.message || error));
    }
    const result = response.headers.get('X-Tide-Result');
    if (!result) return response;
    if (/^\d+$/.test(result)) return new Response(null, { status: Number(result) });
    throw new TideError(result, await response.text());
  };

  // ----- saveImage: downloads a picture on the host and saves it directly to Photos -----
  const saveImage = async (url, options) => {
    if (options != null && (typeof options !== 'object' || Array.isArray(options))) bad('saveImage: options must be an object.');
    const target = address(url);
    const referer = options?.referer == null ? undefined : address(options.referer);
    needsTap('saveImage');
    return call('saveImage', { url: target, ...(referer ? { referer } : {}) });
  };

  // ----- log: the user can copy it from the mini app's menu and hand it to whoever maintains the app -----
  const report = (level, message) => { host.call('log', { level, message: String(message).slice(0, 4000) }).catch(() => {}); };
  // WebKit's stack has only the places, Chrome's starts with the message.
  const describe = error => {
    if (!(error instanceof Error)) return error;
    const stack = error.stack || '';
    return stack.includes(error.message) && stack.startsWith(error.name) ? stack : `${error.name}: ${error.message}\n${stack}`.trim();
  };
  for (const level of host.verbose ? ['debug', 'log', 'info', 'warn', 'error'] : ['warn', 'error']) {
    const original = console[level].bind(console);
    console[level] = (...items) => {
      original(...items);
      report(level, items.map(i => i instanceof Error ? describe(i) : typeof i === 'object' ? JSON.stringify(i) : i).join(' '));
    };
  }
  addEventListener('error', e => {
    const file = e.target !== window && (e.target?.src || e.target?.href);
    // The host has already logged why a picture of tide.image did not come. One that a site no longer has is no fault of the mini app.
    if (file && String(file).includes(picture)) return;
    if (file) report(e.target.tagName === 'IMG' ? 'warn' : 'error', `Could not load ${file}`);
    else report('error', e.error ? describe(e.error) : e.message);
  }, true);
  addEventListener('unhandledrejection', e => report('error', `Unhandled: ${describe(e.reason)}`));

  // ----- navigator.wakeLock, which WebKit refuses to pages inside an app: the same, with Tide keeping the screen on -----
  if (host.wakeLock) {
    const held = new Set();
    class WakeLockSentinel extends EventTarget {
      type = 'screen';
      released = false;
      onrelease = null;
      async release() {
        if (this.released) return;
        this.released = true;
        held.delete(this);
        if (!held.size) host.call('wakeLock', { on: false }).catch(() => {});
        const event = new Event('release');
        this.onrelease?.(event);
        this.dispatchEvent(event);
      }
    }
    const request = async (type = 'screen') => {
      if (type !== 'screen') throw new TypeError('Only "screen" is supported.');
      if (document.visibilityState !== 'visible') throw new DOMException('The page is not visible.', 'NotAllowedError');
      const lock = new WakeLockSentinel();
      held.add(lock);
      try { await call('wakeLock', { on: true }); } catch (error) { held.delete(lock); throw new DOMException(error.message, 'NotAllowedError'); }
      return lock;
    };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') for (const lock of [...held]) lock.release(); });
    Object.defineProperty(navigator, 'wakeLock', { value: Object.freeze({ request }), configurable: true });
  }

  // The host looks for a tap by itself. This only says so sooner, and the same everywhere.
  const needsTap = name => {
    if (!window.navigator.userActivation?.isActive) throw new TideError('denied', `tide.${name} works only right after the user has tapped something.`);
  };
  const tapped = (name, url) => {
    const page = { url: address(url) };
    if (!/^https?:/.test(page.url)) bad(`${name}: only http and https addresses can be opened.`);
    needsTap(name);
    return page;
  };

  // ----- translation: one call at a time, in the order they came. The host refuses a second one -----
  const language = (value, name) => {
    try { if (/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(value)) return Intl.getCanonicalLocales(value)[0]; } catch { /* below */ }
    return bad(`${name} must be a language such as "ja" or "zh-Hans".`);
  };
  let lastTranslation = Promise.resolve(), translations = 0;
  const translate = async (texts, options) => {
    if (!Array.isArray(texts) || !texts.every(text => typeof text === 'string')) bad('translate needs an array of texts.');
    const from = options?.from ?? [];
    if (!Array.isArray(from) || from.length > 20) bad('translate: from must be an array of at most 20 languages.');
    const data = { texts: [...texts], to: language(options?.to ?? host.locale, 'translate: to'), from: from.map(one => language(one, 'translate: from')) };
    if (texts.length > 200) throw new TideError('too_large', `translate takes at most 200 texts at once, not ${texts.length}.`);
    if (texts.some(text => text.length > 5000)) throw new TideError('too_large', 'translate takes at most 5,000 characters per text.');
    if (texts.reduce((sum, text) => sum + text.length, 0) > 50_000) throw new TideError('too_large', 'translate takes at most 50,000 characters at once.');
    if (!texts.length) return [];
    if (translations > 10) throw new TideError('limit', 'Too many calls of translate are waiting. Put more texts into one.');
    translations += 1;
    const mine = lastTranslation.then(() => call('translate', data));
    lastTranslation = mine.catch(() => {});
    try { return await mine; } finally { translations -= 1; }
  };
  const prepareTranslation = async options => {
    const data = { from: language(options?.from, 'prepareTranslation: from'), to: language(options?.to ?? host.locale, 'prepareTranslation: to') };
    needsTap('prepareTranslation');
    return call('prepareTranslation', data);
  };

  const define = (name, value) => Object.defineProperty(window, name, { value, writable: false, configurable: false });
  define('tide', Object.freeze({
    version: 11,
    platform: host.platform,
    locale: host.locale,
    t,
    fetch: async (url, options) => call('fetch', { url: address(url), method: options?.method, headers: options?.headers,
      body: options?.body, timeout: options?.timeout, responseType: options?.responseType, credentials: options?.credentials }),
    image,
    file,
    saveImage,
    openURL: async url => call('openURL', tapped('openURL', url)),
    openPage: async url => call('openPage', tapped('openPage', url)),
    embed,
    translate,
    prepareTranslation,
    login: async (url, options) => call('login', { url: address(url), ...(options?.until ? { until: address(options.until) } : {}) }),
    cache,
    app,
    player,
  }));
  define('__tideReceive', receive);
  define('__tideSource', answerSource);

  const root = document.documentElement;
  const place = target => {
    target.style.setProperty('--tide-capsule-width', `${host.capsule.width}px`);
    target.style.setProperty('--tide-capsule-height', `${host.capsule.height}px`);
  };
  if (root) place(root); else new MutationObserver((_, watcher) => {
    if (document.documentElement) { watcher.disconnect(); place(document.documentElement); }
  }).observe(document, { childList: true });
})();
