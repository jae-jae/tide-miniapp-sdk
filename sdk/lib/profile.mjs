import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connectToChrome, launchHeadlessChrome, launchVisibleChrome } from './chrome.mjs';
import {
  CHALLENGE_COOKIE_NAMES,
  extractSetCookieHeaders,
  filterCookiesForUrl,
  formatCookieHeader,
  parseSetCookieHeader,
} from './cookies.mjs';

export function resolveProfileDir(override) {
  const raw = override || process.env.TIDEAPP_PROFILE;
  if (raw && String(raw).trim()) {
    return path.resolve(String(raw).trim());
  }
  return path.join(os.homedir(), '.tideapp', 'chrome');
}

export function ensureProfileDir(profileDir) {
  const parent = path.dirname(profileDir);
  if (path.basename(parent) === '.tideapp' && !fs.existsSync(parent)) {
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      try { fs.chmodSync(parent, 0o700); } catch {}
    }
  }
  if (!fs.existsSync(profileDir)) {
    fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  }
  if (process.platform !== 'win32') {
    fs.chmodSync(profileDir, 0o700);
  }
  return profileDir;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Inspects Chrome's SingletonLock in `profileDir`.
 * Removes stale lock files left behind by crashed processes; returns 'alive' | 'stale_cleared' | 'none'.
 */
export function inspectAndCleanLock(profileDir) {
  const lockPath = path.join(profileDir, 'SingletonLock');
  let target;
  try {
    target = fs.readlinkSync(lockPath);
  } catch {
    if (!fs.existsSync(lockPath)) return 'none';
    return 'alive';
  }
  const m = String(target).match(/-(\d+)$/);
  if (!m) return 'alive';
  const pid = Number(m[1]);
  if (isPidAlive(pid)) return 'alive';

  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'DevToolsActivePort']) {
    try { fs.rmSync(path.join(profileDir, name), { force: true }); } catch {}
  }
  return 'stale_cleared';
}

export function readDevToolsWsUrl(profileDir) {
  const portFile = path.join(profileDir, 'DevToolsActivePort');
  try {
    const lines = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
    if (lines.length >= 2 && /^\d+$/.test(lines[0].trim()) && lines[1].trim().startsWith('/')) {
      return `ws://127.0.0.1:${lines[0].trim()}${lines[1].trim()}`;
    }
  } catch {}
  return null;
}

export function isChallengeResponse(status, headers) {
  if (status !== 403 && status !== 503) return false;
  let val = '';
  if (headers && typeof headers.get === 'function') {
    val = headers.get('cf-mitigated') || '';
  } else if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === 'cf-mitigated') {
        val = String(v || '');
        break;
      }
    }
  }
  return val.toLowerCase().split(',').map(s => s.trim()).includes('challenge');
}

async function installTestOriginBridge(client, sessionId, testOriginMap, browserContextId) {
  if (!testOriginMap || Object.keys(testOriginMap).length === 0) return () => {};
  await client.send('Fetch.enable', {
    patterns: [{ urlPattern: '*', requestStage: 'Request' }],
  }, sessionId);

  return client.on('Fetch.requestPaused', async (params, evtSessionId) => {
    if (evtSessionId !== sessionId) return;
    const reqUrl = params.request?.url;
    let parsed;
    try {
      parsed = new URL(reqUrl);
    } catch {
      await client.send('Fetch.continueRequest', { requestId: params.requestId }, sessionId).catch(() => {});
      return;
    }

    const mappedOrigin = testOriginMap[parsed.hostname];
    if (!mappedOrigin) {
      await client.send('Fetch.continueRequest', { requestId: params.requestId }, sessionId).catch(() => {});
      return;
    }

    try {
      const targetUrl = new URL(parsed.pathname + parsed.search, mappedOrigin).href;
      const reqHeaders = { ...(params.request.headers || {}) };
      delete reqHeaders.Host;
      delete reqHeaders.host;

      const { cookies } = await client.send('Storage.getCookies', { browserContextId }, undefined).catch(() => ({ cookies: [] }));
      const matching = filterCookiesForUrl(cookies || [], parsed);
      if (matching.length > 0) {
        reqHeaders.Cookie = formatCookieHeader(matching);
      }

      const method = params.request.method || 'GET';
      const body = params.request.postData && method !== 'GET' && method !== 'HEAD'
        ? params.request.postData
        : undefined;

      const res = await fetch(targetUrl, {
        method,
        headers: reqHeaders,
        body,
        redirect: 'manual',
      });
      const buf = Buffer.from(await res.arrayBuffer());
      const responseHeaders = [];
      for (const sc of extractSetCookieHeaders(res.headers)) {
        responseHeaders.push({ name: 'Set-Cookie', value: sc });
      }
      for (const [k, v] of res.headers.entries()) {
        if (k.toLowerCase() === 'set-cookie') continue;
        if (k.toLowerCase() === 'content-encoding' || k.toLowerCase() === 'transfer-encoding') continue;
        responseHeaders.push({ name: k, value: v });
      }
      await client.send('Fetch.fulfillRequest', {
        requestId: params.requestId,
        responseCode: res.status,
        responseHeaders,
        body: buf.toString('base64'),
      }, sessionId).catch(() => {});
    } catch {
      await client.send('Fetch.failRequest', {
        requestId: params.requestId,
        errorReason: 'Failed',
      }, sessionId).catch(() => {});
    }
  });
}

