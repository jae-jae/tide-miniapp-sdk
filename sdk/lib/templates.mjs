import fs from 'node:fs';
import path from 'node:path';
import { I18N_FILE } from './i18n.mjs';

export function resolveTemplateDir() {
  return path.resolve(import.meta.dirname, '../../template');
}

export function scaffoldApp({ targetDir, id, name }) {
  const templateDir = resolveTemplateDir();
  if (!fs.existsSync(templateDir) || !fs.statSync(templateDir).isDirectory()) {
    throw new Error(
      `Template directory not found at ${templateDir}. Make sure MiniApps/template exists before running "tideapp new".`
    );
  }

  if (!id || typeof id !== 'string') {
    throw new Error('Missing required option --id (e.g. --id com.example.myapp).');
  }
  if (!name || typeof name !== 'string') {
    throw new Error('Missing required option --name (e.g. --name "My App").');
  }

  if (id.length < 3 || id.length > 100 || !/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(id) || !id.includes('.')) {
    throw new Error('Invalid --id: must be 3-100 chars of [a-z0-9.-], contain at least one ".", and start/end with [a-z0-9].');
  }
  if (name.length < 1 || name.length > 30) {
    throw new Error('Invalid --name: must be 1-30 characters.');
  }

  const dest = path.resolve(targetDir);
  if (fs.existsSync(dest)) {
    const entries = fs.readdirSync(dest).filter(e => !e.startsWith('.'));
    if (entries.length > 0) {
      throw new Error(`Target directory "${targetDir}" already exists and is not empty.`);
    }
  } else {
    fs.mkdirSync(dest, { recursive: true });
  }

  function copyDir(src, out) {
    fs.mkdirSync(out, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const srcPath = path.join(src, entry.name);
      const outPath = path.join(out, entry.name);
      if (entry.isDirectory()) {
        copyDir(srcPath, outPath);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, outPath);
      }
    }
  }

  copyDir(templateDir, dest);

  const manifestPath = path.join(dest, 'tideapp.json');
  let manifest = {
    format: 1,
    id,
    name,
    version: '0.1.0',
    entry: 'index.html',
  };
  if (fs.existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      // Fallback to minimal object if template JSON is somehow invalid
    }
  }
  manifest.format = 1;
  manifest.id = id;
  // The template has its name in i18n.json. The same name goes into every language; the author translates it there.
  const i18nPath = path.join(dest, I18N_FILE);
  if (fs.existsSync(i18nPath) && /^\$[^$]/.test(manifest.name)) {
    const i18n = JSON.parse(fs.readFileSync(i18nPath, 'utf8'));
    for (const texts of Object.values(i18n.strings)) texts[manifest.name.slice(1)] = name;
    fs.writeFileSync(i18nPath, JSON.stringify(i18n, null, 2) + '\n', 'utf8');
  } else {
    manifest.name = name;
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return { dir: dest, manifest: { ...manifest, name } };
}
