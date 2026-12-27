import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packPackage } from './pack.mjs';

/** Talks to Tide's dev mode on a phone or tablet: More → Mini Apps → Dev Mode shows the address. */
export class DeviceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** The address as copied, also inside the sentence that Tide's button copies. */
export function deviceAddress(text) {
  const found = String(text ?? '').match(/(?:https?:\/\/)?(\d{1,3}(?:\.\d{1,3}){3}|localhost)(:\d+)\/([a-z0-9]+)/i);
  if (!found) {
    throw new DeviceError('bad_request',
      'Give the whole address with --to (or in TIDEAPP_DEVICE), such as http://192.168.1.20:8787/abcd…  Tide shows it in More → Mini Apps → Dev Mode.');
  }
  return `http://${found[1]}${found[2]}/${found[3]}`;
}

const UNREACHABLE = `Cannot reach Tide on the device. Check that
  - Tide is open on the device, unlocked, with dev mode on (More → Mini Apps → Dev Mode)
  - the address is still the one shown there
  - the device and this computer are on the same network (no guest Wi-Fi, no VPN in between)
  - on a Mac, the app this runs in is allowed in System Settings → Privacy & Security → Local Network`;

export class Device {
  constructor(address) {
    this.address = deviceAddress(address);
  }

  async request(route, { signal, timeout = 40_000, ...init } = {}) {
    let res;
    try {
      const limit = AbortSignal.timeout(timeout);
      res = await fetch(`${this.address}/${route}`, { ...init, signal: signal ? AbortSignal.any([signal, limit]) : limit });
      if (res.ok) return res.headers.get('content-type')?.startsWith('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
      const body = await res.json().catch(() => ({}));
      throw new DeviceError(body.code ?? 'internal', body.message ?? `The device answered HTTP ${res.status}.`);
    } catch (error) {
      if (error instanceof DeviceError || signal?.aborted) throw error;
      throw new DeviceError('unreachable', UNREACHABLE);
    }
  }

  status() { return this.request('status', { timeout: 10_000 }); }
  screenshot() { return this.request('screenshot', { timeout: 20_000 }); }
  log({ after = 0, wait = 0, signal } = {}) { return this.request(`log?after=${after}&wait=${wait}`, { signal }); }
  /** The first time, this lasts until the user has agreed on the device. */
  push(zip) { return this.request('app', { method: 'POST', body: zip, timeout: 150_000 }); }
}

/** Checks and packs a folder, or reads a finished package. */
export function packageBytes(target) {
  const full = path.resolve(target);
  if (!fs.existsSync(full)) throw new DeviceError('bad_request', `Not found: ${target}`);
  if (!fs.statSync(full).isDirectory()) return { bytes: fs.readFileSync(full), report: null };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tideapp-push-'));
  try {
    const out = path.join(work, 'app.tideapp');
    const res = packPackage(full, out);
    return { bytes: res.ok ? fs.readFileSync(out) : null, report: res.report };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

export function formatLine(line) {
  const time = String(line.time).slice(11, 23);
  return `${time} [${line.level}] ${String(line.message).replaceAll('\n', '\n    ')}`;
}

/** Prints what the device logs after `after`, for `seconds` or until `signal`. Returns the last number. */
export async function followLog(device, { after = 0, seconds = Infinity, signal, print = console.log, onReturn }) {
  const end = Date.now() + seconds * 1000;
  let lost = false;
  while (!signal?.aborted && Date.now() < end) {
    try {
      const { lines, next } = await device.log({ after, wait: Math.min(20, Math.max(0, (end - Date.now()) / 1000)), signal });
      if (lost) { print('(connected again)'); onReturn?.(); }
      lost = false;
      for (const line of lines) print(formatLine(line));
      after = next;
    } catch (error) {
      if (signal?.aborted) break;
      if (error.code !== 'unreachable' || seconds !== Infinity) throw error;
      // The phone was locked or shows another app. It goes on when Tide is back.
      if (!lost) print('(no connection: is Tide open on the device?)');
      lost = true;
      await new Promise(done => setTimeout(done, 1500));
    }
  }
  return after;
}

export async function runPush({ target, to, watch = false, seconds = 3, format, print = console.log, signal }) {
  const device = new Device(to);
  const push = async () => {
    const { bytes, report } = packageBytes(target);
    if (report && (!bytes || report.warnings.length)) print(format(report, target));
    if (!bytes) return null;
    // Only the first push waits for the user.
    const hint = setTimeout(() => print('Waiting for the user: look at the device and agree to install it.'), 1500);
    try {
      const res = await device.push(bytes);
      print(`Pushed ${res.name} (${res.id}) v${res.version}. It is open on the device.`);
      return res;
    } finally {
      clearTimeout(hint);
    }
  };

  const first = await push();
  if (!watch) {
    if (!first) return 1;
    await followLog(device, { after: first.log, seconds, print });
    return 0;
  }

  print('Watching for changes. Stop with Ctrl-C.');
  let timer = null;
  let running = false;
  let again = false;
  let missed = false;
  const update = async () => {
    if (running) { again = true; return; }
    running = true;
    do {
      again = false;
      try {
        await push();
        missed = false;
      } catch (error) {
        missed = error.code === 'unreachable';
        print(missed ? 'Changed. It goes to the device when Tide is open there again.' : `Error: ${error.message}`);
      }
    } while (again && !signal?.aborted);
    running = false;
  };
  const watcher = fs.watch(path.resolve(target), { recursive: true }, (_event, name) => {
    if (name && name.split(path.sep).some(part => part.startsWith('.') || part === 'node_modules')) return;
    clearTimeout(timer);
    timer = setTimeout(update, 300);
  });
  try {
    await followLog(device, { after: first?.log ?? (await device.status()).log, signal, print, onReturn: () => { if (missed) update(); } });
  } finally {
    clearTimeout(timer);
    watcher.close();
  }
  return 0;
}
