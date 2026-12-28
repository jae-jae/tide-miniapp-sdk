import { CHALLENGE_COOKIE_NAMES, formatCookieHeader } from './cookies.mjs';
import { IPHONE_SAFARI_UA, TideFetchError } from './fetch-proxy.mjs';
import { hostMatchesAny } from './manifest.mjs';
import { mappedAddress, mappedHeaders } from './origin-map.mjs';
import { isChallengeResponse } from './profile.mjs';

/**
 * The pictures of `tide.image`. As in Tide (MiniAppImages.swift), everything is checked when the address is used, not when it is
 * made, and messages name sites only, never addresses: they go into the log.
 */
export const RESERVED_FOLDER = '__tide__';
export const IMAGE_PATH = `/${RESERVED_FOLDER}/image`;
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const IMAGE_MAX_AT_ONCE = 6;
const IDLE_MS = 30_000;
const TOTAL_MS = 120_000;
const MAX_REDIRECTS = 10;
const ACCEPT = 'image/webp,image/avif,image/png,image/*;q=0.8,*/*;q=0.5';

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

/** Requests a picture. Resolves to its type, the headers a page may see and its bytes as they arrive. */
export async function openTideImage({ url: address, referer: from }, manifest, {
  cookieJar = null, testOriginMap = null, signal = undefined, idleMs = IDLE_MS, totalMs = TOTAL_MS,
} = {}) {
  const hosts = Array.isArray(manifest?.hosts) ? manifest.hosts : [];
  let url = parse(address);
  const referer = parse(from);
  const refused = refusal(url, hosts) ?? (refusal(referer, hosts) && `the referer ${refusal(referer, hosts)}`);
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
      const headers = { accept: ACCEPT, 'user-agent': IPHONE_SAFARI_UA, referer: referer.href };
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
        fail('verification', `answered ${response.status} and asks for a check: pass it with a tide.fetch to this site, then load the picture again`);
      }
      if (response.status !== 200) fail('network', `answered ${response.status}`);
      const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (!isPicture(type)) fail('denied', `answered ${type ? `with ${type}` : 'without a type'}, which is not allowed for a picture`);
      const tooLarge = () => fail('too_large', `sent more than ${IMAGE_MAX_BYTES / 1024 / 1024} MB`);
      if (Number(response.headers.get('content-length')) > IMAGE_MAX_BYTES) tooLarge();

      const seen = {};
      for (const name of ['cache-control', 'expires']) if (response.headers.has(name)) seen[name] = response.headers.get(name);
      const body = async function* () {
        let received = 0;
        try {
          for await (const chunk of response.body ?? []) {
            stillThere();
            received += chunk.byteLength;
            if (received > IMAGE_MAX_BYTES) tooLarge();
            yield chunk;
          }
        } catch (err) {
          throw reasonOf(err);
        } finally {
          end();
          controller.abort(new TideFetchError('cancelled', 'no longer needed'));
        }
      };
      return { type, headers: seen, body: body() };
    }
  } catch (err) {
    const reason = reasonOf(err);
    end();
    controller.abort(reason);
    throw reason;
  }
}

/** Answers the requests of the mini app's pages for `IMAGE_PATH`: a few at once, the others wait for their turn. */
export class ImageServer {
  constructor({ onFailure = () => {}, ...options }) {
    this._onFailure = onFailure;
    this._options = options;
    this._running = 0;
    this._waiting = [];
  }

  async answer(req, res, query, manifest, headers) {
    const refuse = status => { if (res.headersSent) res.destroy(); else res.writeHead(status, headers).end(); };
    // Other pages open in the same browser must not use the mini app's sites.
    if ((req.headers['sec-fetch-site'] ?? 'same-origin') !== 'same-origin') return refuse(403);
    const left = new AbortController();
    res.on('close', () => left.abort());

    if (this._running >= IMAGE_MAX_AT_ONCE) await new Promise(turn => this._waiting.push(turn)); else this._running++;
    try {
      if (left.signal.aborted) return;
      const { type, headers: seen, body } = await openTideImage(
        { url: query.get('url'), referer: query.get('referer') }, manifest, { ...this._options, signal: left.signal });
      res.writeHead(200, { ...headers, ...seen, 'content-type': type });
      for await (const chunk of body) {
        if (left.signal.aborted) return;
        if (!res.write(chunk)) await new Promise(done => { res.once('drain', done); left.signal.addEventListener('abort', done, { once: true }); });
      }
      res.end();
    } catch (err) {
      if (left.signal.aborted) return;
      this._onFailure(err.message);
      refuse(502);
    } finally {
      const next = this._waiting.shift();
      if (next) next(); else this._running--;
    }
  }
}
