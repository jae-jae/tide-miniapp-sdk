import { launchHeadlessChrome } from './chrome.mjs';
import { chromeArgsFor, routeChrome } from './origin-map.mjs';

const CACHE_TTL_MS = 3600 * 1000;
const FIRST_ATTEMPT_MS = 11_000;
const RETRY_ATTEMPT_MS = 15_000;
const VIDEO_URL_RE = /\.(m3u8|mp4)(\?|$)/i;

function escapeAttr(str) {
  return String(str).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export class EmbedResolver {
  constructor({ originMap = null } = {}) {
    this._originMap = originMap;
    this._cache = new Map();
    this._inflight = new Map();
    this._clientPromise = null;
  }

  async _getClient() {
    if (!this._clientPromise) {
      this._clientPromise = (async () => {
        const client = await launchHeadlessChrome({ extraArgs: chromeArgsFor(this._originMap) });
        await routeChrome(client, this._originMap);
        return client;
      })().catch(err => {
        this._clientPromise = null;
        throw err;
      });
    }
    return this._clientPromise;
  }

  async resolve(embed, referer) {
    const key = `${embed}::${referer}`;
    const hit = this._cache.get(key);
    if (hit && Date.now() - hit.foundAt < CACHE_TTL_MS) {
      return { ...hit, cached: true };
    }

    if (this._inflight.has(key)) {
      return this._inflight.get(key);
    }

    const job = this._resolveWithRetry(embed, referer)
      .then(result => {
        this._cache.set(key, result);
        return { ...result, cached: false };
      })
      .finally(() => {
        this._inflight.delete(key);
      });

    this._inflight.set(key, job);
    return job;
  }

  async _resolveWithRetry(embed, referer) {
    const started = Date.now();
    try {
      const res = await this._resolveOnce(embed, referer, FIRST_ATTEMPT_MS);
      return { ...res, resolveMs: Date.now() - started, attempts: 1 };
    } catch {
      const res = await this._resolveOnce(embed, referer, RETRY_ATTEMPT_MS);
      return { ...res, resolveMs: Date.now() - started, attempts: 2 };
    }
  }

  async _resolveOnce(embed, referer, timeoutMs) {
    const client = await this._getClient();
    const { browserContextId } = await client.send('Target.createBrowserContext', { disposeOnDetach: true });
    let targetId = null;
    const unsubs = [];

    try {
      const created = await client.send('Target.createTarget', {
        url: 'about:blank',
        browserContextId,
      });
      targetId = created.targetId;

      const { sessionId } = await client.send('Target.attachToTarget', {
        targetId,
        flatten: true,
      });

      const sessions = new Set([sessionId]);
      let answeredReferer = false;

      const html =
        `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">` +
        `<style>html,body,iframe{margin:0;width:100%;height:100%;border:0}</style>` +
        `<iframe src="${escapeAttr(embed)}" allowfullscreen allow="autoplay"></iframe>`;

      const foundPromise = new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(new Error(`Timed out resolving embed after ${timeoutMs} ms`));
          }
        }, timeoutMs);

        const done = (fn, val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn(val);
        };

        unsubs.push(
          client.on('Target.attachedToTarget', (params, evtSessionId) => {
            if (!sessions.has(evtSessionId) && evtSessionId !== undefined) return;
            const childSid = params.sessionId;
            if (!childSid) return;
            sessions.add(childSid);
            client.send('Network.enable', {}, childSid).catch(() => {});
            client.send('Target.setAutoAttach', {
              autoAttach: true,
              waitForDebuggerOnStart: true,
              flatten: true,
            }, childSid).catch(() => {});
            if (params.waitingForDebugger) {
              client.send('Runtime.runIfWaitingForDebugger', {}, childSid).catch(() => {});
            }
          })
        );

        unsubs.push(
          client.on('Fetch.requestPaused', async (params, evtSessionId) => {
            if (evtSessionId !== sessionId) return;
            if (!answeredReferer && params.request?.url === referer) {
              answeredReferer = true;
              await client.send('Fetch.fulfillRequest', {
                requestId: params.requestId,
                responseCode: 200,
                responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
                body: Buffer.from(html, 'utf8').toString('base64'),
              }, sessionId).catch(() => {});
              await client.send('Fetch.disable', {}, sessionId).catch(() => {});
              return;
            }
            await client.send('Fetch.continueRequest', { requestId: params.requestId }, sessionId).catch(() => {});
          })
        );

        unsubs.push(
          client.on('Network.requestWillBeSent', async (params, evtSessionId) => {
            if (settled) return;
            if (!sessions.has(evtSessionId)) return;
            const reqUrl = params.request?.url;
            if (!reqUrl || !/^https?:\/\//i.test(reqUrl)) return;
            const isMedia = params.type === 'Media' || VIDEO_URL_RE.test(reqUrl);
            if (!isMedia) return;

            const hdrs = params.request.headers || {};
            const reqReferer = hdrs.Referer || hdrs.referer || params.documentURL || embed;
            const userAgent = hdrs['User-Agent'] || hdrs['user-agent'] || '';

            let cookies = [];
            try {
              const cRes = await client.send('Network.getCookies', { urls: [reqUrl] }, evtSessionId);
              cookies = cRes.cookies || [];
            } catch {
              // ignore cookie read failure
            }

            done(resolve, {
              url: reqUrl,
              referer: reqReferer,
              userAgent,
              cookies,
              embed,
              pageReferer: referer,
              foundAt: Date.now(),
            });
          })
        );
      });

      await client.send('Page.enable', {}, sessionId);
      await client.send('Network.enable', {}, sessionId);
      await client.send('Fetch.enable', {
        patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }],
      }, sessionId);
      await client.send('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
      }, sessionId);

      await client.send('Page.navigate', { url: referer }, sessionId);

      return await foundPromise;
    } finally {
      for (const unsub of unsubs) unsub();
      if (targetId) {
        await client.send('Target.closeTarget', { targetId }).catch(() => {});
      }
      await client.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    }
  }

  async dispose() {
    if (this._clientPromise) {
      const client = await this._clientPromise.catch(() => null);
      this._clientPromise = null;
      if (client) await client.close();
    }
  }
}