const BLANK_PAGES = new Set(['', 'about:blank', 'chrome://newtab/', 'chrome://new-tab-page/', 'edge://newtab/']);

async function pagesOf(client) {
  const { targetInfos } = await client.send('Target.getTargets', {}, undefined, { timeoutMs: 3000 }).catch(() => ({ targetInfos: [] }));
  return (targetInfos || []).filter(t => t.type === 'page');
}

const windowClosed = () => Object.assign(new Error('The verification window was closed.'), { closed: true });

/** One tab the SDK opened. `closed` resolves as soon as it is gone, whoever closed it; `close()` when Chrome has cleaned up too. */
class Tab {
  constructor(client, targetId, onGone) {
    this.client = client;
    this.targetId = targetId;
    this.sessionId = null;
    this.isClosed = false;
    this._onGone = onGone;
    this._ending = null;
    this._unsubs = [];
    this.closed = new Promise(resolve => { this._resolveClosed = resolve; });

    // Both events, as one alone has been missing: the first needs `Target.setDiscoverTargets`, the second an attached session.
    this._listen(client.on('Target.targetDestroyed', params => {
      if (params.targetId === targetId) this._end(false);
    }));
    this._listen(client.on('Target.detachedFromTarget', params => {
      if (this.sessionId && params.sessionId === this.sessionId) this._end(false);
    }));
    const onSocketClosed = () => this._end(false);
    client.ws?.addEventListener('close', onSocketClosed, { once: true });
    this._listen(() => client.ws?.removeEventListener('close', onSocketClosed));
  }

  _listen(unsubscribe) {
    if (this.isClosed) unsubscribe();
    else this._unsubs.push(unsubscribe);
  }

  /** Listens to the events of this tab only: others may be open in the same Chrome. Returns how to stop. */
  on(event, handler) {
    const off = this.client.on(event, (params, from) => {
      if (from === this.sessionId) handler(params);
    });
    this._listen(off);
    return off;
  }

  /** Fails at once when the tab is closed: Chrome may leave the command without an answer. */
  send(method, params = {}, options) {
    if (this.isClosed) return Promise.reject(windowClosed());
    return Promise.race([
      this.client.send(method, params, this.sessionId, options),
      this.closed.then(() => { throw windowClosed(); }),
    ]);
  }

  close() {
    return this._end(true);
  }

  _end(stillOpen) {
    this._ending ??= (async () => {
      this.isClosed = true;
      for (const off of this._unsubs) {
        try { off(); } catch {}
      }
      this._resolveClosed();
      // The windows it opened (a login with another account, say) have no use without it.
      const popups = (await pagesOf(this.client)).filter(t => t.openerId === this.targetId).map(t => t.targetId);
      for (const targetId of stillOpen ? [this.targetId, ...popups] : popups) {
        await this.client.send('Target.closeTarget', { targetId }, undefined, { timeoutMs: 4000 }).catch(() => {});
      }
      await this._onGone(this);
    })();
    return this._ending;
  }
}

