/**
 * Sanitizes an image URL so reports never leak query strings, fragments, credentials, or data payloads.
 */
export function sanitizeImageUrl(rawSrc, appOrigin) {
  if (typeof rawSrc !== 'string') return { host: 'invalid', path: '' };
  const raw = rawSrc.trim();
  if (!raw) return { host: 'invalid', path: '' };
  if (/^data:/i.test(raw)) {
    return { host: 'data', path: raw.slice(0, 48).split(',')[0] };
  }
  if (/^blob:/i.test(raw)) {
    return { host: 'blob', path: '' };
  }

  let baseOrigin = 'http://127.0.0.1';
  if (typeof appOrigin === 'string' && appOrigin.trim()) {
    try {
      baseOrigin = new URL(appOrigin).origin;
    } catch {
      baseOrigin = 'http://127.0.0.1';
    }
  }

  let parsed;
  try {
    parsed = new URL(raw, `${baseOrigin}/`);
  } catch {
    return { host: 'invalid', path: '' };
  }

  if (parsed.origin === baseOrigin && parsed.pathname === '/__tide__/image') {
    const innerRaw = parsed.searchParams.get('url');
    if (innerRaw) {
      try {
        const inner = new URL(innerRaw);
        if (inner.hostname) {
          return { host: inner.hostname, path: inner.pathname, via: 'tide.image' };
        }
      } catch {
        // Fall through to invalid tide.image entry without leaking query string.
      }
      return { host: 'invalid', path: '', via: 'tide.image' };
    }
    return { host: 'local', path: parsed.pathname, via: 'tide.image' };
  }

  if (parsed.origin === baseOrigin) {
    return { host: 'local', path: parsed.pathname };
  }
  if (!parsed.hostname) {
    return { host: 'invalid', path: '' };
  }
  return { host: parsed.hostname, path: parsed.pathname };
}

const MAX_FAILURES = 20;

/**
 * Summarizes DOM `<img>` records (`{ src, complete, naturalWidth }`) collected from the app iframe.
 */
export function summarizeImages(records, appOrigin) {
  const list = Array.isArray(records) ? records : [];
  let loaded = 0;
  let pending = 0;
  let failed = 0;
  const grouped = new Map();

  for (const rec of list) {
    const src = typeof rec?.src === 'string' ? rec.src : '';
    const complete = Boolean(rec?.complete);
    const naturalWidth = Number(rec?.naturalWidth) || 0;

    if (complete && naturalWidth > 0) {
      loaded++;
    } else if (src.trim() !== '' && complete && naturalWidth === 0) {
      failed++;
      const entry = sanitizeImageUrl(src, appOrigin);
      const key = `${entry.host}\0${entry.path}\0${entry.via || ''}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.count++;
      } else {
        grouped.set(key, { ...entry, count: 1 });
      }
    } else {
      pending++;
    }
  }

  const failures = [];
  for (const item of grouped.values()) {
    if (failures.length >= MAX_FAILURES) break;
    failures.push({
      host: item.host,
      path: item.path,
      ...(item.via ? { via: item.via } : {}),
      ...(item.count > 1 ? { count: item.count } : {}),
    });
  }

  return {
    total: loaded + pending + failed,
    loaded,
    pending,
    failed,
    failures,
  };
}
