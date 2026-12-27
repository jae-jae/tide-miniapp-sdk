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

async function closeTabOrWindowIfIdle(client, targetId) {
  if (!client || client._closed) return;
  try {
    await client.send('Target.closeTarget', { targetId }, undefined, { timeoutMs: 4000 }).catch(() => {});
    if (client.ownsProcess) {
      const { targetInfos } = await client.send('Target.getTargets', {}, undefined, { timeoutMs: 3000 }).catch(() => ({ targetInfos: [] }));
      const remainingPages = (targetInfos || []).filter(t => t.type === 'page' && !String(t.url || '').startsWith('devtools://'));
      if (remainingPages.length === 0) {
        await client.close();
      }
    }
  } catch {}
}

/** Runs one request inside a page of the site. Cookies go to that site only, also after a redirect. */
async function fetchFromPage(client, sessionId, { url, method = 'GET', headers = {}, body, timeoutMs = 45_000 }) {
  const expr = `(async () => {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), ${JSON.stringify(timeoutMs)});
    try {
      const res = await fetch(${JSON.stringify(url)}, {
        method: ${JSON.stringify(method)},
        headers: ${JSON.stringify(headers)},
        ${body !== undefined ? `body: ${JSON.stringify(body)},` : ''}
        credentials: 'same-origin',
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
  const evalRes = await client.send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
  }, sessionId, { timeoutMs: timeoutMs + 5000 });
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
    this._connecting = null;
    this._touched = false;
  }

  _hasPersistedCookies() {
    return fs.existsSync(path.join(this.profileDir, 'Default', 'Cookies'));
  }

  async _ensureClient({ visible = false } = {}) {
    if (this._connecting) {
      await this._connecting;
    }

    if (this._client && !this._client._closed && this._client.ws?.readyState === WebSocket.OPEN) {
      if (!visible || this._isVisible) return this._client;
      await this._client.close();
      this._client = null;
      this._isVisible = false;
    }

    const connectJob = (async () => {
      ensureProfileDir(this.profileDir);
      const lockState = inspectAndCleanLock(this.profileDir);

      if (this._chromeFactory) {
        const client = await this._chromeFactory({ profileDir: this.profileDir, visible });
        this._client = client;
        this._isVisible = visible;
        return client;
      }

      if (lockState === 'alive') {
        const wsUrl = readDevToolsWsUrl(this.profileDir);
        if (wsUrl) {
          try {
            const existing = await connectToChrome(wsUrl, { userDataDir: this.profileDir, timeoutMs: 3000 });
            await existing.send('Browser.getVersion', {}, undefined, { timeoutMs: 3000 });
            this._client = existing;
            this._isVisible = true;
            return existing;
          } catch {}
        }
        throw new Error(`Another Chrome instance is already using profile ${this.profileDir}. Close that window and try again.`);
      }

      const client = visible
        ? await launchVisibleChrome({ userDataDir: this.profileDir, windowSize: '460,840' })
        : await launchHeadlessChrome({ userDataDir: this.profileDir });
      this._client = client;
      this._isVisible = visible;
      return client;
    })();

    this._connecting = connectJob.finally(() => {
      this._connecting = null;
    });
    return this._connecting;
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
    const client = await this._ensureClient({ visible: false });
    const { cookies } = await client.send('Storage.getCookies');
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
    const client = await this._ensureClient({ visible: false });
    await client.send('Storage.setCookies', { cookies: cdpCookies });
  }

  /**
   * Opens a visible Chrome tab/window at `url` for `tide.login` or `tideapp login`.
   * Returns `{ promise, complete, cancel }` where `promise` resolves to boolean.
   */
  async startLoginWindow({ url, until = null, initialNavigation = true } = {}) {
    this._touched = true;
    const client = await this._ensureClient({ visible: true });
    const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });

    await client.send('Page.enable', {}, sessionId);
    const unsubBridge = await installTestOriginBridge(client, sessionId, this.testOriginMap);

    let settled = false;
    const unsubs = [unsubBridge];
    let resolveOuter;
    const promise = new Promise(r => { resolveOuter = r; });

    const cleanupAndFinish = async result => {
      if (settled) return;
      settled = true;
      for (const fn of unsubs) {
        try { fn(); } catch {}
      }
      await closeTabOrWindowIfIdle(client, targetId);
      if (client._closed && this._client === client) {
        this._client = null;
        this._isVisible = false;
      }
      resolveOuter(Boolean(result));
    };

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

    unsubs.push(
      client.on('Page.frameNavigated', params => {
        if (!params.frame?.parentId) checkUntil(params.frame?.url);
      }),
      client.on('Page.navigatedWithinDocument', params => {
        checkUntil(params.url);
      }),
      client.on('Target.targetDestroyed', params => {
        if (params.targetId === targetId) cleanupAndFinish(false);
      })
    );

    const onWsClose = () => cleanupAndFinish(false);
    client.ws?.addEventListener('close', onWsClose, { once: true });
    unsubs.push(() => client.ws?.removeEventListener('close', onWsClose));

    if (initialNavigation) {
      await client.send('Page.navigate', { url }, sessionId);
    }

    return {
      promise,
      complete: () => cleanupAndFinish(true),
      cancel: () => cleanupAndFinish(false),
    };
  }

  /**
   * Opens a visible Chrome tab/window at `url` for a `cf-mitigated: challenge` response.
   * Resolves to `{ fetchInPage(opts), close() }` once the main frame receives a non-challenged document response.
   * Rejects if the user closes the window before passing the challenge.
   */
  async openChallengeWindow({ url } = {}) {
    this._touched = true;
    const client = await this._ensureClient({ visible: true });
    const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });

    await client.send('Page.enable', {}, sessionId);
    await client.send('Network.enable', {}, sessionId);
    const unsubBridge = await installTestOriginBridge(client, sessionId, this.testOriginMap);

    const { frameTree } = await client.send('Page.getFrameTree', {}, sessionId);
    const mainFrameId = frameTree?.frame?.id;

    let challengeSettled = false;
    const unsubs = [unsubBridge];

    const closeHandle = async () => {
      for (const fn of unsubs) {
        try { fn(); } catch {}
      }
      await closeTabOrWindowIfIdle(client, targetId);
      if (client._closed && this._client === client) {
        this._client = null;
        this._isVisible = false;
      }
    };

    try {
      await new Promise((resolve, reject) => {
        const failClosed = () => {
          if (challengeSettled) return;
          challengeSettled = true;
          reject(Object.assign(new Error('Verification window closed by user.'), { closed: true }));
        };

        const onPassed = async () => {
          if (challengeSettled) return;
          challengeSettled = true;
          // Allow document load & cookie commit to settle briefly
          await new Promise(r => setTimeout(r, 150));
          resolve();
        };

        unsubs.push(
          client.on('Network.responseReceived', (params, evtSid) => {
            if (evtSid !== sessionId || challengeSettled) return;
            if (params.type !== 'Document') return;
            if (mainFrameId && params.frameId !== mainFrameId) return;
            const status = params.response?.status;
            if (typeof status !== 'number' || (status >= 300 && status < 400)) return;
            if (!isChallengeResponse(status, params.response?.headers)) {
              onPassed();
            }
          }),
          client.on('Target.targetDestroyed', params => {
            if (params.targetId === targetId) failClosed();
          })
        );

        const onWsClose = () => failClosed();
        client.ws?.addEventListener('close', onWsClose, { once: true });
        unsubs.push(() => client.ws?.removeEventListener('close', onWsClose));

        client.send('Page.navigate', { url }, sessionId).catch(err => {
          if (!challengeSettled) {
            challengeSettled = true;
            reject(err);
          }
        });
      });
    } catch (err) {
      await closeHandle();
      throw err;
    }

    return {
      // The page has the login of the profile, so a request without login is sent from a window that only has the check's cookies.
      fetchInPage: ({ login = false, ...request }) => login
        ? fetchFromPage(client, sessionId, request)
        : this._fetchWithoutLogin(client, request),
      close: closeHandle,
    };
  }

  async _fetchWithoutLogin(client, request) {
    const { browserContextId } = await client.send('Target.createBrowserContext', { disposeOnDetach: true });
    let unsubscribe = () => {};
    try {
      const { cookies } = await client.send('Storage.getCookies');
      const passes = filterCookiesForUrl(cookies || [], new URL(request.url), { onlyNames: CHALLENGE_COOKIE_NAMES });
      if (passes.length > 0) {
        await client.send('Storage.setCookies', {
          browserContextId,
          cookies: passes.map(({ name, value, domain, path: cookiePath, secure, httpOnly, sameSite }) =>
            ({ name, value, domain, path: cookiePath, secure, httpOnly, sameSite })),
        });
      }
      const { targetId } = await client.send('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
      await client.send('Page.enable', {}, sessionId);
      unsubscribe = await installTestOriginBridge(client, sessionId, this.testOriginMap, browserContextId);
      const loaded = new Promise(resolve => {
        const off = client.on('Page.domContentEventFired', (_, from) => {
          if (from !== sessionId) return;
          off();
          resolve();
        });
      });
      await client.send('Page.navigate', { url: new URL('/', request.url).href }, sessionId);
      await Promise.race([loaded, new Promise(r => setTimeout(r, 15_000).unref())]);
      return await fetchFromPage(client, sessionId, request);
    } finally {
      unsubscribe();
      await client.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    }
  }

  async close() {
    if (this._connecting) {
      await this._connecting.catch(() => {});
    }
    if (this._client) {
      const c = this._client;
      this._client = null;
      this._isVisible = false;
      await c.close().catch(() => {});
    }
  }
}
