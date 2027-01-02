import {
  CHALLENGE_COOKIE_NAMES,
  extractSetCookieHeaders,
  formatCookieHeader,
} from './cookies.mjs';
import { hostMatchesAny, hostMatchesRule } from './manifest.mjs';
import { mappedAddress, mappedHeaders } from './origin-map.mjs';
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

/**
 * The checks of all sites. The page of a passed check stays open until `close()`, or until the user closes it:
 * a site that refuses the simulator although the check was passed gets its requests from there (`needed`).
 */
export class ChallengeCoordinator {
  /**
   * `onWait` hears of every check that waits for the user: `{ siteKey, url, again }`, `again` when its window is already open.
   * While `isBlocked` says so, no check is shown.
   */
  constructor({ onWait = () => {}, isBlocked = () => false } = {}) {
    this._onWait = onWait;
    this._isBlocked = isBlocked;
    this._sites = new Map();
    this._ended = false;
  }

  _state(siteKey) {
    let s = this._sites.get(siteKey);
    if (!s) {
      s = { inflight: null, blockedUntil: 0, page: null };
      this._sites.set(siteKey, s);
    }
    return s;
  }

  /** Whether a site waits for its check. */
  get active() {
    return [...this._sites.values()].some(s => s.inflight);
  }

  /** The open page of a passed check. */
  page(siteKey) {
    return this._sites.get(siteKey)?.page ?? null;
  }

  /** The page that has to send the requests of this site, if there is one. Waits for a check that is under way. */
  async neededPage(siteKey) {
    const st = this._sites.get(siteKey);
    if (!st?.page?.needed) return null;
    await st.inflight;
    return st.page;
  }

  /**
   * Has the check of a site passed and returns its page. Several requests share one check: `after` is the number of passed checks
   * (`page.passes`) the request already knew of when the site refused it.
   */
  async acquire(siteKey, { url, open, after = 0 }) {
    const st = this._state(siteKey);
    if (this._ended) throw new TideFetchError('verification', 'The simulator was closed.');
    if (st.inflight) return st.inflight;
    if (st.page && st.page.passes > after) return st.page;
    if (this._isBlocked()) {
      throw new TideFetchError('verification', `${siteKey} wants a check, which is not shown while a page of tide.openPage is open. Try again when it is closed.`);
    }
    if (Date.now() < st.blockedUntil) {
      throw new TideFetchError('verification', `The verification window of ${siteKey} was closed a moment ago. Try again.`);
    }

    st.inflight = (async () => {
      try {
        this._onWait({ siteKey, url, again: Boolean(st.page) });
        if (st.page) {
          await st.page.check(url);
          st.page.passes++;
        } else {
          this._keep(st, await open({ url, siteKey }));
        }
        return st.page;
      } catch (err) {
        st.blockedUntil = Date.now() + CHALLENGE_COOLDOWN_MS;
        if (err instanceof TideFetchError) throw err;
        throw new TideFetchError('verification', err?.closed
          ? `The verification window of ${siteKey} was closed before the check was passed.`
          : `The verification window of ${siteKey} failed: ${err?.message || err}`);
      } finally {
        st.inflight = null;
      }
    })();
    return st.inflight;
  }

  _keep(st, handle) {
    const page = {
      passes: 1,
      needed: false,
      fetchInPage: request => handle.fetchInPage(request),
      check: url => handle.check(url),
      close: async () => { await handle.close?.(); },
    };
    st.page = page;
    handle.closed?.then(() => {
      if (st.page !== page) return;
      st.page = null;
      st.blockedUntil = Date.now() + CHALLENGE_COOLDOWN_MS;
    });
  }

