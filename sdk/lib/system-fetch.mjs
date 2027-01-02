import { spawn } from 'node:child_process';
import path from 'node:path';

/**
 * `--net system`: `tide.fetch` through the network of macOS (URLSession), which is also what Tide uses on the phone. Some sites answer Node with a
 * plain 403 and URLSession normally. Nothing is imitated: it is the system's own client, with the user agent the simulator always sends.
 *
 * One call is one request. A redirect comes back as it is and is never followed here, and no cookies, cache or passwords of the system are used:
 * which sites may be asked, every hop, cookies, the timeout and the size stay with fetch-proxy.mjs.
 */

export const NETS = ['node', 'system'];
const BRIDGE = path.join(import.meta.dirname, 'system-fetch.jxa.js');

/** Reads the value of `--net`. */
export function parseNet(value, platform = process.platform) {
  if (value === undefined) return 'node';
  if (!NETS.includes(value)) throw new Error('--net is "node" (the default) or "system": --net system');
  if (value === 'system' && platform !== 'darwin') throw new Error('--net system needs macOS: it uses the network of the system, as Tide does on the phone. Leave it out here.');
  return value;
}

/** URLSession gives several `Set-Cookie` as one text, and the dates in it have commas too. */
export const splitSetCookie = value => value.split(/,(?=\s*[^\s;,=]+=)/).map(one => one.trim()).filter(Boolean);

/** A header can only hold bytes. */
const asBytes = value => /[^\x00-\xff]/.test(value) ? Buffer.from(value, 'utf8').toString('latin1') : value;

function headersFrom(fields) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(fields ?? {})) {
    const values = name.toLowerCase() === 'set-cookie' ? splitSetCookie(String(value)) : [String(value)];
    for (const one of values) {
      try { headers.append(name, asBytes(one)); } catch { /* not a header */ }
    }
  }
  return headers;
}

/** A `fetch` for `internal.fetchImpl` in fetch-proxy.mjs: `{ status, headers, body }` of one request. `close()` ends the ones under way. */
export function createSystemFetch({ platform = process.platform } = {}) {
  parseNet('system', platform);
  const running = new Set();
  const stopAll = () => { for (const child of running) child.kill('SIGKILL'); };
  process.on('exit', stopAll);

  const systemFetch = (url, { method = 'GET', headers = {}, body, signal } = {}) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', BRIDGE], { stdio: ['pipe', 'pipe', 'pipe'] });
    running.add(child);

    let head = Buffer.alloc(0);
    let answered = false;
    let complaint = '';
    let stream = null;
    const stop = () => child.kill('SIGKILL');
    /** Before the answer the call fails, afterwards the reading of its body. */
    const fail = error => {
      if (!answered) reject(error);
      else { try { stream.error(error); } catch { /* ended or cancelled */ } }
      stop();
    };
    const onAbort = () => fail(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });

    const pass = chunk => {
      if (!chunk.length) return;
      try { stream.enqueue(chunk); } catch { return stop(); }
      if (stream.desiredSize <= 0) child.stdout.pause();
    };
    child.stdout.on('data', chunk => {
      if (answered) return pass(chunk);
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf(10);
      if (end === -1) return;
      let answer;
      try { answer = JSON.parse(head.subarray(0, end).toString('utf8')); } catch { return fail(new Error('The network of macOS gave no answer that can be read.')); }
      const rest = head.subarray(end + 1);
      const body = new ReadableStream({
        start: controller => { stream = controller; },
        pull: () => { child.stdout.resume(); },
        cancel: stop,
      }, new ByteLengthQueuingStrategy({ highWaterMark: 256 * 1024 }));
      answered = true;
      resolve({ status: answer.status, headers: headersFrom(answer.headers), body });
      pass(rest);
    });
    child.stderr.on('data', chunk => { if (complaint.length < 2000) complaint += chunk; });
    child.on('error', fail);
    child.on('close', code => {
      running.delete(child);
      signal?.removeEventListener('abort', onAbort);
      if (code !== 0 || !answered) return fail(new Error(complaint.trim() || 'The network of macOS ended without an answer.'));
      try { stream.close(); } catch { /* cancelled */ }
    });

    // Not as arguments: everyone on the computer can read those, and cookies are in here.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ url, method, headers, body: body === undefined || body === null ? null : Buffer.from(body).toString('base64') }));
  });

  return {
    fetch: systemFetch,
    close() {
      process.off('exit', stopAll);
      stopAll();
    },
  };
}