/**
 * Sends requests from the home page of their site. The page a check ended on is no place for that: for an empty 404, for example,
 * Chrome shows a page of its own, which may not send anything.
 */
class RequestPage {
  constructor(tab) {
    this.tab = tab;
    this._turn = Promise.resolve();
    this._running = new Set();
    this._home = null;
  }

  _queue(job) {
    const turn = this._turn.then(job);
    this._turn = turn.catch(() => {});
    return turn;
  }

  /** Runs `job` when nothing else uses the page. */
  alone(job) {
    return this._queue(async () => {
      await Promise.allSettled(this._running);
      return job();
    });
  }

  /** Requests to one site run side by side; going to another one waits for them. */
  async fetch(request) {
    const deadline = Date.now() + request.timeoutMs;
    const { answer } = await this._queue(async () => {
      if (!await this.isHome(request.url)) {
        await Promise.allSettled(this._running);
        await this.goHome(request);
      }
      const answer = fetchFromPage(this.tab, { ...request, timeoutMs: Math.max(1, deadline - Date.now()) });
      this._running.add(answer);
      answer.catch(() => {}).then(() => this._running.delete(answer));
      return { answer };
    });
    return answer;
  }

  async isHome(url) {
    const { origin } = new URL(url);
    return this._home === origin && await this._isAt(origin);
  }

  async _isAt(origin) {
    const res = await this.tab.send('Runtime.evaluate', { expression: 'location.origin', returnByValue: true });
    return res.result?.value === origin;
  }

  async goHome({ url, method = 'GET' }) {
    const { origin } = new URL(url);
    this._home = null;
    // A home page that leads to another host cannot send the request. The requested page itself is the next best.
    for (const address of method === 'GET' ? [`${origin}/`, url] : [`${origin}/`]) {
      let off = () => {};
      const loaded = new Promise(resolve => { off = this.tab.on('Page.domContentEventFired', resolve); });
      let timer;
      await this.tab.send('Page.navigate', { url: address });
      await Promise.race([loaded, this.tab.closed, new Promise(r => { timer = setTimeout(r, 15_000); })]);
      clearTimeout(timer);
      off();
      if (await this._isAt(origin)) {
        this._home = origin;
        return;
      }
    }
  }

  /** Goes to `url` and waits until the site answers with something else than a check. */
  check(url) {
    return this.alone(async () => {
      this._home = null;
      const { frameTree } = await this.tab.send('Page.getFrameTree');
      const mainFrameId = frameTree?.frame?.id;
      let off = () => {};
      const passed = new Promise(resolve => {
        off = this.tab.on('Network.responseReceived', params => {
          if (params.type !== 'Document' || (mainFrameId && params.frameId !== mainFrameId)) return;
          const status = params.response?.status;
          if (typeof status !== 'number' || (status >= 300 && status < 400)) return;
          if (!isChallengeResponse(status, params.response?.headers)) resolve();
        });
      });
      try {
        await this.tab.send('Page.navigate', { url });
        await Promise.race([passed, this.tab.closed.then(() => { throw windowClosed(); })]);
        // Allow document load & cookie commit to settle briefly
        await new Promise(r => setTimeout(r, 150));
      } finally {
        off();
      }
    });
  }
}

/** Runs one request inside a page of the site. Cookies go to that site only, also after a redirect. */
async function fetchFromPage(tab, { url, method = 'GET', headers = {}, body, timeoutMs = 45_000 }) {
  const expr = `(async () => {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), ${JSON.stringify(timeoutMs)});
    try {
      const res = await fetch(${JSON.stringify(url)}, {
        method: ${JSON.stringify(method)},
        headers: ${JSON.stringify(headers)},
        ${body !== undefined ? `body: ${JSON.stringify(body)},` : ''}
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      const buf = new Uint8Array(await res.arrayBuffer());
      let bin = '';
      const chunk = 0x8000;
      for (let i = 0; i < buf.length; i += chunk) {
        bin += String.fromCharCode(...buf.subarray(i, i + chunk));
      }
      const hdrs = {};
      res.headers.forEach((v, k) => { hdrs[k.toLowerCase()] = v; });
      return { ok: true, status: res.status, url: res.url, headers: hdrs, base64: btoa(bin) };
    } catch (err) {
      return { ok: false, name: err?.name || '', message: err?.message || String(err) };
    } finally {
      clearTimeout(t);
    }
  })()`;
  const evalRes = await tab.send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
  }, { timeoutMs: timeoutMs + 5000 });
  if (evalRes.exceptionDetails) {
    throw new Error(evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text || 'In-page fetch failed');
  }
  return evalRes.result?.value;
}