  async close() {
    this._ended = true;
    const pages = [...this._sites.values()].map(s => s.page).filter(Boolean);
    this._sites.clear();
    await Promise.all(pages.map(page => page.close().catch(() => {})));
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

/** `promise`, or the reason of the abort as soon as there is one. */
function untilAborted(signal, promise) {
  promise.catch(() => {});
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * Whether Cloudflare refused a request without asking for a check. The site itself may have said no, but often it is only the client:
 * some sites refuse the connections of Node and answer the phone.
 */
export function isPlainBlock(status, headers) {
  if (status !== 403 && status !== 503) return false;
  const all = sanitizeResponseHeaders(headers);
  return String(all.server ?? '').toLowerCase().includes('cloudflare') && !all['cf-mitigated'];
}

/**
 * Executes a `tide.fetch` call following every rule in MiniApps/SPEC.md.
 * `testOriginMap` (`--map`, see origin-map.mjs) sends requests to a local server AFTER all spec policy checks have been enforced on
 * the logical URL. `mocked` says that the profile is a temporary one, where `tideapp login` changes nothing. `fetchImpl` sends one request
 * and must not follow redirects. `onPlainBlock` hears of answers as in `isPlainBlock`: `{ host, status }`; the mini app gets them unchanged.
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
  const requestedMethod = method;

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
  const challengeCoordinator = internal.challengeCoordinator ?? new ChallengeCoordinator();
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

  let siteKey = siteKeyForUrl(currentUrl.hostname, allowedHosts);
  /** What this request already did about a check of the site. */
  let sentAgain = false;
  let askedForCheck = false;

  // As in Tide, only the address of a GET request can be opened to show the check.
  const checkUrl = () => requestedMethod === 'GET' ? currentUrl.href : `${currentUrl.origin}/`;

  const refusedMessage = () => internal.mocked
    ? `${currentUrl.hostname} asks for a check for a person: this is what the server of --map answered (${currentUrl.href}).`
    : `${currentUrl.hostname} refused the pass of its verification and asks again (${currentUrl.href}). The pass may have expired, `
    + 'or the site does not accept the simulator. '
    + (headless ? `Pass the check again with: tideapp login "${appDir}" "${checkUrl()}". If that does not help, test with data of your own (tideapp run --map) or` : 'Try again, or test')
    + ' on a phone in dev mode (tideapp push).';

  /** Has the user pass the check, which does not count as time of the request. Once per site: a second refusal is an answer. */
  const askForCheck = async after => {
    if (askedForCheck) throw new TideFetchError('verification', refusedMessage());
    askedForCheck = true;
    pauseTimer();
    try {
      return await challengeCoordinator.acquire(siteKey, { url: checkUrl(), open: openChallenge, after });
    } finally {
      startTimer();
    }
  };

  const reply = (status, address, rawHeaders, rawBytes) => {
    if (isPlainBlock(status, rawHeaders)) internal.onPlainBlock?.({ host: address.hostname, status });
    return {
      status,
      url: address.href,
      headers: sanitizeResponseHeaders(rawHeaders),
      ...(responseType === 'base64' ? { base64: rawBytes.toString('base64') } : { text: rawBytes.toString('utf8') }),
    };
  };

  /** Sends the request from the page in which the user passed the check. */
  const sendFromPage = async page => {
    while (true) {
      const passes = page.passes;
      let sent;
      try {
        sent = await untilAborted(controller.signal, page.fetchInPage({
          url: currentUrl.href,
          method,
          headers: sanitizeRequestHeaders(options?.headers),
          body,
          login: hasLogin && credentials !== 'omit',
          timeoutMs: Math.max(1, remainingMs - (Date.now() - phaseStartedAt)),
        }));
      } catch (err) {
        if (err instanceof TideFetchError) throw err;
        sent = { ok: false, message: err?.message || String(err) };
      }
      if (!sent?.ok) {
        if (sent?.name === 'AbortError') throw new TideFetchError('timeout', `Request timed out after ${timeoutMs} ms.`);
        throw new TideFetchError(
          'verification',
          `The verification of ${currentUrl.hostname} was passed, but the request in the page of Chrome failed (${currentUrl.href}): ${sent?.message || 'no answer'}`
        );
      }
      if (isChallengeResponse(sent.status, sent.headers)) {
        page = await askForCheck(passes);
        continue;
      }

      let finalUrl;
      try {
        finalUrl = new URL(sent.url || currentUrl.href);
      } catch {
        throw new TideFetchError('network', `Invalid URL after in-page fetch: ${sent.url}`);
      }
      validateFetchUrlPolicy(finalUrl, allowedHosts);
      const rawBytes = Buffer.from(sent.base64 || '', 'base64');
      if (rawBytes.length > maxBytes) {
        throw new TideFetchError('too_large', `Response body exceeds ${maxBytes} byte limit.`);
      }
      return reply(sent.status, finalUrl, sent.headers, rawBytes);
    }
  };

  try {
    let redirects = 0;

    while (true) {
      if (challengeCoordinator.page(siteKey)?.needed) {
        pauseTimer();
        const page = await challengeCoordinator.neededPage(siteKey).finally(startTimer);
        if (page) return await sendFromPage(page);
      }

      let sentPass = false;
      const hopHeaders = { ...baseHeaders };
      if (cookieJar) {
        const matched = hasLogin && credentials !== 'omit'
          ? await cookieJar.getCookiesForUrl(currentUrl)
          : await cookieJar.getCookiesForUrl(currentUrl, { onlyNames: CHALLENGE_COOKIE_NAMES });
        if (matched.length > 0) hopHeaders.cookie = formatCookieHeader(matched);
        sentPass = matched.some(cookie => cookie.name === 'cf_clearance');
      }

      const mapped = mappedAddress(testOriginMap, currentUrl);
      if (mapped) Object.assign(hopHeaders, mappedHeaders(currentUrl));

      let res;
      try {
        res = await fetchFn(mapped ?? currentUrl.href, {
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
          throw new TideFetchError('verification', sentPass || internal.mocked
            ? refusedMessage()
            : `${currentUrl.hostname} wants to check that a person is there, and the check has not been passed yet. Run: tideapp login "${appDir}" "${checkUrl()}"`);
        }

        const open = challengeCoordinator.page(siteKey);
        if (!sentAgain) {
          sentAgain = true;
          if (!open) await askForCheck(0);
          // The pass is in the profile now, and may be all the site wants.
          if (!open || !sentPass) continue;
        }
        if (!open) {
          throw new TideFetchError('verification', `The verification window of ${siteKey} was closed. Try again.`);
        }
        open.needed = true;
        continue;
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
          const nextKey = siteKeyForUrl(nextUrl.hostname, allowedHosts);
          if (nextKey !== siteKey) {
            siteKey = nextKey;
            sentAgain = false;
            askedForCheck = false;
          }
          continue;
        }
      }

      const rawBytes = await readLimitedBody(res, maxBytes, controller.signal);
      return reply(res.status, currentUrl, res.headers, rawBytes);
    }
  } finally {
    clearTimeout(timer);
    if (!internal.challengeCoordinator) await challengeCoordinator.close();
  }
}
