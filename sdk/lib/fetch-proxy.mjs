import {
  CHALLENGE_COOKIE_NAMES,
  extractSetCookieHeaders,
  formatCookieHeader,
} from './cookies.mjs';
import { hostMatchesAny, hostMatchesRule } from './manifest.mjs';
import { isChallengeResponse } from './profile.mjs';

export const FETCH_MAX_BYTES = 8 * 1024 * 1024;
export const FETCH_MAX_REQUEST_BYTES = 1024 * 1024;
export const FETCH_DEFAULT_TIMEOUT_MS = 45_000;
export const FETCH_MAX_TIMEOUT_MS = 120_000;
export const FETCH_MAX_REDIRECTS = 10;
export const CHALLENGE_COOLDOWN_MS = 3_000;

export const IPHONE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';

const ALLOWED_METHODS = new Set(['GET', 'POST', 'HEAD', 'PUT', 'PATCH', 'DELETE']);
const ALLOWED_HEADERS = new Set([
  'accept',
  'accept-language',
  'content-type',
  'cache-control',
  'if-modified-since',
  'if-none-match',
  'x-requested-with',
]);

export class TideFetchError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TideFetchError';
    this.code = code;
  }
}

export function validateFetchUrlPolicy(parsedUrl, allowedHosts) {
  if (parsedUrl.protocol !== 'https:') {
    throw new TideFetchError('denied', `Only HTTPS URLs are allowed (got ${parsedUrl.protocol}).`);
  }
  if (parsedUrl.port !== '' && parsedUrl.port !== '443') {
    throw new TideFetchError('denied', `Only HTTPS on port 443 is allowed (got port ${parsedUrl.port}).`);
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new TideFetchError('bad_request', 'URL credentials are not allowed.');
  }
  if (!hostMatchesAny(parsedUrl.hostname, allowedHosts)) {
    throw new TideFetchError('denied', `Host "${parsedUrl.hostname}" is not declared in manifest.hosts.`);
  }
}

export function sanitizeRequestHeaders(rawHeaders) {
  const out = {};
  if (!rawHeaders || typeof rawHeaders !== 'object') return out;
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (typeof k !== 'string' || typeof v !== 'string') continue;
    const lower = k.toLowerCase();
    if (!ALLOWED_HEADERS.has(lower)) continue;
    if (/[\r\n]/.test(v) || Buffer.byteLength(v, 'utf8') > 4096) continue;
    out[lower] = v;
  }
  return out;
}

export function sanitizeResponseHeaders(headersObj) {
  const out = {};
  const entries = typeof headersObj?.entries === 'function'
    ? headersObj.entries()
    : Object.entries(headersObj || {});
  for (const [k, v] of entries) {
    const lower = String(k).toLowerCase();
    if (lower === 'set-cookie' || lower === 'set-cookie2') continue;
    out[lower] = v;
  }
  return out;
}

function siteKeyForUrl(hostname, allowedHosts) {
  const lower = hostname.toLowerCase();
  let best = '';
  for (const rule of allowedHosts) {
    if (hostMatchesRule(lower, rule) && rule.length > best.length) {
      best = rule.toLowerCase();
    }
  }
  return best || lower;
}

export class ChallengeCoordinator {
  constructor() {
    this._sites = new Map();
  }

  _state(siteKey) {
    let s = this._sites.get(siteKey);
    if (!s) {
      s = { inflight: null, blockedUntil: 0, now: Date.now };
      this._sites.set(siteKey, s);
    }
    return s;
  }

  /** Whether a page of a site's check is open. */
  get active() {
    return [...this._sites.values()].some(s => s.inflight);
  }

  async acquire(siteKey, opener, nowMs = Date.now()) {
    const st = this._state(siteKey);
    if (nowMs < st.blockedUntil) {
      throw new TideFetchError('verification', `Site verification for ${siteKey} was recently cancelled.`);
    }

    if (!st.inflight) {
      let refCount = 0;
      let closed = false;
      const job = (async () => {
        try {
          const handle = await opener();
          return {
            fetchInPage: req => handle.fetchInPage(req),
            retain() { refCount++; },
            async release() {
              refCount = Math.max(0, refCount - 1);
              if (refCount === 0 && !closed) {
                closed = true;
                await handle.close?.().catch(() => {});
              }
            },
          };
        } catch (err) {
          st.blockedUntil = Date.now() + CHALLENGE_COOLDOWN_MS;
          if (err instanceof TideFetchError) throw err;
          throw new TideFetchError('verification', err?.message || `Verification failed for ${siteKey}.`);
        } finally {
          st.inflight = null;
        }
      })();
      st.inflight = job;
    }

    const leased = await st.inflight;
    leased.retain();
    return leased;
  }
}

