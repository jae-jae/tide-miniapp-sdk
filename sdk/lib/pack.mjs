import fs from 'node:fs';
import path from 'node:path';
import { checkPackage, loadPackageFiles } from './manifest.mjs';
import { writeZip } from './zip.mjs';

/** Files in the app's folder that only help to develop it. They stay out of the package. */
export const DEV_FILES = ['AGENTS.md', 'CLAUDE.md', 'README.md', 'steps.json'];

export function packPackage(dirPath, outPath) {
  const resolvedDir = path.resolve(dirPath);
  if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
    throw new Error(`Source must be a directory: ${dirPath}`);
  }
  const report = checkPackage(resolvedDir);
  if (!report.ok) {
    return { ok: false, report, outPath: null, bytes: 0 };
  }

  const targetOut = path.resolve(
    outPath || `${path.basename(resolvedDir)}.tideapp`
  );
  const { files } = loadPackageFiles(resolvedDir);
  const skipped = DEV_FILES.filter(name => files.delete(name));
  const zipBuf = writeZip(files);
  fs.mkdirSync(path.dirname(targetOut), { recursive: true });
  fs.writeFileSync(targetOut, zipBuf);
  return { ok: true, report, outPath: targetOut, bytes: zipBuf.length, count: files.size, skipped };
}
