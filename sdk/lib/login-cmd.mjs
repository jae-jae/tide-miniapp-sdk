import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { hostMatchesAny } from './manifest.mjs';
import { ProfileSession } from './profile.mjs';

function isLoopbackHttp(parsed) {
  return (
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
  );
}

function validateLoginCliUrl(raw, hosts, label) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${label}: ${raw}`);
  }
  if (isLoopbackHttp(parsed)) return parsed;
  if (parsed.protocol !== 'https:' || (parsed.port !== '' && parsed.port !== '443')) {
    throw new Error(`${label} must be HTTPS on port 443 (got ${parsed.href}).`);
  }
  if (hosts.length > 0 && !hostMatchesAny(parsed.hostname, hosts)) {
    throw new Error(`Host "${parsed.hostname}" is not declared in tideapp.json hosts.`);
  }
  return parsed;
}

export async function runLoginCommand({ dir, url, until = null, profileDir = undefined, testOriginMap = null } = {}) {
  const appDir = path.resolve(dir);
  const manifestPath = path.join(appDir, 'tideapp.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing tideapp.json in ${appDir}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const hosts = Array.isArray(manifest.hosts) ? manifest.hosts : [];

  const targetUrl = validateLoginCliUrl(url, hosts, 'URL');
  const untilUrl = until ? validateLoginCliUrl(until, hosts, 'until URL') : null;

  const session = new ProfileSession({ profileDir, testOriginMap });
  let handle = null;
  let rl = null;

  const cleanup = async () => {
    try { rl?.close(); } catch {}
    await session.close().catch(() => {});
  };

  const onSig = async () => {
    handle?.cancel();
    await cleanup();
    process.exit(130);
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);

  try {
    handle = await session.startLoginWindow({
      url: targetUrl.href,
      until: untilUrl?.href ?? null,
    });

    console.log(`Opened Chrome profile (${session.profileDir}) at ${targetUrl.href}`);
    if (untilUrl) {
      console.log(`Waiting until address starts with ${untilUrl.href} (close window to cancel)...`);
    } else {
      console.log('Complete login or site verification in Chrome, then close the window or press Enter here.');
    }

    if (!untilUrl && process.stdin.readable) {
      rl = readline.createInterface({ input: process.stdin });
      rl.on('line', () => {
        handle?.complete();
      });
    }

    const ok = await handle.promise;
    if (untilUrl && !ok) {
      console.error('Login cancelled (window closed before reaching target URL).');
      return 1;
    }
    console.log(untilUrl ? `Login completed (reached ${untilUrl.href}).` : 'Browser window closed; profile saved.');
    return 0;
  } finally {
    process.off('SIGINT', onSig);
    process.off('SIGTERM', onSig);
    await cleanup();
  }
}
