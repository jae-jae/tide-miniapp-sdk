import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const activeClients = new Set();
let hooksInstalled = false;

function installExitHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  const cleanupAll = () => {
    for (const client of [...activeClients]) {
      try {
        client.forceCleanupSync();
      } catch {
        // ignore
      }
    }
  };
  process.on('exit', cleanupAll);
}

/**
 * Discovers Chrome, Chromium, or Edge on macOS, Windows, and Linux.
 * Respects process.env.CHROME_PATH if set.
 */
export function findChrome() {
  const override = process.env.CHROME_PATH;
  if (override) {
    if (!fs.existsSync(override)) {
      throw new Error(`CHROME_PATH does not exist: ${override}`);
    }
    return override;
  }

  const candidates = [];
  const home = os.homedir();

  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      path.join(home, 'Applications/Chromium.app/Contents/MacOS/Chromium'),
      path.join(home, 'Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')
    );
  } else if (process.platform === 'win32') {
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(local, 'Chromium', 'Application', 'chrome.exe')
    );
  } else {
    const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    const bins = [
      'google-chrome',
      'google-chrome-stable',
      'chromium',
      'chromium-browser',
      'microsoft-edge',
      'microsoft-edge-stable',
    ];
    for (const dir of pathDirs) {
      for (const b of bins) candidates.push(path.join(dir, b));
    }
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
      '/snap/bin/chromium'
    );
  }

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }

  throw new Error(
    'Could not find Chrome, Chromium, or Edge. Install Google Chrome or set CHROME_PATH=/path/to/chrome.'
  );
}

const DEFAULT_CDP_TIMEOUT_MS = 15_000;

export class CDPClient {
  constructor(proc, ws, userDataDir, ownsUserDataDir, ownsProcess = true) {
    this.proc = proc;
    this.ws = ws;
    this.userDataDir = userDataDir;
    this.ownsUserDataDir = ownsUserDataDir;
    this.ownsProcess = ownsProcess;
    this._nextId = 1;
    this._pending = new Map();
    this._listeners = new Map();
    this._closed = false;

    ws.addEventListener('message', event => {
      let msg;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'));
      } catch {
        return;
      }
      if (msg.id !== undefined) {
        const entry = this._pending.get(msg.id);
        if (entry) {
          this._pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message} (${msg.error.code})`));
          } else {
            entry.resolve(msg.result || {});
          }
        }
      } else if (msg.method) {
        const set = this._listeners.get(msg.method);
        if (set) {
          for (const fn of [...set]) {
            try {
              fn(msg.params || {}, msg.sessionId);
            } catch {
              // ignore listener exceptions
            }
          }
        }
      }
    });

    const onSocketClosed = () => {
      this._rejectAllPending('CDP WebSocket closed.');
    };
    ws.addEventListener('close', onSocketClosed);
    ws.addEventListener('error', onSocketClosed);
  }

  _rejectAllPending(reason) {
    for (const entry of this._pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    this._pending.clear();
  }

  send(method, params = {}, sessionId = undefined, { timeoutMs = DEFAULT_CDP_TIMEOUT_MS } = {}) {
    if (this._closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP socket not open for ${method}`));
    }
    const id = this._nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;

    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            if (this._pending.delete(id)) {
              reject(new Error(`CDP ${method} timed out after ${timeoutMs} ms`));
            }
          }, timeoutMs)
        : null;
      this._pending.set(id, { resolve, reject, method, timer });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(err);
      }
    });
  }

  on(eventName, handler) {
    let set = this._listeners.get(eventName);
    if (!set) {
      set = new Set();
      this._listeners.set(eventName, set);
    }
    set.add(handler);
    return () => this.off(eventName, handler);
  }

  off(eventName, handler) {
    this._listeners.get(eventName)?.delete(handler);
  }

  forceCleanupSync() {
    this._closed = true;
    activeClients.delete(this);
    this._rejectAllPending('CDP client force closed.');
    try {
      this.ws?.close();
    } catch {}
    if (this.ownsProcess && this.proc && this.proc.exitCode === null && !this.proc.killed) {
      try {
        this.proc.kill('SIGKILL');
      } catch {}
    }
    if (this.ownsUserDataDir && this.userDataDir) {
      try {
        fs.rmSync(this.userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
      } catch {}
    }
  }

  async close({ browserCloseTimeoutMs = 1500, killTimeoutMs = 1200 } = {}) {
    if (this._closed) return;
    this._closed = true;
    activeClients.delete(this);
    this._rejectAllPending('CDP client closed.');

    if (this.ownsProcess) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          await Promise.race([
            this._sendRawClose(),
            new Promise(r => setTimeout(r, browserCloseTimeoutMs)),
          ]);
        }
      } catch {}
    }
    try {
      this.ws.close();
    } catch {}

    if (this.ownsProcess && this.proc && this.proc.exitCode === null) {
      await new Promise(resolve => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(termTimer);
          clearTimeout(killTimer);
          resolve();
        };
        const termTimer = setTimeout(() => {
          try {
            this.proc.kill('SIGKILL');
          } catch {}
          // Never let a stuck child process keep the event loop alive
          try { this.proc.unref(); } catch {}
          setTimeout(finish, 150);
        }, killTimeoutMs);
        const killTimer = setTimeout(finish, killTimeoutMs + 400);
        this.proc.once('exit', finish);
        if (this.proc.exitCode !== null) {
          finish();
          return;
        }
        try {
          this.proc.kill('SIGTERM');
        } catch {
          finish();
        }
      });
    }

    if (this.ownsUserDataDir && this.userDataDir) {
      try {
        fs.rmSync(this.userDataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
      } catch {}
    }
  }

  _sendRawClose() {
    return new Promise(resolve => {
      if (this.ws.readyState !== WebSocket.OPEN) return resolve();
      const id = this._nextId++;
      let done = false;
      const onMsg = ev => {
        try {
          const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
          if (msg.id === id) cleanup();
        } catch {}
      };
      const cleanup = () => {
        if (done) return;
        done = true;
        this.ws.removeEventListener('message', onMsg);
        resolve();
      };
      this.ws.addEventListener('message', onMsg);
      try {
        this.ws.send(JSON.stringify({ id, method: 'Browser.close', params: {} }));
      } catch {
        cleanup();
      }
      if (this.proc) this.proc.once('exit', cleanup);
    });
  }
}

