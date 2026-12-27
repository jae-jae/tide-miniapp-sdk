(() => {
  'use strict';
  const SHELL_ORIGIN = __SHELL_ORIGIN__;
  const BOOTSTRAP_TOKEN = __BOOTSTRAP_TOKEN__;
  const DEV_MODE = __DEV_MODE__;
  let simDark = __INITIAL_DARK__;
  const CAPSULE = { width: 108, height: 48 };

  if (window.parent === window) return;

  // In interactive dev mode, sync CSS prefers-color-scheme and window.matchMedia to the simulator's scheme.
  const schemeListeners = new Set();
  if (DEV_MODE) {
    const origMatchMedia = window.matchMedia.bind(window);
    window.matchMedia = query => {
      const m = String(query || '').match(/^\s*\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)\s*$/i);
      if (!m) return origMatchMedia(query);
      const wantDark = m[1].toLowerCase() === 'dark';
      const entry = {
        media: query,
        wantDark,
        onchange: null,
        listeners: new Set(),
      };
      schemeListeners.add(entry);
      return {
        get media() { return entry.media; },
        get matches() { return wantDark ? simDark : !simDark; },
        get onchange() { return entry.onchange; },
        set onchange(fn) { entry.onchange = fn; },
        addEventListener(type, fn) { if (type === 'change' && fn) entry.listeners.add(fn); },
        removeEventListener(type, fn) { if (type === 'change') entry.listeners.delete(fn); },
        addListener(fn) { if (fn) entry.listeners.add(fn); },
        removeListener(fn) { entry.listeners.delete(fn); },
        dispatchEvent() { return true; },
      };
    };
  }

  function applyThemeInIframe(dark) {
    simDark = Boolean(dark);
    if (document.documentElement) {
      document.documentElement.style.colorScheme = simDark ? 'dark' : 'light';
    }
    if (DEV_MODE) {
      for (const link of document.querySelectorAll('link[rel~="stylesheet"]')) {
        const href = link.getAttribute('href');
        if (!href || href.includes('/__tide_runtime__/')) continue;
        try {
          const u = new URL(href, location.href);
          if (u.origin === location.origin) {
            u.searchParams.set('__tide_theme', simDark ? 'dark' : 'light');
            link.href = u.pathname + u.search;
          }
        } catch {}
      }
      for (const entry of schemeListeners) {
        const ev = { matches: entry.wantDark ? simDark : !simDark, media: entry.media };
        try { entry.onchange?.(ev); } catch {}
        for (const fn of entry.listeners) {
          try { fn(ev); } catch {}
        }
      }
    }
  }

  const channel = new MessageChannel();
  const port = channel.port1;
  let seq = 0;
  const pending = new Map();

  port.onmessage = async event => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'reply') {
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        p.resolve(msg.reply);
      }
    } else if (msg.type === 'receive') {
      try {
        window.__tideReceive?.(msg.event, msg.payload);
      } catch (err) {
        console.error(err);
      }
    } else if (msg.type === 'source') {
      let result;
      try {
        result = await window.__tideSource?.(msg.list, msg.index);
      } catch (err) {
        result = { ok: false, code: 'internal', message: String(err?.message || err) };
      }
      port.postMessage({ type: 'source-reply', id: msg.id, result });
    } else if (msg.type === 'theme') {
      applyThemeInIframe(msg.dark);
    }
  };
  port.start();

  window.parent.postMessage(
    { type: '__tide_connect__', token: BOOTSTRAP_TOKEN },
    SHELL_ORIGIN,
    [channel.port2]
  );

  // The status bar follows <meta name="theme-color">, as on the phone.
  let sentColor;
  const sendThemeColor = () => {
    const meta = [...document.querySelectorAll('meta[name="theme-color"]')].find(m => !m.media || matchMedia(m.media).matches);
    let color = null;
    if (meta?.content) {
      const paint = document.createElement('canvas').getContext('2d');
      paint.fillStyle = meta.content;
      color = paint.fillStyle;
    }
    if (color !== sentColor) port.postMessage({ type: 'theme-color', color: sentColor = color });
  };
  new MutationObserver(sendThemeColor).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['content', 'media'] });

  // Prevent mini app links from navigating away to external origins
  document.addEventListener('click', event => {
    const a = event.target?.closest?.('a[href]');
    if (!a) return;
    try {
      const target = new URL(a.href, location.href);
      if (target.origin !== location.origin) event.preventDefault();
    } catch {
      // ignore
    }
  }, true);

  if (document.documentElement) {
    document.documentElement.style.colorScheme = simDark ? 'dark' : 'light';
  }

  window.__tideHost = {
    platform: 'simulator',
    locale: __LOCALE__,
    strings: __STRINGS__,
    capsule: CAPSULE,
    call(op, data) {
      return new Promise(resolve => {
        const id = ++seq;
        pending.set(id, { resolve });
        port.postMessage({ type: 'call', id, op, data });
      });
    },
  };
})();