async function readLimitedBody(response, maxBytes, signal) {
  const cl = response.headers.get('content-length');
  if (cl !== null) {
    const len = Number(cl);
    if (Number.isFinite(len) && len > maxBytes) {
      await response.body?.cancel?.().catch(() => {});
      throw new TideFetchError('too_large', `Response Content-Length (${len}) exceeds ${maxBytes} bytes.`);
    }
  }
  if (!response.body) return Buffer.alloc(0);

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw signal.reason || new TideFetchError('timeout', 'Request timed out.');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new TideFetchError('too_large', `Response body exceeds ${maxBytes} byte limit.`);
        }
        chunks.push(Buffer.from(value));
      }
    }
  } catch (err) {
    if (err instanceof TideFetchError) throw err;
    if (signal?.aborted || err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      throw new TideFetchError('timeout', 'Request timed out.');
    }
    throw new TideFetchError('network', err?.message || 'Network error while reading response.');
  }

  return Buffer.concat(chunks, total);
}

/**
 * Executes a `tide.fetch` call following every rule in MiniApps/SPEC.md.
 * `testOriginMap` is strictly for offline unit tests to route declared https:// hosts to local http://127.0.0.1:<port> servers
 * AFTER all spec policy checks have been enforced on the logical URL.
 */
export async function executeTideFetch(options, manifest, internal = {}) {
  const allowedHosts = Array.isArray(manifest?.hosts) ? manifest.hosts : [];
  const capabilities = Array.isArray(manifest?.capabilities) ? manifest.capabilities : [];
  const hasLogin = capabilities.includes('login');

  let currentUrl;
  try {
    currentUrl = new URL(options?.url);
  } catch {
    throw new TideFetchError('bad_request', `Invalid URL: ${String(options?.url)}`);
  }
  validateFetchUrlPolicy(currentUrl, allowedHosts);

  let method = (options?.method ?? 'GET');
  if (typeof method !== 'string') {
    throw new TideFetchError('bad_request', 'Request method must be a string.');
  }
  method = method.toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    throw new TideFetchError('bad_request', `Unsupported HTTP method: ${method}`);
  }

  let body = options?.body;
  if (body !== undefined && body !== null) {
    if (typeof body !== 'string') {
      throw new TideFetchError('bad_request', 'Request body must be a string.');
    }
    if (Buffer.byteLength(body, 'utf8') > FETCH_MAX_REQUEST_BYTES) {
      throw new TideFetchError('too_large', `Request body exceeds ${FETCH_MAX_REQUEST_BYTES} bytes.`);
    }
    if (method === 'GET' || method === 'HEAD') {
      body = undefined;
    }
  } else {
    body = undefined;
  }

  const responseType = options?.responseType;
  if (responseType !== undefined && responseType !== null && responseType !== 'text' && responseType !== 'base64') {
    throw new TideFetchError('bad_request', `Unsupported responseType: ${String(responseType)}`);
  }

  let credentials = 'include';
  if (options?.credentials !== undefined && options?.credentials !== null) {
    if (options.credentials !== 'include' && options.credentials !== 'omit') {
      throw new TideFetchError('bad_request', `Unsupported credentials: ${String(options.credentials)}`);
    }
    credentials = options.credentials;
  }

  let timeoutMs = FETCH_DEFAULT_TIMEOUT_MS;
  if (options?.timeout !== undefined && options?.timeout !== null) {
    const parsedTimeout = Number(options.timeout);
    if (!Number.isFinite(parsedTimeout) || parsedTimeout <= 0) {
      throw new TideFetchError('bad_request', 'timeout must be a positive number of milliseconds.');
    }
    timeoutMs = Math.min(FETCH_MAX_TIMEOUT_MS, parsedTimeout);
  }

  const baseHeaders = sanitizeRequestHeaders(options?.headers);
  baseHeaders['user-agent'] = internal.userAgent ?? IPHONE_SAFARI_UA;

  const fetchFn = internal.fetchImpl ?? globalThis.fetch;
  const maxBytes = internal.maxBytes ?? FETCH_MAX_BYTES;
  const testOriginMap = internal.testOriginMap;
  const cookieJar = internal.cookieJar;
  const challengeCoordinator = internal.challengeCoordinator;
  const openChallenge = internal.openChallenge;
  const headless = Boolean(internal.headless);
  const appDir = internal.appDir || '.';

  let remainingMs = timeoutMs;
  let controller = new AbortController();
  let timer = null;
  let phaseStartedAt = Date.now();

  const startTimer = () => {
    clearTimeout(timer);
    phaseStartedAt = Date.now();
    const budget = Math.max(1, remainingMs);
    timer = setTimeout(() => {
      controller.abort(new TideFetchError('timeout', `Request timed out after ${timeoutMs} ms.`));
    }, budget);
  };

  const pauseTimer = () => {
    clearTimeout(timer);
    timer = null;
    remainingMs = Math.max(1, remainingMs - (Date.now() - phaseStartedAt));
  };

  startTimer();

  let activeChallenge = null;
  let challengedOnce = false;

  try {
    let redirects = 0;

    while (true) {
      const hopHeaders = { ...baseHeaders };
      if (cookieJar) {
        if (hasLogin && credentials !== 'omit') {
          const matched = await cookieJar.getCookiesForUrl(currentUrl);
          if (matched.length > 0) hopHeaders.cookie = formatCookieHeader(matched);
        } else {
          const matched = await cookieJar.getCookiesForUrl(currentUrl, { onlyNames: CHALLENGE_COOKIE_NAMES });
          if (matched.length > 0) hopHeaders.cookie = formatCookieHeader(matched);
        }
      }

      const transportUrl = testOriginMap?.[currentUrl.hostname]
        ? new URL(currentUrl.pathname + currentUrl.search, testOriginMap[currentUrl.hostname]).href
        : currentUrl.href;

      let res;
      try {
        res = await fetchFn(transportUrl, {
          method,
          headers: hopHeaders,
          body: method === 'GET' || method === 'HEAD' ? undefined : body,
          redirect: 'manual',
          credentials: 'omit',
          signal: controller.signal,
        });
      } catch (err) {
        if (err instanceof TideFetchError) throw err;
        if (controller.signal.aborted || err?.name === 'AbortError' || err?.name === 'TimeoutError') {
          throw new TideFetchError('timeout', `Request timed out after ${timeoutMs} ms.`);
        }
        throw new TideFetchError('network', err?.cause?.message || err?.message || 'Network request failed.');
      }

      if (cookieJar && hasLogin && credentials !== 'omit') {
        const setCookies = extractSetCookieHeaders(res.headers);
        if (setCookies.length > 0) {
          await cookieJar.applySetCookies(currentUrl, setCookies);
        }
      }

      if (isChallengeResponse(res.status, res.headers)) {
        await res.body?.cancel?.().catch(() => {});

        if (headless || !openChallenge) {
          throw new TideFetchError(
            'verification',
            `Site verification required for ${currentUrl.href}. Run: tideapp login "${appDir}" "${currentUrl.href}"`
          );
        }

        if (!challengedOnce) {
          challengedOnce = true;
          pauseTimer();
          const siteKey = siteKeyForUrl(currentUrl.hostname, allowedHosts);
          const coordinator = challengeCoordinator || new ChallengeCoordinator();
          activeChallenge = await coordinator.acquire(siteKey, () => openChallenge({ url: currentUrl.href, siteKey }));
          // Reset controller if needed (cannot abort already-aborted) and resume remaining timeout
          startTimer();
          continue;
        }

        // Plain retry after passing verification is still challenged: run fetch inside the verified Chrome page
        if (activeChallenge?.fetchInPage) {
          const inPageHeaders = sanitizeRequestHeaders(options?.headers);
          const pageRes = await activeChallenge.fetchInPage({
            url: currentUrl.href,
            method,
            headers: inPageHeaders,
            body: method === 'GET' || method === 'HEAD' ? undefined : body,
            login: hasLogin && credentials !== 'omit',
            timeoutMs: Math.max(1000, remainingMs),
          });
          if (!pageRes || !pageRes.ok || isChallengeResponse(pageRes.status, pageRes.headers)) {
            throw new TideFetchError('verification', `Site verification failed for ${currentUrl.href}.`);
          }
          let finalUrl;
          try {
            finalUrl = new URL(pageRes.url || currentUrl.href);
          } catch {
            throw new TideFetchError('network', `Invalid URL after in-page fetch: ${pageRes.url}`);
          }
          validateFetchUrlPolicy(finalUrl, allowedHosts);

          const rawBytes = Buffer.from(pageRes.base64 || '', 'base64');
          if (rawBytes.length > maxBytes) {
            throw new TideFetchError('too_large', `Response body exceeds ${maxBytes} byte limit.`);
          }
          const headers = sanitizeResponseHeaders(pageRes.headers);
          if (responseType === 'base64') {
            return { status: pageRes.status, url: finalUrl.href, headers, base64: rawBytes.toString('base64') };
          }
          return { status: pageRes.status, url: finalUrl.href, headers, text: rawBytes.toString('utf8') };
        }

        throw new TideFetchError('verification', `Site verification required for ${currentUrl.href}.`);
      }

      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get('location');
        await res.body?.cancel?.().catch(() => {});
        if (location) {
          redirects++;
          if (redirects > FETCH_MAX_REDIRECTS) {
            throw new TideFetchError('limit', 'Too many redirects.');
          }
          let nextUrl;
          try {
            nextUrl = new URL(location, currentUrl);
          } catch {
            throw new TideFetchError('network', `Invalid redirect location: ${location}`);
          }
          // Re-check policy at every redirect hop
          validateFetchUrlPolicy(nextUrl, allowedHosts);
          if (res.status === 303 && method !== 'HEAD') {
            method = 'GET';
            body = undefined;
          } else if ((res.status === 301 || res.status === 302) && method === 'POST') {
            method = 'GET';
            body = undefined;
          }
          currentUrl = nextUrl;
          continue;
        }
      }

      const rawBytes = await readLimitedBody(res, maxBytes, controller.signal);
      const headers = sanitizeResponseHeaders(res.headers);
      if (responseType === 'base64') {
        return {
          status: res.status,
          url: currentUrl.href,
          headers,
          base64: rawBytes.toString('base64'),
        };
      }
      return {
        status: res.status,
        url: currentUrl.href,
        headers,
        text: rawBytes.toString('utf8'),
      };
    }
  } finally {
    clearTimeout(timer);
    if (activeChallenge) {
      await activeChallenge.release().catch(() => {});
    }
  }
}