export async function connectToChrome(wsUrl, { userDataDir = null, timeoutMs = 4000 } = {}) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error('Timed out connecting to Chrome CDP WebSocket.'));
    }, timeoutMs);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', err => { clearTimeout(timer); reject(err?.error || new Error('WebSocket error')); }, { once: true });
  });
  const client = new CDPClient(null, ws, userDataDir, false, false);
  return client;
}

export async function launchChrome({ headless = true, userDataDir, windowSize, initialUrl, extraArgs = [], timeoutMs = 20000 } = {}) {
  installExitHooks();
  const chromePath = findChrome();
  const ownsUserDataDir = !userDataDir;
  const profileDir = userDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'tide-chrome-'));

  const args = [
    ...(headless
      ? [
          '--headless=new',
          '--mute-audio',
          '--autoplay-policy=no-user-gesture-required',
          '--disable-accelerated-video-decode',
        ]
      : []),
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-default-apps',
    ...(windowSize ? [`--window-size=${windowSize}`] : []),
    ...extraArgs,
    ...(initialUrl ? [initialUrl] : []),
  ];

  const proc = spawn(chromePath, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  let stderrBuf = '';
  let wsUrl;

  try {
    wsUrl = await new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        proc.stderr.off('data', onData);
        proc.off('error', onError);
        proc.off('exit', onExit);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`Timed out waiting for Chrome DevTools endpoint. stderr:\n${stderrBuf}`));
      }, timeoutMs);

      const onData = chunk => {
        stderrBuf += chunk.toString('utf8');
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match && !settled) {
          settled = true;
          cleanup();
          resolve(match[1]);
        }
      };
      const onError = err => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const onExit = code => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`Chrome exited prematurely (${code}). stderr:\n${stderrBuf}`));
      };

      proc.stderr.on('data', onData);
      proc.once('error', onError);
      proc.once('exit', onExit);
    });
  } catch (err) {
    try { proc.kill('SIGKILL'); } catch {}
    if (ownsUserDataDir) fs.rmSync(profileDir, { recursive: true, force: true });
    throw err;
  }

  const ws = new WebSocket(wsUrl);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error('Timed out connecting to Chrome CDP WebSocket.'));
      }, 5000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', err => { clearTimeout(timer); reject(err?.error || new Error('WebSocket error')); }, { once: true });
    });
  } catch (err) {
    try { proc.kill('SIGKILL'); } catch {}
    if (ownsUserDataDir) fs.rmSync(profileDir, { recursive: true, force: true });
    throw err;
  }

  const client = new CDPClient(proc, ws, profileDir, ownsUserDataDir, true);
  activeClients.add(client);
  return client;
}

export function launchHeadlessChrome(opts = {}) {
  return launchChrome({ ...opts, headless: true });
}

export function launchVisibleChrome(opts = {}) {
  return launchChrome({ ...opts, headless: false });
}
