import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { EmbedResolver } from './embed-resolver.mjs';
import {
  ChallengeCoordinator,
  executeTideFetch,
  IPHONE_SAFARI_UA,
  TideFetchError,
  validateFetchUrlPolicy,
} from './fetch-proxy.mjs';
import { isHlsPlaylist, rewriteHlsPlaylist } from './hls.mjs';
import { DownloadServer, FILE, PICTURE, RESERVED_FOLDER, SAVE_IMAGE, openDownload } from './download-proxy.mjs';
import { describeOriginMap, fetchThroughMap } from './origin-map.mjs';
import { ProfileSession } from './profile.mjs';
import { playerHeight, SCREEN_SIZES } from './screen-size.mjs';
import { createSystemFetch } from './system-fetch.mjs';
import { SimulatedTranslation, TranslateError } from './translate.mjs';
import { classifyArchivePath } from './zip.mjs';
import { I18N_FILE, checkI18n, isLanguageTag, localizeManifest, textsFor } from './i18n.mjs';

export const APP_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: http: data: blob:; media-src 'self' blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
export const APP_REFERRER_POLICY = 'no-referrer';

const SIMULATOR_CSS = `*, *::before, *::after {
  scrollbar-width: none !important;
}
*::-webkit-scrollbar {
  display: none !important;
  width: 0 !important;
  height: 0 !important;
}
`;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.m3u8': 'application/vnd.apple.mpegurl; charset=utf-8',
  '.ts': 'video/mp2t',
};

const DEFAULT_MEDIA_UA = IPHONE_SAFARI_UA;
const CACHE_MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const CACHE_MAX_TOTAL_BYTES = 20 * 1024 * 1024;

function readJsonBody(req, limitBytes = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > limitBytes) {
        req.destroy();
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function injectRuntimeScripts(html) {
  const tags =
    '<link rel="stylesheet" href="/__tide_runtime__/simulator.css">' +
    '<script src="/__tide_runtime__/bootstrap.js"></script>' +
    '<script src="/__tide_runtime__/miniapp-api.js"></script>';
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, m => m + tags);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, m => m + tags);
  }
  if (/<!doctype\b[^>]*>/i.test(html)) {
    return html.replace(/<!doctype\b[^>]*>/i, m => m + tags);
  }
  return tags + html;
}

function rewriteColorSchemeMedia(css, dark) {
  return css.replace(/@media\s*\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi, (_, mode) => {
    const matches = mode.toLowerCase() === 'dark' ? dark : !dark;
    return matches ? '@media all' : '@media not all';
  });
}

/** A desktop browser reports no safe area. The phone frame has a home indicator, 34 points high as on an iPhone. */
function rewriteSafeArea(css) {
  return css.replace(/env\(\s*safe-area-inset-bottom\s*(?:,[^()]*)?\)/gi, '34px');
}

function resolveRepoMiniAppApiPath() {
  // The packaged SDK carries its own copy; in the Tide repository the app's file is the only one.
  const packaged = path.resolve(import.meta.dirname, '../api/MiniAppAPI.js');
  return fs.existsSync(packaged) ? packaged : path.resolve(import.meta.dirname, '../../../Tide/Resources/MiniAppAPI.js');
}

function resolveUiDir() {
  return path.resolve(import.meta.dirname, '../ui');
}

/**
 * A profile for mock data only, gone when the simulator ends. In the real one the mock server would get the user's logins,
 * and what it sets would replace them.
 */
function createTemporaryProfile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tideapp-mock-'));
  const remove = () => {
    process.off('exit', remove);
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); } catch {}
  };
  process.on('exit', remove);
  return { dir, remove };
}

/**
 * `testOriginMap` is what `--map` gave. It takes a temporary profile, whatever TIDEAPP_PROFILE says; only `profileDir` changes that.
 * `net` is what `--net` gave: with 'system', `tide.fetch` goes through the network of macOS.
 */
