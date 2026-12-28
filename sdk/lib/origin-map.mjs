import { filterCookiesForUrl, formatCookieHeader, extractSetCookieHeaders } from './cookies.mjs';
import { hostMatchesRule, isValidHostRule } from './manifest.mjs';

/**
 * Mock data (`--map`): requests to a site go to a server on this computer instead. A map is `{ 'site.example': 'http://127.0.0.1:4000' }`
 * and covers subdomains, as `hosts` does. What a mini app may ask for is decided before, by the address of the site.
 */

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const EXAMPLE = '--map site.example=http://127.0.0.1:4000';

/** Reads the values of `--map`. Without any there is no map: `null`. */
export function parseOriginMap(values) {
  const map = {};
  for (const value of values ?? []) {
    const eq = typeof value === 'string' ? value.indexOf('=') : -1;
    if (eq === -1) throw new Error(`--map needs a site and a local server: ${EXAMPLE}`);
    const [site, address] = [value.slice(0, eq).trim(), value.slice(eq + 1).trim()];

    const rule = isValidHostRule(site);
    if (!rule.ok) throw new Error(`--map ${value}: the site ${rule.reason}. Example: ${EXAMPLE}`);
    if (map[rule.normalized]) throw new Error(`--map: ${rule.normalized} is given twice.`);

    let server;
    try {
      server = new URL(address);
    } catch {
      throw new Error(`--map ${value}: "${address}" is not an address. Example: ${EXAMPLE}`);
    }
    if (server.protocol !== 'http:') throw new Error(`--map ${value}: the local server is reached with http://. Example: ${EXAMPLE}`);
    if (!LOCAL_HOSTS.has(server.hostname)) {
      throw new Error(`--map ${value}: the server has to be on this computer (127.0.0.1, localhost or [::1]).`);
    }
    if (server.pathname !== '/' || server.search || server.hash || server.username || server.password) {
      throw new Error(`--map ${value}: the server is only a host and a port, with no path. Example: ${EXAMPLE}`);
    }
    map[rule.normalized] = server.origin;
  }
  return Object.keys(map).length > 0 ? map : null;
}

/** For people: `site.example → http://127.0.0.1:4000`. */
export const describeOriginMap = map => Object.entries(map).map(([site, origin]) => `${site} → ${origin}`).join(', ');

/** Where a request to `url` goes, or null if its site is not mapped. The most exact entry counts. */
export function mappedAddress(map, url) {
  if (!map) return null;
  const hostname = url.hostname.replace(/\.$/, '');
  let site = '';
  for (const rule of Object.keys(map)) {
    if (hostMatchesRule(hostname, rule) && rule.length > site.length) site = rule;
  }
  if (!site) return null;
  // Not `new URL(path, origin)`: a path that starts with // would name another host.
  const address = new URL(map[site]);
  address.pathname = url.pathname;
  address.search = url.search;
  return address.href;
}

/** The site a mapped server is asked for, as it may stand for several. */
export const mappedHeaders = url => ({ 'x-forwarded-host': url.hostname });

/** `fetch` that follows redirects and looks up every hop in the map. Returns the address it ended at beside the response. */
export async function fetchThroughMap(map, address, init = {}) {
  let url = new URL(address);
  let headers = { ...init.headers };
  for (let hops = 0; hops <= 10; hops++) {
    const mapped = mappedAddress(map, url);
    const response = await fetch(mapped ?? url.href, {
      ...init,
      headers: { ...headers, ...(mapped && mappedHeaders(url)) },
      redirect: 'manual',
    });
    const location = [301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location');
    if (!location) return { response, url: url.href };
    await response.body?.cancel().catch(() => {});
    const next = new URL(location, url);
    if (next.protocol !== 'https:' && next.protocol !== 'http:') throw new Error(`Redirect to ${next.protocol}`);
    if (next.origin !== url.origin) headers = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'cookie'));
    url = next;
  }
  throw new Error('Too many redirects.');
}

/** Whatever `routeChrome` does not see, such as a connection opened ahead of a request, finds no address. */
export function chromeArgsFor(map) {
  if (!map) return [];
  return [`--host-resolver-rules=${Object.keys(map).map(site => `MAP ${site} ~NOTFOUND,MAP *.${site} ~NOTFOUND`).join(',')}`];
}

/**
 * Has the mapped servers answer what a Chrome asks for, in every page, frame and popup.
 * `cookies` says whose cookies a request carries: `frameId => browserContextId`. Without it requests have none and answers set none.
 */
export async function routeChrome(client, map, { cookies = null } = {}) {
  if (!map) return;

  const answer = async ({ requestId, request, frameId }) => {
    const url = new URL(request.url);
    const address = mappedAddress(map, url);
    if (!address) return client.send('Fetch.continueRequest', { requestId });

    const headers = { ...request.headers, ...mappedHeaders(url) };
    for (const name of Object.keys(headers)) {
      if (['host', 'cookie'].includes(name.toLowerCase())) delete headers[name];
    }
    if (cookies) {
      const { cookies: all } = await client.send('Storage.getCookies', { browserContextId: cookies(frameId) });
      const matching = filterCookiesForUrl(all || [], url);
      if (matching.length > 0) headers.Cookie = formatCookieHeader(matching);
    }
    const sent = request.postDataEntries?.map(entry => Buffer.from(entry.bytes || '', 'base64'));
    const response = await fetch(address, {
      method: request.method,
      headers,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : sent ? Buffer.concat(sent) : request.postData,
      redirect: 'manual',
    });
    const responseHeaders = [...response.headers.entries()]
      // The body is already unpacked.
      .filter(([name]) => !['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding'].includes(name.toLowerCase()))
      .map(([name, value]) => ({ name, value }));
    if (cookies) responseHeaders.push(...extractSetCookieHeaders(response.headers).map(value => ({ name: 'Set-Cookie', value })));
    return client.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: response.status,
      responseHeaders,
      body: Buffer.from(await response.arrayBuffer()).toString('base64'),
    });
  };

  client.on('Fetch.requestPaused', (params, sessionId) => {
    if (sessionId) return; // of a page someone else watches
    answer(params).catch(() => client.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'ConnectionFailed' }).catch(() => {}));
  });
  // Without a session it counts for the whole browser. The patterns only choose what to look at: `mappedAddress` decides.
  await client.send('Fetch.enable', { patterns: Object.keys(map).map(site => ({ urlPattern: `*${site}*`, requestStage: 'Request' })) });
}