/**
 * The same rule as in Tide: same site, and the path (or, if `until` has a query, the query) starts with that of `until`.
 * Only the site's name means its home page, or being sent to the login page would already count.
 */
export function hasArrived(address, until) {
  const at = new URL(address);
  const goal = new URL(until);
  if (at.origin !== goal.origin) return false;
  return goal.search
    ? at.pathname === goal.pathname && at.search.startsWith(goal.search)
    : goal.pathname === '/' ? at.pathname === '/' : at.pathname.startsWith(goal.pathname);
}

export class ProfileSession {
  constructor({ profileDir, testOriginMap = null, chromeFactory = null } = {}) {
    this.profileDir = resolveProfileDir(profileDir);
    this.testOriginMap = testOriginMap;
    this._chromeFactory = chromeFactory;
    this._client = null;
    this._isVisible = false;
    this._turn = Promise.resolve();
    this._tabs = new Set();
    this._opening = 0;
    this._ended = false;
    this._touched = false;
  }

  _hasPersistedCookies() {
    return fs.existsSync(path.join(this.profileDir, 'Default', 'Cookies'));
  }

  /** Starting and closing Chrome one after the other: two of them cannot share a profile. */
  _inTurn(job) {
    const turn = this._turn.then(job);
    this._turn = turn.catch(() => {});
    return turn;
  }

  _isOpen(client) {
    return Boolean(client) && !client._closed && client.ws?.readyState === WebSocket.OPEN;
  }

  _ensureClient({ visible = false } = {}) {
    return this._inTurn(async () => {
      if (this._ended) throw new Error('The simulator was closed.');
      if (this._isOpen(this._client) && (!visible || this._isVisible)) return this._client;
      await this._dropClient();
      const client = await this._connect(visible);
      this._client = client;
      // Without this Chrome does not tell when a tab is closed.
      await client.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
      client.on('Target.targetDestroyed', () => this._quitIfIdle(client));
      return client;
    });
  }

  async _dropClient() {
    const client = this._client;
    this._client = null;
    this._isVisible = false;
    await client?.close().catch(() => {});
  }

  async _connect(visible) {
    ensureProfileDir(this.profileDir);
    const lockState = inspectAndCleanLock(this.profileDir);
    this._isVisible = visible;

    if (this._chromeFactory) return this._chromeFactory({ profileDir: this.profileDir, visible });

    if (lockState === 'alive') {
      const wsUrl = readDevToolsWsUrl(this.profileDir);
      if (wsUrl) {
        try {
          const existing = await connectToChrome(wsUrl, { userDataDir: this.profileDir, timeoutMs: 3000 });
          await existing.send('Browser.getVersion', {}, undefined, { timeoutMs: 3000 });
          this._isVisible = true;
          return existing;
        } catch {}
      }
      throw new Error(`Another Chrome instance is already using profile ${this.profileDir}. Close that window and try again.`);
    }

    return visible
      ? launchVisibleChrome({ userDataDir: this.profileDir, windowSize: '460,840' })
      : launchHeadlessChrome({ userDataDir: this.profileDir });
  }

  /** On a Mac, Chrome goes on without windows. One that the SDK started ends with its last tab; the blank one of the start does not count. */
  async _quitIfIdle(client) {
    const isIdle = () => client === this._client && client.ownsProcess && this._isVisible && this._tabs.size === 0 && this._opening === 0;
    if (!isIdle()) return;
    if ((await pagesOf(client)).some(t => !BLANK_PAGES.has(t.url) && !t.url.startsWith('devtools://'))) return;
    await this._inTurn(async () => {
      if (isIdle()) await this._dropClient();
    });
  }

