import { CHALLENGE_COOKIE_NAMES, formatCookieHeader } from './cookies.mjs';
import { IPHONE_SAFARI_UA, TideFetchError } from './fetch-proxy.mjs';
import { hostMatchesAny } from './manifest.mjs';
import { mappedAddress, mappedHeaders } from './origin-map.mjs';
import { isChallengeResponse } from './profile.mjs';

/**
 * The pictures of `tide.image` and the files of `tide.file`. As in Tide (MiniAppDownloads.swift), everything is checked when the
 * address is used, not when it is made, and messages name sites only, never addresses: they go into the log.
 */
export const RESERVED_FOLDER = '__tide__';
/** Each has its own turns, so neither holds up the other. */
export const PICTURE = Object.freeze({
  name: 'picture', path: `/${RESERVED_FOLDER}/image`, maxBytes: 20 * 1024 * 1024, maxAtOnce: 6, totalMs: 120_000,
  headers: { accept: 'image/webp,image/avif,image/png,image/*;q=0.8,*/*;q=0.5' },
});
export const FILE = Object.freeze({
  name: 'file', path: `/${RESERVED_FOLDER}/file`, maxBytes: 50 * 1024 * 1024, maxAtOnce: 2, totalMs: 600_000,
  // Packed for the way, its size would say nothing about the progress.
  headers: { accept: '*/*', 'accept-encoding': 'identity' },
});
export const SAVE_IMAGE = Object.freeze({
  name: 'picture', maxBytes: 50 * 1024 * 1024, totalMs: 120_000,
  headers: PICTURE.headers, imageOnly: true, optionalReferer: true,
});
/** `tide.file` sends it. Nothing that could run a file or show it as a page can: a tag, `import`, `Worker` or a link. */
const FILE_HEADER = 'x-tide-file';
/** In the answer to `tide.file`: the status of the site if it is not 200, or the code of the error, whose message is the body. */
const RESULT_HEADER = 'x-tide-result';
const IDLE_MS = 30_000;
const MAX_REDIRECTS = 10;

function parse(value) {
  try {
    const url = new URL(value);
    url.hash = '';
    return url;
  } catch {
    throw new TideFetchError('bad_request', 'not a full address');
  }
}

/** What keeps the mini app from using this address, with the name of its site; null if nothing does. */
function refusal(url, hosts) {
  if (url.protocol !== 'https:' || url.port !== '') return `${url.hostname}: only https on port 443`;
  if (!hostMatchesAny(url.hostname, hosts)) return `${url.hostname} is not in hosts`;
  if (url.username || url.password) return `${url.hostname}: no user name or password`;
  return null;
}

/** A drawing (SVG) is a document that can hold scripts, so it does not count. */
const isPicture = type => type.startsWith('image/') && !type.startsWith('image/svg') && !type.endsWith('+xml');

