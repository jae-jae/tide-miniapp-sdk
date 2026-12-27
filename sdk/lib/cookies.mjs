const CHALLENGE_COOKIE_NAMES = new Set(['cf_clearance', '__cf_bm', '_cfuvid']);

export { CHALLENGE_COOKIE_NAMES };

export function defaultCookiePath(pathname) {
  if (!pathname || pathname[0] !== '/') return '/';
  if (pathname === '/') return '/';
  const idx = pathname.lastIndexOf('/');
  if (idx <= 0) return '/';
  return pathname.slice(0, idx);
}

export function domainMatchesCookie(hostname, cookieDomain) {
  const host = hostname.toLowerCase();
  const dom = cookieDomain.toLowerCase();
  if (dom.startsWith('.')) {
    const bare = dom.slice(1);
    return host === bare || host.endsWith('.' + bare);
  }
  return host === dom;
}

export function pathMatchesCookie(reqPath, cookiePath) {
  const p = reqPath || '/';
  const cp = cookiePath || '/';
  if (p === cp) return true;
  if (cp.endsWith('/')) return p.startsWith(cp);
  return p.startsWith(cp + '/');
}

export function filterCookiesForUrl(cookies, url, { nowMs = Date.now(), onlyNames = null } = {}) {
  const reqPath = url.pathname || '/';
  const isHttps = url.protocol === 'https:';
  const matched = [];

  for (const c of cookies) {
    if (!c || !c.name) continue;
    if (onlyNames && !onlyNames.has(c.name)) continue;
    if (c.secure && !isHttps) continue;
    if (!c.session && typeof c.expires === 'number' && c.expires > 0 && c.expires * 1000 <= nowMs) {
      continue;
    }
    if (!domainMatchesCookie(url.hostname, c.domain || '')) continue;
    if (!pathMatchesCookie(reqPath, c.path || '/')) continue;
    matched.push(c);
  }

  // RFC 6265: longest path first
  matched.sort((a, b) => (b.path || '/').length - (a.path || '/').length);
  return matched;
}

export function formatCookieHeader(cookies) {
  return cookies.map(c => `${c.name}=${c.value}`).join('; ');
}

export function parseSetCookieHeader(headerStr, requestUrl, nowMs = Date.now()) {
  if (typeof headerStr !== 'string' || !headerStr.trim()) return null;
  const parts = headerStr.split(';');
  const nameVal = parts[0].trim();
  const eqIdx = nameVal.indexOf('=');
  if (eqIdx <= 0) return null;

  const name = nameVal.slice(0, eqIdx).trim();
  const value = nameVal.slice(eqIdx + 1).trim();
  if (!name) return null;

  const host = requestUrl.hostname.toLowerCase();
  let domain = host;
  let path = defaultCookiePath(requestUrl.pathname);
  let secure = false;
  let httpOnly = false;
  let session = true;
  let expires = -1;
  let hasMaxAge = false;
  let deleted = false;

  for (let i = 1; i < parts.length; i++) {
    const rawAttr = parts[i].trim();
    if (!rawAttr) continue;
    const attrEq = rawAttr.indexOf('=');
    const attrName = (attrEq === -1 ? rawAttr : rawAttr.slice(0, attrEq)).trim().toLowerCase();
    const attrVal = attrEq === -1 ? '' : rawAttr.slice(attrEq + 1).trim();

    if (attrName === 'domain') {
      const bare = attrVal.replace(/^\.+/, '').toLowerCase();
      if (!bare) return null;
      if (host !== bare && !host.endsWith('.' + bare)) return null;
      domain = '.' + bare;
    } else if (attrName === 'path') {
      if (attrVal.startsWith('/')) path = attrVal;
    } else if (attrName === 'secure') {
      secure = true;
    } else if (attrName === 'httponly') {
      httpOnly = true;
    } else if (attrName === 'max-age') {
      if (/^-?\d+$/.test(attrVal)) {
        const secs = Number(attrVal);
        hasMaxAge = true;
        if (secs <= 0) {
          deleted = true;
          session = false;
          expires = 0;
        } else {
          session = false;
          expires = Math.floor(nowMs / 1000) + secs;
        }
      }
    } else if (attrName === 'expires' && !hasMaxAge) {
      const parsed = Date.parse(attrVal);
      if (Number.isFinite(parsed)) {
        session = false;
        if (parsed <= nowMs) {
          deleted = true;
          expires = 0;
        } else {
          expires = Math.floor(parsed / 1000);
        }
      }
    }
  }

  return {
    name,
    value,
    domain,
    path,
    secure,
    httpOnly,
    session,
    expires,
    deleted,
  };
}

export function extractSetCookieHeaders(headersObj) {
  if (!headersObj) return [];
  if (typeof headersObj.getSetCookie === 'function') {
    return headersObj.getSetCookie();
  }
  const single = headersObj.get?.('set-cookie');
  return single ? [single] : [];
}

/**
 * Simple in-memory cookie jar implementing the same interface as ProfileSession
 * so unit tests can exercise cookie policy without launching Chrome.
 */
export class InMemoryCookieJar {
  constructor(initialCookies = []) {
    this._cookies = [];
    for (const c of initialCookies) this._upsert(c);
  }

  _upsert(cookie) {
    const idx = this._cookies.findIndex(
      c => c.name === cookie.name && c.domain === cookie.domain && c.path === cookie.path
    );
    if (cookie.deleted) {
      if (idx !== -1) this._cookies.splice(idx, 1);
      return;
    }
    if (idx !== -1) {
      this._cookies[idx] = { ...cookie };
    } else {
      this._cookies.push({ ...cookie });
    }
  }

  async getCookiesForUrl(url, opts = {}) {
    return filterCookiesForUrl(this._cookies, url, opts);
  }

  async applySetCookies(url, setCookieHeaders, nowMs = Date.now()) {
    for (const raw of setCookieHeaders) {
      const parsed = parseSetCookieHeader(raw, url, nowMs);
      if (parsed) this._upsert(parsed);
    }
  }

  getAll() {
    return this._cookies.map(c => ({ ...c }));
  }
}