  /** Asks Chrome, once more if the window it ran in was closed in the meantime. */
  async _ask(method, params) {
    const client = await this._ensureClient();
    try {
      return await client.send(method, params);
    } catch (err) {
      if (this._isOpen(client)) throw err;
      return (await this._ensureClient()).send(method, params);
    }
  }

  async _openTab({ network = false } = {}) {
    this._touched = true;
    this._opening++;
    let tab;
    try {
      const client = await this._ensureClient({ visible: true });
      const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
      tab = await this._attachTab(client, targetId, { network });
    } finally {
      this._opening--;
      if (!tab && this._client) this._quitIfIdle(this._client);
    }
    return tab;
  }

  async _attachTab(client, targetId, { network = false, browserContextId } = {}) {
    const tab = new Tab(client, targetId, async gone => {
      this._tabs.delete(gone);
      await this._quitIfIdle(client);
    });
    this._tabs.add(tab);
    try {
      const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
      tab.sessionId = sessionId;
      await tab.send('Page.enable');
      if (network) await tab.send('Network.enable');
      tab._listen(await installTestOriginBridge(client, sessionId, this.testOriginMap, browserContextId));
      return tab;
    } catch (err) {
      const wasClosed = tab.isClosed;
      tab.close();
      throw wasClosed ? windowClosed() : err;
    }
  }

  async getCookiesForUrl(url, { onlyNames = null } = {}) {
    if (
      !this._client &&
      !this._touched &&
      !this._hasPersistedCookies() &&
      inspectAndCleanLock(this.profileDir) !== 'alive'
    ) {
      return [];
    }
    const { cookies } = await this._ask('Storage.getCookies');
    return filterCookiesForUrl(cookies || [], url, { onlyNames });
  }

  async applySetCookies(url, setCookieHeaders) {
    if (!Array.isArray(setCookieHeaders) || setCookieHeaders.length === 0) return;
    const cdpCookies = [];
    for (const raw of setCookieHeaders) {
      const parsed = parseSetCookieHeader(raw, url);
      if (!parsed) continue;
      const cookie = {
        name: parsed.name,
        value: parsed.value,
        domain: parsed.domain,
        path: parsed.path,
        secure: parsed.secure,
        httpOnly: parsed.httpOnly,
      };
      if (parsed.deleted) {
        cookie.expires = 1;
      } else if (!parsed.session && parsed.expires > 0) {
        cookie.expires = parsed.expires;
      }
      cdpCookies.push(cookie);
    }
    if (cdpCookies.length === 0) return;
    this._touched = true;
    await this._ask('Storage.setCookies', { cookies: cdpCookies });
  }

  /**
   * Opens a visible Chrome tab/window at `url` for `tide.login` or `tideapp login`.
   * Returns `{ promise, complete, cancel }` where `promise` resolves to boolean.
   */
  async startLoginWindow({ url, until = null, initialNavigation = true } = {}) {
    const tab = await this._openTab();
    let settled = false;
    let resolveOuter;
    const promise = new Promise(r => { resolveOuter = r; });

    const cleanupAndFinish = async result => {
      if (settled) return;
      settled = true;
      await tab.close();
      resolveOuter(Boolean(result));
    };
    tab.closed.then(() => cleanupAndFinish(false));

    // The page that was opened does not count, even when `until` covers it too (the home page of a site, say).
    // Coming back to it later does.
    let opening = true;
    const checkUntil = async address => {
      if (!until || settled || typeof address !== 'string' || !/^https?:/.test(address)) return;
      const isOpened = opening && new URL(address).href === new URL(url).href;
      opening = false;
      if (isOpened || !hasArrived(address, until)) return;
      // Give Chrome a short moment to commit cookies from the final navigation
      await new Promise(r => setTimeout(r, 150));
      await cleanupAndFinish(true);
    };

    tab.on('Page.frameNavigated', params => {
      if (!params.frame?.parentId) checkUntil(params.frame?.url);
    });
    tab.on('Page.navigatedWithinDocument', params => checkUntil(params.url));

    if (initialNavigation) {
      await tab.send('Page.navigate', { url }).catch(async err => {
        if (tab.isClosed) return;
        await tab.close();
        throw err;
      });
    }

    return {
      promise,
      complete: () => cleanupAndFinish(true),
      cancel: () => cleanupAndFinish(false),
    };
  }