/** Requests a picture or a file. Resolves to the headers a page may see and its bytes as they arrive. */
export async function openDownload(kind, { url: address, referer: from }, manifest, {
  cookieJar = null, testOriginMap = null, signal = undefined, idleMs = IDLE_MS, totalMs = kind.totalMs,
} = {}) {
  const hosts = Array.isArray(manifest?.hosts) ? manifest.hosts : [];
  const imageOnly = kind === PICTURE || Boolean(kind.imageOnly);
  let url = parse(address);
  const referer = kind.optionalReferer && from == null ? null : parse(from);
  const refused = refusal(url, hosts) ?? (referer && refusal(referer, hosts) && `the referer ${refusal(referer, hosts)}`);
  if (refused) throw new TideFetchError('denied', refused);

  const controller = new AbortController();
  const late = () => controller.abort(new TideFetchError('timeout', `${url.hostname} did not answer in time`));
  const leave = () => controller.abort(new TideFetchError('cancelled', 'no longer needed'));
  const total = setTimeout(late, totalMs);
  let idle = setTimeout(late, idleMs);
  const stillThere = () => { clearTimeout(idle); idle = setTimeout(late, idleMs); };
  const end = () => { clearTimeout(total); clearTimeout(idle); signal?.removeEventListener('abort', leave); };
  if (signal?.aborted) leave();
  signal?.addEventListener('abort', leave, { once: true });
  const reasonOf = err => controller.signal.aborted ? controller.signal.reason
    : err instanceof TideFetchError ? err : new TideFetchError('network', `${url.hostname}: ${err?.cause?.message || err?.message || 'no connection'}`);

  try {
    for (let redirects = 0; ; redirects++) {
      const headers = { ...kind.headers, 'user-agent': IPHONE_SAFARI_UA, ...(referer ? { referer: referer.href } : {}) };
      const cookies = await cookieJar?.getCookiesForUrl(url, { onlyNames: CHALLENGE_COOKIE_NAMES });
      if (cookies?.length) headers.cookie = formatCookieHeader(cookies);
      const mapped = mappedAddress(testOriginMap, url);
      if (mapped) Object.assign(headers, mappedHeaders(url));
      const response = await fetch(mapped ?? url.href, { headers, redirect: 'manual', credentials: 'omit', signal: controller.signal });
      stillThere();
      const site = url.hostname;
      const fail = (code, message) => { throw new TideFetchError(code, `${site} ${message}`); };

      const location = [301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location');
      if (location) {
        await response.body?.cancel().catch(() => {});
        if (redirects === MAX_REDIRECTS) fail('limit', 'redirects too often');
        const next = new URL(location, url);
        next.hash = '';
        const refusedNext = refusal(next, hosts);
        if (refusedNext) fail('denied', `redirects to ${refusedNext.replace(' is not in', ', which is not in')}`);
        url = next;
        continue;
      }

      if (isChallengeResponse(response.status, response.headers)) {
        fail('verification', `answered ${response.status} and asks for a check: pass it with a tide.fetch to this site, then load the ${kind.name} again`);
      }
      if (response.status !== 200) fail(response.status >= 200 && response.status <= 599 ? String(response.status) : 'network', `answered ${response.status}`);
      const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (imageOnly && !isPicture(type)) fail('denied', `answered ${type ? `with ${type}` : 'without a type'}, which is not allowed for a picture`);
      const tooLarge = () => fail('too_large', `sent more than ${kind.maxBytes / 1024 / 1024} MB`);
      if (Number(response.headers.get('content-length')) > kind.maxBytes) tooLarge();

      // What sites sent as a file is only ever data, whatever they call it.
      const seen = imageOnly ? { 'content-type': type }
        : { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; sandbox" };
      const isPacked = !['', 'identity'].includes(response.headers.get('content-encoding')?.toLowerCase() ?? '');
      for (const name of imageOnly ? ['cache-control', 'expires'] : isPacked ? [] : ['content-length']) {
        if (response.headers.has(name)) seen[name] = response.headers.get(name);
      }
      const body = async function* () {
        let received = 0;
        try {
          for await (const chunk of response.body ?? []) {
            stillThere();
            received += chunk.byteLength;
            if (received > kind.maxBytes) tooLarge();
            yield chunk;
          }
        } catch (err) {
          throw reasonOf(err);
        } finally {
          end();
          controller.abort(new TideFetchError('cancelled', 'no longer needed'));
        }
      };
      return { headers: seen, body: body() };
    }
  } catch (err) {
    const reason = reasonOf(err);
    end();
    controller.abort(reason);
    throw reason;
  }
}

/** Answers the requests of the mini app's pages for one kind: a few at once, the others wait for their turn. */
export class DownloadServer {
  constructor(kind, { onFailure = () => {}, ...options }) {
    this.kind = kind;
    this._onFailure = onFailure;
    this._options = options;
    this._running = 0;
    this._waiting = [];
  }

  async answer(req, res, query, manifest, headers) {
    const refuse = status => { if (res.headersSent) res.destroy(); else res.writeHead(status, headers).end(); };
    // Other pages open in the same browser must not use the mini app's sites.
    if ((req.headers['sec-fetch-site'] ?? 'same-origin') !== 'same-origin') return refuse(403);
    // Tide does not open it as a page either: with this status the page on screen stays.
    if (req.headers['sec-fetch-mode'] === 'navigate') return refuse(204);
    if (this.kind === FILE && !req.headers[FILE_HEADER]) {
      this._onFailure('a file of tide.file is data: it cannot be a script, a style, a picture or a page');
      return refuse(403);
    }
    const left = new AbortController();
    res.on('close', () => left.abort());

    if (this._running >= this.kind.maxAtOnce) await new Promise(turn => this._waiting.push(turn)); else this._running++;
    try {
      if (left.signal.aborted) return;
      const { headers: seen, body } = await openDownload(this.kind,
        { url: query.get('url'), referer: query.get('referer') }, manifest, { ...this._options, signal: left.signal });
      res.writeHead(200, { ...headers, ...seen });
      for await (const chunk of body) {
        if (left.signal.aborted) return;
        if (!res.write(chunk)) await new Promise(done => { res.once('drain', done); left.signal.addEventListener('abort', done, { once: true }); });
      }
      res.end();
    } catch (err) {
      if (left.signal.aborted) return;
      this._onFailure(err.message);
      if (this.kind === PICTURE || res.headersSent) return refuse(502);
      // Not as a status: Chrome would report an answer such as 404, which is a normal result, as an error of the page.
      res.writeHead(200, { ...headers, 'content-type': 'application/octet-stream', 'cache-control': 'no-store', [RESULT_HEADER]: err.code }).end(err.message);
    } finally {
      const next = this._waiting.shift();
      if (next) next(); else this._running--;
    }
  }
}
