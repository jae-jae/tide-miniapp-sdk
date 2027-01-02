import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkPackage, loadPackageFiles } from './manifest.mjs';
import { DEV_FILES, packPackage } from './pack.mjs';

export const FEED_FILE = 'apps.json';
export const FEED_LIMITS = { apps: 50, name: 40, description: 200 };

/** The mini apps in `sources`: app folders, .tideapp files, or folders that hold them. */
export function findApps(sources) {
  const found = [];
  for (const source of sources) {
    const target = path.resolve(source);
    if (!fs.existsSync(target)) throw new Error(`Not found: ${source}`);
    if (isApp(target)) {
      found.push(target);
      continue;
    }
    if (!fs.statSync(target).isDirectory()) throw new Error(`Not a mini app: ${source}`);
    const inside = fs.readdirSync(target).filter(name => !name.startsWith('.')).sort()
      .map(name => path.join(target, name)).filter(isApp);
    if (!inside.length) throw new Error(`No mini apps in ${source}`);
    found.push(...inside);
  }
  return [...new Set(found)];
}

function isApp(target) {
  return fs.statSync(target).isDirectory()
    ? fs.existsSync(path.join(target, 'tideapp.json'))
    : target.endsWith('.tideapp');
}

function packageFilesEqual(target, existingZipPath) {
  const src = loadPackageFiles(target);
  const dst = loadPackageFiles(existingZipPath);
  if (src.kind === 'dir') {
    for (const devFile of DEV_FILES) src.files.delete(devFile);
  }
  if (src.files.size !== dst.files.size) return false;
  for (const [key, buf] of src.files) {
    const other = dst.files.get(key);
    if (!other || !buf.equals(other)) return false;
  }
  return true;
}

/**
 * Writes the packages and the list of a subscription into `outDir`.
 * Package names carry the version, so a cache on the way never serves an old one for a new version.
 */
export function buildFeed(sources, { outDir, name, description, keepExisting = false } = {}) {
  const dir = path.resolve(outDir);
  const listPath = path.join(dir, FEED_FILE);
  const previous = readPrevious(listPath);
  const title = (name ?? previous?.name ?? '').trim();
  if (!title || [...title].length > FEED_LIMITS.name) {
    throw new Error(`The subscription needs a name of 1–${FEED_LIMITS.name} characters: --name "My mini apps"`);
  }
  const about = (description ?? previous?.description ?? '').trim();
  if ([...about].length > FEED_LIMITS.description) {
    throw new Error(`The description is longer than ${FEED_LIMITS.description} characters`);
  }

  // The apps from the last list that are not built this time would vanish from it, so the caller hears about them.
  const targets = findApps(sources.filter(source => path.resolve(source) !== dir));
  if (targets.length > FEED_LIMITS.apps) throw new Error(`A subscription holds at most ${FEED_LIMITS.apps} mini apps`);
  const reports = targets.map(target => ({ target, report: checkPackage(target) }));
  const failed = reports.filter(({ report }) => !report.ok);
  if (failed.length) return { ok: false, failed };
  const ids = new Map();
  for (const { target, report } of reports) {
    const { id } = report.manifest;
    if (ids.has(id)) throw new Error(`${id} is in both ${ids.get(id)} and ${target}`);
    ids.set(id, target);
  }

  fs.mkdirSync(dir, { recursive: true });
  const warnings = [];
  const reused = [];
  const apps = reports.map(({ target, report }) => {
    const { id, version, name: appName } = report.manifest;
    const file = `${id}-${version}.tideapp`;
    const out = path.join(dir, file);
    if (keepExisting && fs.existsSync(out)) {
      if (!fs.statSync(out).isFile()) {
        throw new Error(`Existing path ${file} is not a valid package file for ${id} v${version}.`);
      }
      const existingReport = checkPackage(out);
      if (!existingReport.ok || existingReport.manifest?.id !== id || existingReport.manifest?.version !== version) {
        throw new Error(`Existing package ${file} is invalid or does not match ${id} v${version}.`);
      }
      if (!packageFilesEqual(target, out)) {
        warnings.push(`${id} source files differ from existing ${file} (kept existing package). Raise "version" in tideapp.json to publish the changes.`);
      }
      reused.push(id);
    } else if (fs.statSync(target).isDirectory()) {
      packPackage(target, out);
    } else if (target !== out) {
      fs.copyFileSync(target, out);
    }
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex');
    const before = previous?.apps?.find(app => app.id === id);
    if (before?.version === version && before.sha256 && before.sha256 !== sha256) {
      warnings.push(`${id} changed but is still ${version}. Raise "version" in its tideapp.json, or phones that have it will not update.`);
    }
    return { id, version, name: appName, ...(report.names && { names: report.names }), url: file, sha256 };
  });
  for (const app of previous?.apps ?? []) {
    if (!ids.has(app.id)) warnings.push(`${app.id} was in the last list and is not in this one. Phones that have it keep it, without updates.`);
  }
  const feed = { tideapps: 1, name: title, ...(about && { description: about }), apps };
  fs.writeFileSync(listPath, `${JSON.stringify(feed, null, 2)}\n`);
  return { ok: true, feed, listPath, warnings, reused };
}

function readPrevious(listPath) {
  if (!fs.existsSync(listPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(listPath, 'utf8'));
  } catch {
    return null;
  }
}