  /**
   * Opens a visible Chrome tab/window at `url` for a `cf-mitigated: challenge` response.
   * Resolves once the site lets the user in, rejects if the user closes the window before.
   * It stays open until `close()`, or until the user closes it (`closed`): `fetchInPage` sends requests from it, `check` shows it again
   * when the site asks once more.
   */
  async openChallengeWindow({ url } = {}) {
    const tab = await this._openTab({ network: true });
    const page = new RequestPage(tab);
    try {
      await page.check(url);
    } catch (err) {
      await tab.close();
      throw err;
    }

    let withoutLogin = null;
    const forget = () => { withoutLogin = null; };
    const sendWithoutLogin = async request => {
      withoutLogin ??= this._openPageWithoutLogin(tab).then(opened => {
        opened.tab.closed.then(forget);
        return opened;
      }, err => {
        forget();
        throw err;
      });
      return this._fetchWithoutLogin(await withoutLogin, request);
    };

    return {
      closed: tab.closed,
      // The page has the login of the profile, so a request without login is sent from one that only has the check's cookies.
      fetchInPage: ({ login = false, timeoutMs = 45_000, ...request }) => login
        ? page.fetch({ ...request, timeoutMs })
        : sendWithoutLogin({ ...request, timeoutMs }),
      check: async address => {
        await tab.send('Page.bringToFront').catch(() => {});
        await page.check(address);
      },
      close: () => tab.close(),
    };
  }

  /** A page with cookies of its own, out of sight where Chrome can do that, for as long as `owner` is open. */
  async _openPageWithoutLogin(owner) {
    const { client } = owner;
    const { browserContextId } = await client.send('Target.createBrowserContext', { disposeOnDetach: true });
    const dispose = () => client.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    try {
      const { targetId } = await client.send('Target.createTarget', { url: 'about:blank', browserContextId, hidden: true })
        .catch(() => client.send('Target.createTarget', { url: 'about:blank', browserContextId }));
      const tab = await this._attachTab(client, targetId, { browserContextId });
      owner.closed.then(() => tab.close());
      tab.closed.then(dispose);
      return Object.assign(new RequestPage(tab), { browserContextId });
    } catch (err) {
      await dispose();
      throw err;
    }
  }

  /** One at a time, each with nothing but the cookies of the check: what the site set for the one before is gone. */
  _fetchWithoutLogin(page, request) {
    const { browserContextId, tab } = page;
    const deadline = Date.now() + request.timeoutMs;
    const onlyPasses = async () => {
      const { cookies } = await tab.client.send('Storage.getCookies');
      const passes = filterCookiesForUrl(cookies || [], new URL(request.url), { onlyNames: CHALLENGE_COOKIE_NAMES });
      await tab.client.send('Storage.clearCookies', { browserContextId });
      if (passes.length > 0) {
        await tab.client.send('Storage.setCookies', {
          browserContextId,
          cookies: passes.map(({ name, value, domain, path: cookiePath, secure, httpOnly, sameSite }) =>
            ({ name, value, domain, path: cookiePath, secure, httpOnly, sameSite })),
        });
      }
    };
    return page.alone(async () => {
      await onlyPasses();
      if (!await page.isHome(request.url)) {
        await page.goHome(request);
        await onlyPasses();
      }
      return fetchFromPage(tab, { ...request, timeoutMs: Math.max(1, deadline - Date.now()) });
    });
  }

  /** Ends for good. A Chrome that was already running stays, without the tabs of the SDK. */
  async close() {
    this._ended = true;
    await this._inTurn(async () => {
      const tabs = [...this._tabs];
      if (this._client && !this._client.ownsProcess) await Promise.all(tabs.map(tab => tab.close()));
      await this._dropClient();
      await Promise.all(tabs.map(tab => tab.close()));
    });
  }
}