export async function startSimulatorServer({
  dir,
  port = 0,
  dark = false,
  lang = undefined,
  watchFiles = true,
  devMode = watchFiles,
  headless = false,
  profileDir = undefined,
  testOriginMap = null,
  size = SCREEN_SIZES.default,
  net = 'node',
  onWait = () => {},
} = {}) {
  const appDir = path.resolve(dir);
  const manifestPath = path.join(appDir, 'tideapp.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing tideapp.json in ${appDir}`);
  }

  if (lang !== undefined && !isLanguageTag(lang)) throw new Error(`"${lang}" is not a language tag such as zh-Hans or en`);

  const rawManifest = () => JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  /** What is wrong with i18n.json goes into the log, as the phone would refuse the package. */
  const readI18n = () => {
    const file = path.join(appDir, I18N_FILE);
    if (!fs.existsSync(file)) return null;
    const { i18n: read, errors } = checkI18n(fs.readFileSync(file));
    for (const error of errors) addLog('error', error.message);
    return read;
  };
  let simDark = Boolean(dark);
  const apiToken = crypto.randomBytes(32).toString('hex');
  const bootstrapToken = crypto.randomBytes(24).toString('hex');

  const miniAppApiBytes = fs.readFileSync(resolveRepoMiniAppApiPath());
  const uiDir = resolveUiDir();
  const bootstrapTemplate = fs.readFileSync(path.join(uiDir, 'bootstrap.js'), 'utf8');
  const shellHtmlTemplate = fs.readFileSync(path.join(uiDir, 'shell.html'), 'utf8');
  const shellCssBytes = fs.readFileSync(path.join(uiDir, 'shell.css'));
  const shellJsBytes = fs.readFileSync(path.join(uiDir, 'shell.js'));

  const logs = [];
  const calls = [];
  const playerEvents = [];
  /** Requests the player made for video, without the query (addresses are often signed). The last 100. */
  const media = [];
  const sseClients = new Set();
  const mediaSources = new Map();
  let mediaSeq = 0;

  const cacheEntries = new Map();
  let totalCacheBytes = 0;
  const temporaryProfile = testOriginMap && !profileDir ? createTemporaryProfile() : null;
  const profileSession = new ProfileSession({ profileDir: temporaryProfile?.dir ?? profileDir, testOriginMap });
  /** What `tide.openPage` waits for: `{ finish }`. */
  let activePage = null;
  let simulatedPages = 0;
  /** The id of the open `tide.embed`. The screen of the simulator draws a plain area in its place. */
  let embed = null;
  let simulatedEmbeds = 0;
  const translation = new SimulatedTranslation();
  let simulatedTranslations = 0;
  const challengeCoordinator = new ChallengeCoordinator({
    isBlocked: () => activePage !== null,
    onWait: ({ siteKey, url, again }) => {
      const message = `${siteKey} ${again ? 'asks for one more check' : 'wants to check that a person is there'}. `
        + `The request waits until you pass it in the Chrome window ${again ? 'that is already open' : 'that opens now'}: ${url}`;
      addLog('warn', message, 'call');
      onWait(message);
    },
  });
  let activeLogin = null;
  let loginOpen = false;
  /** What the next `tide.login` of a headless run answers. */
  let nextLogin = null;
  let savingImage = false;
  let simulatedSavedImages = 0;
  let nextSaveImage = null;

  const embedResolver = new EmbedResolver({ originMap: testOriginMap });
  const systemNet = net === 'system' ? createSystemFetch() : null;
  const downloads = [[PICTURE, 'image'], [FILE, 'file']].map(([kind, category]) =>
    new DownloadServer(kind, { cookieJar: profileSession, testOriginMap, onFailure: message => addLog('warn', message, category) }));

  let i18n = readI18n();
  let locale = lang ?? i18n?.default ?? 'en';
  let manifest = localizeManifest(rawManifest(), i18n, locale);
  /** The languages to choose from: the ones of the mini app and the ones Tide has. */
  const languages = () => ({ locale, all: [...new Set([...Object.keys(i18n?.strings ?? {}), 'zh-Hans', 'en', locale])] });

  function addLog(level, message, category = 'page') {
    const entry = {
      at: new Date().toISOString(),
      level,
      category,
      message: String(message).slice(0, 4000),
    };
    logs.push(entry);
    if (logs.length > 200) logs.shift();
    broadcastSse('log', entry);
  }

  function addMedia(url, startedAt, status, message) {
    const at = new URL(url);
    media.push({ at: new Date(startedAt).toISOString(), url: at.origin + at.pathname, status, durationMs: Date.now() - startedAt, ...(message ? { message } : {}) });
    if (media.length > 100) media.shift();
  }

  let verificationCalls = 0; // `calls` keeps only the last 200
  function addCall(entry) {
    if (entry.op === 'fetch' && entry.code === 'verification') verificationCalls += 1;
    calls.push(entry);
    if (calls.length > 200) calls.shift();
    broadcastSse('call', entry);
  }

  let blockedCalls = 0;
  const blockedSites = new Set();
  /** The mini app gets the answer as it came. This only says what it may mean, once for each site. */
  function notePlainBlock({ host, status }) {
    blockedCalls += 1;
    if (blockedSites.has(host)) return;
    blockedSites.add(host);
    const what = `${host} answered ${status} through Cloudflare, without asking for a check`;
    addLog('warn', temporaryProfile ? `${what}: this is what the server of --map answered.`
      : systemNet ? `${what}, also with --net system. Try it on a phone (tideapp push): if it is refused there too, the site says no to this request or to your network.`
        : `${what}. It may refuse only the simulator, whose connections are not those of the phone. `
          + `${process.platform === 'darwin' ? 'Try again with --net system, or' : 'Try it'} on a phone (tideapp push), before you change the mini app.`, 'call');
  }

  function broadcastSse(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  /**
   * Ends `tide.openPage`: `close` is the user's part, `end` is for a mini app that starts again.
   * No site is opened, so this tells nothing about the real page.
   */
  function actOnPage(action) {
    if (action === 'end') embed = null;
    const page = activePage;
    if (!page || (action !== 'close' && action !== 'end')) return;
    activePage = null;
    broadcastSse('page-state', { state: 'none' });
    page.finish(action === 'close' ? { ok: true, value: true } : { ok: false, code: 'cancelled', message: 'The page was closed with the mini app.' });
  }

  /** An address for the browser, on any site. */
  function webAddress(value) {
    let parsed;
    try { parsed = new URL(value); } catch { throw new TideFetchError('bad_request', 'Not a full address.'); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new TideFetchError('bad_request', 'Only http and https addresses can be opened.');
    if (parsed.username || parsed.password) throw new TideFetchError('bad_request', 'URL credentials are not allowed.');
    return parsed;
  }

  function registerMediaSource({ url, referer = '', userAgent = '', cookies = [] }) {
    const sid = String(++mediaSeq);
    mediaSources.set(sid, { url, referer, userAgent, cookies, createdAt: Date.now() });
    const isHls = isHlsPlaylist(url);
    return {
      sid,
      url,
      isHls,
      proxyUrl: `/proxy/media?token=${encodeURIComponent(apiToken)}&sid=${encodeURIComponent(sid)}&url=${encodeURIComponent(url)}`,
    };
  }

  let appOrigin = '';
  let shellOrigin = '';
  let appPort = 0;
  let shellPort = 0;

  // 1. App Origin Server (isolated port, exact SPEC CSP & headers)
  const appServer = http.createServer((req, res) => {
    const expectedHost = `127.0.0.1:${appPort}`;
    if (req.headers.host !== expectedHost) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: invalid Host header');
      return;
    }

    const reqUrl = new URL(req.url, appOrigin);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain', 'Content-Security-Policy': APP_CSP, 'Referrer-Policy': APP_REFERRER_POLICY, 'Cache-Control': 'no-store' });
      res.end('Method Not Allowed');
      return;
    }

    const download = downloads.find(({ kind }) => kind.path === reqUrl.pathname);
    if (download && req.method === 'GET') {
      download.answer(req, res, reqUrl.searchParams, manifest, { 'content-security-policy': APP_CSP, 'x-content-type-options': 'nosniff' });
      return;
    }

    if (reqUrl.pathname === '/__tide_runtime__/simulator.css') {
      res.writeHead(200, {
        'Content-Type': 'text/css; charset=utf-8',
        'Content-Security-Policy': APP_CSP,
        'Referrer-Policy': APP_REFERRER_POLICY,
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : SIMULATOR_CSS);
      return;
    }

    if (reqUrl.pathname === '/__tide_runtime__/bootstrap.js') {
      const code = bootstrapTemplate
        .replace('__SHELL_ORIGIN__', JSON.stringify(shellOrigin))
        .replace('__BOOTSTRAP_TOKEN__', JSON.stringify(bootstrapToken))
        .replace('__DEV_MODE__', JSON.stringify(Boolean(devMode)))
        .replace('__INITIAL_DARK__', JSON.stringify(Boolean(simDark)))
        .replace('__LOCALE__', () => JSON.stringify(locale))
        .replace('__STRINGS__', () => JSON.stringify(textsFor(i18n, locale)));
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Security-Policy': APP_CSP,
        'Referrer-Policy': APP_REFERRER_POLICY,
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : code);
      return;
    }

    if (reqUrl.pathname === '/__tide_runtime__/miniapp-api.js') {
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Content-Security-Policy': APP_CSP,
        'Referrer-Policy': APP_REFERRER_POLICY,
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : miniAppApiBytes);
      return;
    }

    let relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
    if (!relPath) relPath = manifest.entry || 'index.html';

    let classified;
    try {
      classified = classifyArchivePath(relPath);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain', 'Content-Security-Policy': APP_CSP, 'Referrer-Policy': APP_REFERRER_POLICY, 'Cache-Control': 'no-store' });
      res.end('Not Found');
      addLog('error', `404 (invalid path): /${relPath}`);
      return;
    }
    if (classified.ignored || classified.path.split('/')[0] === RESERVED_FOLDER) {
      res.writeHead(404, { 'Content-Type': 'text/plain', 'Content-Security-Policy': APP_CSP, 'Referrer-Policy': APP_REFERRER_POLICY, 'Cache-Control': 'no-store' });
      res.end('Not Found');
      return;
    }

    const absFile = path.resolve(appDir, classified.path);
    if (!absFile.startsWith(appDir + path.sep) || !fs.existsSync(absFile) || !fs.statSync(absFile).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain', 'Content-Security-Policy': APP_CSP, 'Referrer-Policy': APP_REFERRER_POLICY, 'Cache-Control': 'no-store' });
      res.end('Not Found');
      addLog('error', `404: /${classified.path}`);
      return;
    }

    const ext = path.posix.extname(classified.path).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    let body = fs.readFileSync(absFile);
    if (ext === '.html' || ext === '.htm') {
      let html = injectRuntimeScripts(body.toString('utf8'));
      html = rewriteSafeArea(html);
      if (devMode) {
        html = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (m, css) =>
          m.replace(css, rewriteColorSchemeMedia(css, simDark))
        );
      }
      body = Buffer.from(html, 'utf8');
    } else if (ext === '.css') {
      const css = rewriteSafeArea(body.toString('utf8'));
      body = Buffer.from(devMode ? rewriteColorSchemeMedia(css, simDark) : css, 'utf8');
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': String(body.length),
      'Content-Security-Policy': APP_CSP,
      'Referrer-Policy': APP_REFERRER_POLICY,
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  });

  // 2. Shell & Control Server (isolated port, strict Host & token checks)
  const shellServer = http.createServer(async (req, res) => {
    const expectedHost = `127.0.0.1:${shellPort}`;
    if (req.headers.host !== expectedHost) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: invalid Host header');
      return;
    }

    // Block cross-site requests from other websites
    const secFetchSite = req.headers['sec-fetch-site'];
    if (secFetchSite === 'cross-site') {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: cross-site request blocked');
      return;
    }
    if (req.headers.origin && req.headers.origin !== shellOrigin) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: cross-origin request blocked');
      return;
    }

    const reqUrl = new URL(req.url, shellOrigin);

    if (req.method === 'GET' && reqUrl.pathname === '/') {
      const simConfig = {
        appOrigin,
        shellOrigin,
        apiToken,
        bootstrapToken,
        dark: simDark,
        devMode: Boolean(devMode),
        manifest,
        languages: languages(),
        mocked: testOriginMap,
      };
      const html = shellHtmlTemplate
        .replace('__SCREEN_STYLE__', `--screen-width: ${size.width}px; --screen-height: ${size.height}px; --player-height: ${playerHeight(size)}px`)
        .replace('__SIM_CONFIG_JSON__', () => JSON.stringify(simConfig).replace(/</g, '\\u003c'));
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "frame-ancestors 'none'",
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/shell.css') {
      res.writeHead(200, {
        'Content-Type': 'text/css; charset=utf-8',
        'X-Frame-Options': 'DENY',
        'Cache-Control': 'no-store',
      });
      res.end(shellCssBytes);
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/shell.js') {
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'X-Frame-Options': 'DENY',
        'Cache-Control': 'no-store',
      });
      res.end(shellJsBytes);
      return;
    }

    // All API & Proxy endpoints require the random per-run token
    const providedToken = req.headers['x-tide-token'] || reqUrl.searchParams.get('token');
    if (
      !providedToken ||
      providedToken.length !== apiToken.length ||
      !crypto.timingSafeEqual(Buffer.from(providedToken), Buffer.from(apiToken))
    ) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, code: 'denied', message: 'Missing or invalid simulator token' }));
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ manifest, calls, logs, playerEvents, media }));
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/call') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: 'bad_request', message: 'Invalid JSON body' }));
        return;
      }

      const { op, data = {} } = body;
      const startedAt = Date.now();
      let reply;

      if (op === 'log') {
        addLog(data.level || 'error', data.message || '');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, value: true }));
        return;
      }

      // Chrome has already stopped them; WebKit does not.
      if (op === 'image.stop') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, value: true }));
        return;
      }

      if (op === 'fetch') {
        try {
          const val = await executeTideFetch(data, manifest, {
            cookieJar: profileSession,
            challengeCoordinator,
            headless,
            appDir,
            testOriginMap,
            mocked: Boolean(temporaryProfile),
            fetchImpl: systemNet?.fetch,
            onPlainBlock: notePlainBlock,
            openChallenge: headless ? null : ({ url }) => profileSession.openChallengeWindow({ url }),
          });
          reply = { ok: true, value: val };
          addCall({
            at: new Date().toISOString(),
            op,
            summary: `${(data.method || 'GET').toUpperCase()} ${data.url} → ${val.status}`,
            durationMs: Date.now() - startedAt,
            ok: true,
          });
        } catch (err) {
          const code = err instanceof TideFetchError ? err.code : 'internal';
          reply = { ok: false, code, message: err.message };
          addCall({
            at: new Date().toISOString(),
            op,
            summary: `${(data.method || 'GET').toUpperCase()} ${data.url || ''}`,
            durationMs: Date.now() - startedAt,
            ok: false,
            code,
            message: err.message,
          });
          addLog('warn', `tide.fetch rejected [${code}]: ${err.message}`, 'call');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
        return;
      }

      if (op === 'login') {
        const caps = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
        if (!caps.includes('login')) {
          reply = { ok: false, code: 'denied', message: 'Capability "login" is not declared in tideapp.json.' };
          addCall({ at: new Date().toISOString(), op, summary: 'missing login capability', durationMs: 0, ok: false, code: 'denied' });
          addLog('warn', 'tide.login rejected [denied]: capability "login" not declared.', 'call');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(reply));
          return;
        }
        const hosts = Array.isArray(manifest.hosts) ? manifest.hosts : [];
        let parsedUrl;
        let untilUrl = null;
        try {
          try {
            parsedUrl = new URL(data?.url);
          } catch {
            throw new TideFetchError('bad_request', `Invalid URL: ${String(data?.url)}`);
          }
          validateFetchUrlPolicy(parsedUrl, hosts);
          if (data?.until !== undefined && data?.until !== null) {
            try {
              untilUrl = new URL(data.until);
            } catch {
              throw new TideFetchError('bad_request', `Invalid until URL: ${String(data.until)}`);
            }
            validateFetchUrlPolicy(untilUrl, hosts);
          }
        } catch (err) {
          const code = err instanceof TideFetchError ? err.code : 'bad_request';
          reply = { ok: false, code, message: err.message };
          addCall({ at: new Date().toISOString(), op, summary: String(data?.url || ''), durationMs: 0, ok: false, code, message: err.message });
          addLog('warn', `tide.login rejected [${code}]: ${err.message}`, 'call');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(reply));
          return;
        }

        if (activePage) {
          reply = { ok: false, code: 'limit', message: 'A page of tide.openPage is open. The user has to close it first.' };
          addCall({ at: new Date().toISOString(), op, summary: parsedUrl.href, durationMs: 0, ok: false, code: 'limit' });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(reply));
          return;
        }

        if (headless) {
          const value = nextLogin ?? false;
          const summary = nextLogin !== null ? `${parsedUrl.href} → ${value}, as a step said`
            : temporaryProfile ? 'tide.login answered false; a step { "login": true } before it makes it answer true'
              : `tide.login skipped in headless run; run: tideapp login "${appDir}" "${parsedUrl.href}"`;
          if (nextLogin === null) addLog('warn', summary, 'call');
          nextLogin = null;
          addCall({ at: new Date().toISOString(), op, summary, durationMs: 0, ok: true });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, value }));
          return;
        }

        if (loginOpen || challengeCoordinator.active) {
          reply = { ok: false, code: 'limit', message: 'A login or verification window is already open.' };
          addCall({ at: new Date().toISOString(), op, summary: parsedUrl.href, durationMs: 0, ok: false, code: 'limit' });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(reply));
          return;
        }

        loginOpen = true;
        try {
          activeLogin = await profileSession.startLoginWindow({
            url: parsedUrl.href,
            until: untilUrl?.href ?? null,
          });
          broadcastSse('login-state', { active: true, url: parsedUrl.href, until: untilUrl?.href ?? null });
          const loggedIn = await activeLogin.promise;
          reply = { ok: true, value: loggedIn };
          addCall({
            at: new Date().toISOString(),
            op,
            summary: `${parsedUrl.href} → ${loggedIn}`,
            durationMs: Date.now() - startedAt,
            ok: true,
          });
        } catch (err) {
          reply = { ok: false, code: 'internal', message: err.message || String(err) };
          addCall({ at: new Date().toISOString(), op, summary: parsedUrl.href, durationMs: Date.now() - startedAt, ok: false, code: 'internal', message: reply.message });
          addLog('warn', `tide.login failed: ${reply.message}`, 'call');
        } finally {
          activeLogin = null;
          loginOpen = false;
          broadcastSse('login-state', { active: false });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
        return;
      }

      if (op === 'saveImage') {
        let site = '';
        let parsedUrl = null;
        let parsedReferer = null;
        try {
          if (typeof data?.url !== 'string') throw new TideFetchError('bad_request', 'Not a full address.');
          try { parsedUrl = new URL(data.url); } catch { throw new TideFetchError('bad_request', 'Not a full address.'); }
          site = parsedUrl.hostname;
          if (data?.referer !== undefined && data?.referer !== null) {
            if (typeof data.referer !== 'string') throw new TideFetchError('bad_request', 'Not a full address.');
            try { parsedReferer = new URL(data.referer); } catch { throw new TideFetchError('bad_request', 'Not a full address.'); }
          }
          if (savingImage || activePage || loginOpen || challengeCoordinator.active) {
            throw new TideFetchError('limit', 'Another page, login, verification, or image save is already in progress.');
          }
          savingImage = true;
          let bytes = 0;
          try {
            const { body } = await openDownload(
              SAVE_IMAGE,
              { url: parsedUrl.href, referer: parsedReferer?.href ?? null },
              manifest,
              { cookieJar: profileSession, testOriginMap }
            );
            for await (const chunk of body) {
              bytes += chunk.byteLength;
            }
          } finally {
            savingImage = false;
          }
          const allow = nextSaveImage ?? true;
          nextSaveImage = null;
          if (!allow) throw new TideFetchError('denied', 'Photos permission denied (simulated).');
          simulatedSavedImages += 1;
          reply = { ok: true, value: true };
          addCall({
            at: new Date().toISOString(),
            op,
            summary: `${site} (${Math.round(bytes / 1024)} KB, simulated)`,
            durationMs: Date.now() - startedAt,
            ok: true,
          });
        } catch (err) {
          const code = /^\d+$/.test(err?.code) ? 'network' : (err instanceof TideFetchError ? err.code : 'internal');
          reply = { ok: false, code, message: err.message };
          addCall({ at: new Date().toISOString(), op, summary: site || 'invalid address', durationMs: Date.now() - startedAt, ok: false, code, message: err.message });
          addLog('warn', `tide.saveImage rejected [${code}]: ${err.message}`, 'image');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
        return;
      }

      if (op === 'openPage') {
        let site = '';
        try {
          site = webAddress(data?.url).hostname;
          if (activePage) throw new TideFetchError('limit', 'A page is already open.');
          if (loginOpen || challengeCoordinator.active) throw new TideFetchError('limit', 'A login or verification window is already open.');
          simulatedPages += 1;
          reply = await new Promise(finish => {
            activePage = { finish };
            broadcastSse('page-state', { state: 'shown', site });
          });
        } catch (err) {
          reply = { ok: false, code: err instanceof TideFetchError ? err.code : 'internal', message: err.message };
        }
        // Like the phone, this names the site and no address.
        const summary = reply.ok ? `${site} → true (simulated: the site was not opened)` : site;
        addCall({ at: new Date().toISOString(), op, summary, durationMs: Date.now() - startedAt, ok: reply.ok, ...(reply.ok ? {} : { code: reply.code, message: reply.message }) });
        if (!reply.ok) addLog('warn', `tide.openPage rejected [${reply.code}]: ${reply.message}`, 'call');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
        return;
      }

      if (op === 'translate' || op === 'prepareTranslation') {
        // Neither the log nor the report has the texts, as on the phone.
        let summary = `${op === 'translate' ? `${data?.texts?.length ?? 0} text(s)` : data?.from} to ${data?.to}`;
        try {
          if (op === 'translate') {
            const items = translation.translate(data);
            const count = status => items.filter(item => item.status === status).length;
            reply = { ok: true, value: items };
            simulatedTranslations += 1;
            summary += ` → ${['translated', 'same', 'missing', 'unknown'].filter(count).map(status => `${count(status)} ${status}`).join(', ')} (simulated)`;
          } else {
            if (activePage || loginOpen || challengeCoordinator.active) throw new TranslateError('limit', 'A page, a login or a check is open.');
            reply = { ok: true, value: translation.prepare(data) };
            summary += ` → ${reply.value} (simulated)`;
          }
        } catch (err) {
          reply = { ok: false, code: err instanceof TranslateError ? err.code : 'internal', message: err.message };
          addLog('warn', `tide.${op} rejected [${reply.code}]: ${reply.message}`, 'call');
        }
        addCall({ at: new Date().toISOString(), op, summary, durationMs: Date.now() - startedAt, ok: reply.ok, ...(reply.ok ? {} : { code: reply.code, message: reply.message }) });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
        return;
      }

      if (op === 'embed.open' || op === 'embed.load' || op === 'embed.close') {
        let site = '';
        try {
          if (op === 'embed.close') {
            if (embed === data?.id) embed = null;
          } else {
            if (!manifest.capabilities?.includes?.('page')) throw new TideFetchError('denied', 'Capability "page" is not declared in tideapp.json.');
            if (op === 'embed.load' && embed !== data?.id) throw new TideFetchError('cancelled', 'The embedded page was closed.');
            let parsed;
            try { parsed = new URL(data?.url); } catch { throw new TideFetchError('bad_request', 'Not a full address.'); }
            validateFetchUrlPolicy(parsed, Array.isArray(manifest.hosts) ? manifest.hosts : []);
            site = parsed.hostname;
            if (op === 'embed.open') {
              embed = data.id;
              simulatedEmbeds += 1;
            }
          }
          reply = { ok: true, value: true };
        } catch (err) {
          reply = { ok: false, code: err instanceof TideFetchError ? err.code : 'internal', message: err.message };
        }
        const summary = reply.ok && op === 'embed.open' ? `${site}: ${data.content} (simulated: the site was not opened)` : site;
        addCall({ at: new Date().toISOString(), op, summary, durationMs: 0, ok: reply.ok, ...(reply.ok ? {} : { code: reply.code, message: reply.message }) });
        if (!reply.ok) addLog('warn', `tide.embed rejected [${reply.code}]: ${reply.message}`, 'call');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
        return;
      }

      if (op === 'cache.get' || op === 'cache.set' || op === 'cache.delete' || op === 'cache.clear') {
        if (op === 'cache.clear') {
          cacheEntries.clear();
          totalCacheBytes = 0;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, value: true }));
          return;
        }
        const key = data?.key;
        if (typeof key !== 'string' || key.length < 1 || key.length > 200) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, code: 'bad_request', message: 'A cache key is a string of 1 to 200 characters.' }));
          return;
        }
        if (op === 'cache.get') {
          const hit = cacheEntries.get(key);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, value: hit ? { text: hit.text, savedAt: hit.savedAt } : null }));
          return;
        }
        if (op === 'cache.delete') {
          const old = cacheEntries.get(key);
          if (old) {
            totalCacheBytes -= old.bytes;
            cacheEntries.delete(key);
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, value: true }));
          return;
        }
        // cache.set
        const text = data?.text;
        if (typeof text !== 'string') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, code: 'bad_request', message: 'cache.set requires a text string.' }));
          return;
        }
        const bytes = Buffer.byteLength(text, 'utf8');
        if (bytes > CACHE_MAX_ENTRY_BYTES) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, code: 'too_large', message: `Cache value (${bytes} bytes) exceeds 2 MB limit.` }));
          return;
        }
        const old = cacheEntries.get(key);
        if (old) {
          totalCacheBytes -= old.bytes;
          cacheEntries.delete(key);
        }
        cacheEntries.set(key, { text, savedAt: Date.now(), bytes });
        totalCacheBytes += bytes;
        while (totalCacheBytes > CACHE_MAX_TOTAL_BYTES && cacheEntries.size > 1) {
          const oldestKey = cacheEntries.keys().next().value;
          const oldestVal = cacheEntries.get(oldestKey);
          cacheEntries.delete(oldestKey);
          totalCacheBytes -= oldestVal.bytes;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, value: true }));
        return;
      }

      if (op === 'openURL') {
        try {
          const parsed = webAddress(data?.url);
          if (activePage) throw new TideFetchError('limit', 'A page of tide.openPage is open. The user has to close it first.');
          reply = { ok: true, value: true };
          addCall({ at: new Date().toISOString(), op, summary: parsed.href, durationMs: 0, ok: true });
        } catch (err) {
          const code = err instanceof TideFetchError ? err.code : 'internal';
          reply = { ok: false, code, message: err.message };
          addCall({ at: new Date().toISOString(), op, summary: String(data?.url || ''), durationMs: 0, ok: false, code });
          addLog('warn', `tide.openURL rejected [${code}]: ${err.message}`, 'call');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
        return;
      }

      if (op === 'player.open' || op === 'player.go' || op === 'player.seek' || op === 'player.close') {
        const caps = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
        if (!caps.includes('player')) {
          reply = { ok: false, code: 'denied', message: 'Capability "player" is not declared in tideapp.json.' };
          addCall({ at: new Date().toISOString(), op, summary: 'missing player capability', durationMs: 0, ok: false, code: 'denied' });
          addLog('warn', `${op} rejected [denied]: capability "player" not declared.`, 'call');
        } else if (op === 'player.open' && data.audio !== undefined && typeof data.audio !== 'boolean') {
          reply = { ok: false, code: 'bad_request', message: 'player.open: audio must be a boolean.' };
          addCall({ at: new Date().toISOString(), op, summary: 'invalid audio flag', durationMs: 0, ok: false, code: 'bad_request' });
          addLog('warn', `${op} rejected [bad_request]: audio must be a boolean.`, 'call');
        } else if (op === 'player.seek' && (typeof data?.position !== 'number' || !Number.isFinite(data.position) || data.position < 0)) {
          reply = { ok: false, code: 'bad_request', message: 'player.seek needs a non-negative number of seconds.' };
          addCall({ at: new Date().toISOString(), op, summary: 'invalid seek position', durationMs: 0, ok: false, code: 'bad_request' });
          addLog('warn', `${op} rejected [bad_request]: invalid seek position.`, 'call');
        } else {
          reply = { ok: true, value: true };
          const summary =
            op === 'player.open'
              ? `${data.title || ''} (${data.titles?.length ?? 0} eps, start #${(data.index ?? 0) + 1}${data.audio === true ? ', audio' : ''})`
              : op === 'player.go'
                ? `episode #${(data.index ?? 0) + 1}`
                : op === 'player.seek'
                  ? `seek ${data.position.toFixed(1)}s`
                  : 'close';
          addCall({ at: new Date().toISOString(), op, summary, durationMs: 0, ok: true });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, code: 'bad_request', message: `Unknown op: ${op}` }));
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/resolve-embed') {
      try {
        const { embed, referer } = await readJsonBody(req);
        const found = await embedResolver.resolve(embed, referer);
        const reg = registerMediaSource(found);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ...reg, resolveMs: found.resolveMs, cached: found.cached }));
      } catch (err) {
        addLog('error', `Embed resolution failed: ${err.message}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: 'network', message: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/register-media') {
      try {
        const { url, referer = '' } = await readJsonBody(req);
        const reg = registerMediaSource({ url, referer });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ...reg }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, message: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/cache/clear') {
      cacheEntries.clear();
      totalCacheBytes = 0;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/login/resolve') {
      try {
        const body = await readJsonBody(req);
        if (activeLogin) {
          if (body?.action === 'complete') activeLogin.complete();
          else activeLogin.cancel();
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      }
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/page') {
      actOnPage(await readJsonBody(req).then(body => body?.action, () => null));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/theme') {
      try {
        const body = await readJsonBody(req);
        simDark = Boolean(body?.dark);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, dark: simDark }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      }
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/language') {
      const wanted = await readJsonBody(req).then(body => body?.locale, () => null);
      const ok = isLanguageTag(wanted);
      if (ok) {
        // Tide starts again when its language changes, so the mini app does too.
        locale = wanted;
        manifest = localizeManifest(rawManifest(), i18n, locale);
        broadcastSse('manifest', manifest);
        broadcastSse('languages', languages());
        broadcastSse('reload', { at: Date.now(), language: locale });
      }
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok, locale }));
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/api/player-event') {
      try {
        const evt = await readJsonBody(req);
        playerEvents.push({ at: new Date().toISOString(), ...evt });
        if (playerEvents.length > 500) playerEvents.shift();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      }
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && reqUrl.pathname === '/proxy/media') {
      const sid = reqUrl.searchParams.get('sid') || '';
      const targetRaw = reqUrl.searchParams.get('url') || '';
      const srcMeta = mediaSources.get(sid);
      if (!srcMeta) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Unknown media source');
        return;
      }
      let targetUrl;
      try {
        targetUrl = new URL(targetRaw);
        if (targetUrl.protocol !== 'https:' && targetUrl.protocol !== 'http:') {
          throw new Error('Bad protocol');
        }
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Invalid media URL');
        return;
      }

      const upstreamHeaders = {
        'User-Agent': srcMeta.userAgent || DEFAULT_MEDIA_UA,
      };
      if (srcMeta.referer) upstreamHeaders.Referer = srcMeta.referer;
      // A playlist is rewritten, so a part of it is no use, and its ranges no longer fit: it is always asked for as a whole.
      if (req.headers.range && !isHlsPlaylist(targetUrl.href)) upstreamHeaders.Range = req.headers.range;
      if (Array.isArray(srcMeta.cookies) && srcMeta.cookies.length > 0) {
        const cookiePairs = srcMeta.cookies
          .filter(c => targetUrl.hostname === c.domain.replace(/^\./, '') || targetUrl.hostname.endsWith('.' + c.domain.replace(/^\./, '')))
          .map(c => `${c.name}=${c.value}`);
        if (cookiePairs.length > 0) upstreamHeaders.Cookie = cookiePairs.join('; ');
      }

      const ac = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) ac.abort();
      };
      req.on('close', onClose);
      res.on('close', onClose);

      const startedAt = Date.now();
      try {
        const init = { method: req.method, headers: upstreamHeaders, signal: ac.signal };
        const load = () => testOriginMap
          ? fetchThroughMap(testOriginMap, targetUrl.href, init)
          : fetch(targetUrl.href, { ...init, redirect: 'follow' }).then(response => ({ response, url: response.url }));
        // A connection that could not be made gets a second try, as in a real player.
        const ask = () => load().catch(err => {
          if (ac.signal.aborted) throw err;
          return load();
        });
        const isPlaylist = ({ response, url }) =>
          req.method === 'GET' && response.ok && isHlsPlaylist(url || targetUrl.href, response.headers.get('content-type') || '');
        let answer = await ask();
        if (upstreamHeaders.Range && answer.response.status === 206 && isPlaylist(answer)) {
          // Only the answer shows that it is a playlist: its type, or the address it was redirected to.
          delete upstreamHeaders.Range;
          await answer.response.body?.cancel().catch(() => {});
          answer = await ask();
        }
        const upstream = answer.response;
        const finalUrl = answer.url || targetUrl.href;
        addMedia(targetUrl.href, startedAt, upstream.status);

        if (isPlaylist(answer)) {
          const text = await upstream.text();
          const rewritten = rewriteHlsPlaylist(
            text,
            finalUrl,
            abs => `/proxy/media?token=${encodeURIComponent(apiToken)}&sid=${encodeURIComponent(sid)}&url=${encodeURIComponent(abs)}`
          );
          const buf = Buffer.from(rewritten, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
            'Content-Length': String(buf.length),
            'Cache-Control': 'no-store',
          });
          res.end(buf);
          return;
        }

        const outHeaders = { 'Cache-Control': 'no-store' };
        for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
          // `fetch` has unpacked the body, so the size of the packed one would cut it off.
          if (h === 'content-length' && upstream.headers.has('content-encoding')) continue;
          const v = upstream.headers.get(h);
          if (v) outHeaders[h] = v;
        }
        res.writeHead(upstream.status, outHeaders);
        if (req.method === 'HEAD' || !upstream.body) {
          res.end();
          return;
        }
        const stream = Readable.fromWeb(upstream.body);
        stream.on('error', () => {
          if (!res.writableEnded) res.destroy();
        });
        stream.pipe(res);
      } catch (err) {
        if (ac.signal.aborted || err?.name === 'AbortError') return;
        addMedia(targetUrl.href, startedAt, 0, err.cause?.message || err.message);
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`Media proxy error: ${err.message}`);
        } else if (!res.writableEnded) {
          res.destroy();
        }
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  });

  await new Promise((resolve, reject) => {
    appServer.once('error', reject);
    appServer.listen(0, '127.0.0.1', () => {
      appPort = appServer.address().port;
      appOrigin = `http://127.0.0.1:${appPort}`;
      resolve();
    });
  });

  await new Promise((resolve, reject) => {
    shellServer.once('error', reject);
    shellServer.listen(port, '127.0.0.1', () => {
      shellPort = shellServer.address().port;
      shellOrigin = `http://127.0.0.1:${shellPort}`;
      resolve();
    });
  });

  // Watch files for live reload
  let watcher = null;
  let reloadTimer = null;
  if (watchFiles) {
    try {
      watcher = fs.watch(appDir, { recursive: true }, (_event, filename) => {
        if (filename && filename.split(path.sep).some(seg => seg.startsWith('.'))) return;
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          try {
            if (fs.existsSync(manifestPath)) {
              i18n = readI18n();
              manifest = localizeManifest(rawManifest(), i18n, locale);
              broadcastSse('manifest', manifest);
              broadcastSse('languages', languages());
            }
          } catch (err) {
            addLog('error', `Invalid tideapp.json after edit: ${err.message}`);
          }
          broadcastSse('reload', { at: Date.now(), file: filename || '' });
        }, 120);
      });
    } catch {
      // recursive watch fallback not needed on unsupported FS
    }
  }

  return {
    appOrigin,
    shellOrigin,
    apiToken,
    registerMediaSource,
    setNextLogin: value => { nextLogin = value; },
    setSaveImage: value => { nextSaveImage = value; },
    setTranslation: step => translation.set(step),
    getState: () => ({ manifest, locale, calls: [...calls], verificationCalls, blockedCalls, simulatedPages, simulatedEmbeds, simulatedTranslations, simulatedSavedImages, logs: [...logs], playerEvents: [...playerEvents], media: [...media] }),
    async close() {
      clearTimeout(reloadTimer);
      try { watcher?.close(); } catch {}
      for (const s of sseClients) {
        try { s.end(); } catch {}
      }
      sseClients.clear();
      await embedResolver.dispose();
      systemNet?.close();
      if (activeLogin) activeLogin.cancel();
      actOnPage('end');
      await challengeCoordinator.close();
      await profileSession.close().catch(() => {});
      temporaryProfile?.remove();
      await Promise.all([
        new Promise(r => appServer.close(() => r())),
        new Promise(r => shellServer.close(() => r())),
      ]);
    },
  };
}

function openBrowserUrl(url) {
  if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else if (process.platform === 'win32') {
    execFile('cmd', ['/c', 'start', '', url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

export async function startDevCommand({ dir, port = 0, dark = false, lang = undefined, open = false, size = undefined, testOriginMap = null, net = 'node' }) {
  const srv = await startSimulatorServer({ dir, port, dark, lang, size, testOriginMap, net, watchFiles: true, onWait: message => console.log(message) });
  console.log(`Tide Mini App Simulator`);
  console.log(`  Shell UI:   ${srv.shellOrigin}/`);
  console.log(`  App Origin: ${srv.appOrigin}/`);
  if (testOriginMap) {
    console.log(`  Mock data:  ${describeOriginMap(testOriginMap)}`);
    console.log('              with a temporary profile, without your logins. Pictures (<img>) are loaded by your browser, from the real site, except those of tide.image; tide.file is mapped too.');
  }
  if (net === 'system') console.log('  Network:    the one of macOS, as on the phone, for tide.fetch');
  console.log(`Press Ctrl+C to stop.`);

  if (open) {
    openBrowserUrl(`${srv.shellOrigin}/`);
  }

  const shutdown = async () => {
    await srv.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  process.once('SIGHUP', shutdown);
}
