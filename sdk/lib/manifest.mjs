import fs from 'node:fs';
import path from 'node:path';
import { classifyArchivePath, readZip } from './zip.mjs';
import { I18N_FILE, checkI18n, checkTextUse, localizeManifest, textByLanguage } from './i18n.mjs';
import { checkSteps } from './steps.mjs';

export const LIMITS = {
  maxTotalBytes: 32 * 1024 * 1024,
  maxFileBytes: 8 * 1024 * 1024,
  maxFiles: 500,
  maxHosts: 20,
  minIconPx: 180,
  maxIconPx: 1024,
};

const KNOWN_MANIFEST_FIELDS = new Set([
  'format', 'id', 'name', 'version', 'description', 'author',
  'icon', 'entry', 'hosts', 'capabilities', 'background',
]);

const KNOWN_CAPABILITIES = new Set(['player', 'login', 'page']);

// Multi-label public suffixes (plus generic ccTLD 2nd-level rule below)
const PUBLIC_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'me.uk', 'net.uk', 'ac.uk', 'gov.uk', 'ltd.uk', 'plc.uk', 'sch.uk',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn', 'mil.cn',
  'com.tw', 'org.tw', 'net.tw', 'edu.tw', 'gov.tw', 'idv.tw',
  'com.hk', 'org.hk', 'net.hk', 'edu.hk', 'gov.hk', 'idv.hk',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'ad.jp', 'ed.jp', 'go.jp', 'gr.jp', 'lg.jp',
  'co.kr', 'ne.kr', 'or.kr', 'ac.kr', 'go.kr', 're.kr',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'asn.au', 'id.au',
  'co.nz', 'net.nz', 'org.nz', 'govt.nz', 'ac.nz',
  'com.br', 'net.br', 'org.br', 'gov.br', 'edu.br',
  'co.in', 'net.in', 'org.in', 'gen.in', 'firm.in', 'ind.in', 'ac.in', 'gov.in',
  'co.za', 'org.za', 'net.za', 'gov.za', 'ac.za',
  'com.sg', 'net.sg', 'org.sg', 'edu.sg', 'gov.sg',
  'com.my', 'net.my', 'org.my', 'edu.my', 'gov.my',
  'com.ph', 'net.ph', 'org.ph', 'gov.ph',
  'co.id', 'or.id', 'web.id', 'ac.id', 'go.id',
  'co.th', 'in.th', 'or.th', 'ac.th', 'go.th',
  'com.vn', 'net.vn', 'org.vn', 'edu.vn', 'gov.vn',
  'com.mx', 'net.mx', 'org.mx', 'gob.mx', 'edu.mx',
  'com.ar', 'net.ar', 'org.ar', 'gob.ar',
  'com.tr', 'net.tr', 'org.tr', 'gov.tr', 'edu.tr',
  'com.ru', 'net.ru', 'org.ru',
  'github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'vercel.app', 'netlify.app',
  'herokuapp.com', 'blogspot.com', 'wordpress.com', 'appspot.com', 'web.app', 'firebaseapp.com',
]);

const GENERIC_CCTLD_SECOND_LEVEL = /^(co|com|net|org|edu|gov|mil|ac|ne|or|go|gv|re|ltd|plc|sch)\.[a-z]{2}$/;

export function isValidHostRule(host) {
  if (typeof host !== 'string' || !host) return { ok: false, reason: 'must be a non-empty string' };
  if (/[\s/:?#*@\[\]]/.test(host)) return { ok: false, reason: 'must not contain scheme, path, port, wildcard or whitespace' };
  const lower = host.toLowerCase();
  if (/^\d+(\.\d+){1,3}$/.test(lower) || /^(0x[0-9a-f]+|\d+)$/.test(lower)) {
    return { ok: false, reason: 'IP addresses are not allowed' };
  }
  const labels = lower.split('.');
  if (labels.length < 2) {
    return { ok: false, reason: 'must include at least one dot (bare TLD is not allowed)' };
  }
  for (const label of labels) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
      return { ok: false, reason: `invalid hostname label "${label}"` };
    }
  }
  if (/^\d+$/.test(labels[labels.length - 1])) {
    return { ok: false, reason: 'IP addresses are not allowed' };
  }
  if (PUBLIC_SUFFIXES.has(lower) || GENERIC_CCTLD_SECOND_LEVEL.test(lower)) {
    return { ok: false, reason: `"${host}" is a bare public suffix` };
  }
  return { ok: true, normalized: lower };
}

export function hostMatchesRule(hostname, rule) {
  const h = hostname.toLowerCase();
  const r = rule.toLowerCase();
  return h === r || h.endsWith('.' + r);
}

export function hostMatchesAny(hostname, hosts) {
  if (!Array.isArray(hosts) || hosts.length === 0) return false;
  return hosts.some(rule => hostMatchesRule(hostname, rule));
}

export function parsePngDimensions(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!Buffer.isBuffer(buf) || buf.length < 24 || !buf.subarray(0, 8).equals(sig)) {
    return null;
  }
  if (buf.toString('ascii', 12, 16) !== 'IHDR') {
    return null;
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

/**
 * Loads a package from a directory or a `.tideapp` file.
 * Returns { kind: 'dir'|'zip', files: Map<string, Buffer>, pathIssues: Array }
 */
export function loadPackageFiles(targetPath) {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Path does not exist: ${targetPath}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    const raw = fs.readFileSync(resolved);
    let files = readZip(raw, {
      maxFiles: LIMITS.maxFiles,
      maxFileBytes: LIMITS.maxFileBytes,
      maxTotalBytes: LIMITS.maxTotalBytes,
    });
    // Tolerate one enclosing folder if tideapp.json is not at top level
    if (!files.has('tideapp.json')) {
      const nested = [...files.keys()].filter(k => k.endsWith('/tideapp.json'));
      const topDirs = new Set([...files.keys()].map(k => k.split('/')[0]));
      if (nested.length === 1 && topDirs.size === 1) {
        const prefix = nested[0].slice(0, -'tideapp.json'.length);
        // Only one enclosing folder is tolerated (e.g. "app/tideapp.json", not "a/b/tideapp.json")
        if (prefix.split('/').filter(Boolean).length === 1) {
          const unwrapped = new Map();
          for (const [k, v] of files) {
            if (k.startsWith(prefix)) unwrapped.set(k.slice(prefix.length), v);
          }
          files = unwrapped;
        }
      }
    }
    return { kind: 'zip', files };
  }

  // Directory mode
  const files = new Map();
  let totalBytes = 0;

  function walk(absDir, relDir) {
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue;
      const abs = path.join(absDir, entry.name);
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        const st = fs.statSync(abs);
        if (st.size > LIMITS.maxFileBytes) {
          throw new Error(`File "${rel}" (${st.size} bytes) exceeds ${LIMITS.maxFileBytes} byte limit.`);
        }
        totalBytes += st.size;
        if (totalBytes > LIMITS.maxTotalBytes) {
          throw new Error(`Unpacked package exceeds ${LIMITS.maxTotalBytes} byte limit.`);
        }
        if (files.size >= LIMITS.maxFiles) {
          throw new Error(`Package exceeds maximum of ${LIMITS.maxFiles} files.`);
        }
        files.set(rel, fs.readFileSync(abs));
      }
    }
  }

  walk(resolved, '');
  return { kind: 'dir', files };
}

/**
 * Strips comments and string/template literals from JS for accurate static pattern scanning.
 * Also yields the literal addresses given to `tide.fetch(...)`, `tide.image(...)`, `tide.file(...)`, `tide.saveImage(...)` and `tide.embed(...)`, and what needs the login or page capability.
 */
function scanJavaScript(code) {
  const issues = [];
  const literalFetchUrls = [];
  const capabilityUsages = [];
  let line = 1;
  const len = code.length;
  let i = 0;

  // Build code with comments/strings blanked out (preserving newlines) for structural regex checks
  let stripped = '';

  const skipString = quote => {
    const startLine = line;
    let content = '';
    i++; // skip opening quote
    stripped += quote;
    while (i < len) {
      const ch = code[i];
      if (ch === '\\') {
        content += ch + (code[i + 1] ?? '');
        if (code[i + 1] === '\n') { line++; stripped += '\n'; }
        i += 2;
        continue;
      }
      if (ch === quote) {
        i++;
        stripped += quote;
        return { content, line: startLine };
      }
      if (ch === '\n') { line++; stripped += '\n'; } else { stripped += ' '; }
      content += ch;
      i++;
    }
    return { content, line: startLine };
  };

  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && code[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') { line++; stripped += '\n'; }
        i++;
      }
      i += 2;
      stripped += ' ';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const beforeQuote = stripped.slice(-400);
      const str = skipString(ch);
      const call = beforeQuote.match(/\btide\s*\.\s*(fetch|image|file|saveImage|embed)\s*\(\s*$/)?.[1]
        ?? beforeQuote.match(/\btide\s*\.\s*(image|file|saveImage)\s*\([^()]*\breferer\s*:\s*$/)?.[1];
      if (call) {
        const cleanUrl = str.content.split('${')[0];
        if (/^https?:\/\//i.test(cleanUrl)) {
          literalFetchUrls.push({ url: cleanUrl, line: str.line, call: `tide.${call}` });
        }
      }
      continue;
    }

    if (ch === '\n') line++;
    stripped += ch;
    i++;
  }

  // Check eval(, new Function( / Function(, tide.login(, tide.embed(, and credentials option
  const lines = stripped.split('\n');
  lines.forEach((ln, idx) => {
    const lineNum = idx + 1;
    if (/(^|[^.\w$])eval\s*\(/.test(ln)) {
      issues.push({
        code: 'csp_eval',
        line: lineNum,
        message: 'eval() is blocked by the mini app Content-Security-Policy (no unsafe-eval).',
      });
    }
    if (/\bnew\s+Function\s*\(/.test(ln) || /(^|[^.\w$])Function\s*\(/.test(ln)) {
      issues.push({
        code: 'csp_function_constructor',
        line: lineNum,
        message: 'Function() constructor is blocked by the mini app Content-Security-Policy (no unsafe-eval).',
      });
    }
    if (/\btide\s*(?:\?\.)?\.\s*login\s*\(/.test(ln)) {
      capabilityUsages.push({
        line: lineNum,
        capability: 'login',
        message: 'tide.login() is called without "login" declared in manifest.capabilities.',
      });
    }
    if (/\bcredentials\s*:/.test(ln)) {
      capabilityUsages.push({
        line: lineNum,
        capability: 'login',
        message: 'credentials option is passed without "login" declared in manifest.capabilities.',
      });
    }
    if (/\btide\s*(?:\?\.)?\.\s*embed\s*\(/.test(ln)) {
      capabilityUsages.push({
        line: lineNum,
        capability: 'page',
        message: 'tide.embed() is called without "page" declared in manifest.capabilities.',
      });
    }
  });

  return { issues, literalFetchUrls, capabilityUsages };
}

function scanHtml(html) {
  const errors = [];
  // Strip HTML comments before scanning
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
  const lineAt = pos => cleaned.slice(0, pos).split('\n').length;

  // Scan <script ...> tags
  const scriptTagRe = /<script\b([^>]*)>/gi;
  for (const m of cleaned.matchAll(scriptTagRe)) {
    const attrs = m[1];
    const line = lineAt(m.index);
    const srcMatch = attrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!srcMatch) {
      const typeMatch = attrs.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const typeVal = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? '').trim().toLowerCase();
      const isNonExecutableData = typeVal && !['text/javascript', 'application/javascript', 'module', 'application/ecmascript', 'text/ecmascript'].includes(typeVal);
      if (!isNonExecutableData) {
        errors.push({
          code: 'csp_inline_script',
          line,
          message: 'Inline <script> is blocked by script-src \'self\'. Move code to an external .js file.',
        });
      }
    } else {
      const src = (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '').trim();
      if (/^(https?:)?\/\//i.test(src) || /^javascript:/i.test(src)) {
        errors.push({
          code: 'csp_remote_script',
          line,
          message: `Remote or disallowed script src "${src}" is blocked by script-src 'self'.`,
        });
      }
    }
  }

  // Scan <link ...> for remote stylesheets
  const linkTagRe = /<link\b([^>]*)>/gi;
  for (const m of cleaned.matchAll(linkTagRe)) {
    const attrs = m[1];
    const line = lineAt(m.index);
    const relMatch = attrs.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const relVal = (relMatch?.[1] ?? relMatch?.[2] ?? relMatch?.[3] ?? '').toLowerCase();
    if (relVal.split(/\s+/).includes('stylesheet')) {
      const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const href = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '').trim();
      if (/^(https?:)?\/\//i.test(href)) {
        errors.push({
          code: 'csp_remote_style',
          line,
          message: `Remote stylesheet "${href}" is blocked by style-src 'self' 'unsafe-inline'.`,
        });
      }
    }
  }

  // Scan all tags (outside <script>/<style> bodies) for on* handlers, javascript: URLs, and blocked elements
  const withoutScriptStyle = cleaned
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, m => m.replace(/[^\n]/g, ' '))
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, m => m.replace(/[^\n]/g, ' '));

  const tagRe = /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g;
  for (const m of withoutScriptStyle.matchAll(tagRe)) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    const line = lineAt(m.index);

    if (tag === 'iframe' || tag === 'frame') {
      errors.push({ code: 'csp_frame', line, message: `<${tag}> is blocked by frame-src 'none'.` });
    } else if (tag === 'object' || tag === 'embed') {
      errors.push({ code: 'csp_object', line, message: `<${tag}> is blocked by object-src 'none'.` });
    } else if (tag === 'base') {
      errors.push({ code: 'csp_base', line, message: '<base> is blocked by base-uri \'none\'.' });
    }

    // Inline event handlers: on* = ...
    const onAttrRe = /(?:^|\s)(on[a-zA-Z]+)\s*=/g;
    for (const om of attrs.matchAll(onAttrRe)) {
      errors.push({
        code: 'csp_inline_handler',
        line,
        message: `Inline event handler "${om[1]}" is blocked by script-src 'self'. Use addEventListener() in JS.`,
      });
    }

    // javascript: URLs in href/src/action
    const jsUrlRe = /\b(?:href|src|action)\s*=\s*(?:"\s*javascript:|'\s*javascript:|javascript:)/i;
    if (jsUrlRe.test(attrs)) {
      errors.push({
        code: 'csp_javascript_url',
        line,
        message: 'javascript: URL is blocked by Content-Security-Policy.',
      });
    }
  }

  return errors;
}

function scanCss(css) {
  const errors = [];
  const lines = css.split('\n');
  lines.forEach((ln, idx) => {
    if (/@import\s+(?:url\(\s*)?['"]?(?:https?:)?\/\//i.test(ln)) {
      errors.push({
        code: 'csp_remote_style',
        line: idx + 1,
        message: 'Remote CSS @import is blocked by style-src \'self\' \'unsafe-inline\'.',
      });
    }
  });
  return errors;
}

/**
 * Validates a mini app directory or `.tideapp` archive against every rule of SPEC.md.
 */
export function checkPackage(targetPath) {
  const errors = [];
  const warnings = [];
  let loaded;

  try {
    loaded = loadPackageFiles(targetPath);
  } catch (err) {
    return {
      ok: false,
      manifest: null,
      stats: { files: 0, totalBytes: 0 },
      errors: [{ code: err.code || 'package_invalid', message: err.message }],
      warnings: [],
    };
  }

  const { files } = loaded;
  let totalBytes = 0;
  for (const buf of files.values()) totalBytes += buf.length;

  const stats = { files: files.size, totalBytes };

  const manifestBuf = files.get('tideapp.json');
  if (!manifestBuf) {
    errors.push({ code: 'missing_manifest', file: 'tideapp.json', message: 'Missing tideapp.json at package root.' });
    return { ok: false, manifest: null, stats, errors, warnings };
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestBuf.toString('utf8'));
  } catch (err) {
    errors.push({ code: 'invalid_json', file: 'tideapp.json', message: `tideapp.json is not valid JSON: ${err.message}` });
    return { ok: false, manifest: null, stats, errors, warnings };
  }

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    errors.push({ code: 'invalid_manifest', file: 'tideapp.json', message: 'tideapp.json must be a JSON object.' });
    return { ok: false, manifest: null, stats, errors, warnings };
  }

  // Languages. From here on the manifest has its texts in the default language.
  const i18nBuf = files.get(I18N_FILE);
  const languages = i18nBuf ? checkI18n(i18nBuf) : { i18n: null, errors: [], warnings: [] };
  errors.push(...languages.errors);
  warnings.push(...languages.warnings);
  const { i18n } = languages;
  const labels = {};
  if (i18n || !i18nBuf) {
    const raw = manifest;
    for (const field of ['name', 'description']) {
      const value = raw[field];
      if (typeof value !== 'string' || !value.startsWith('$')) continue;
      if (!i18n) {
        warnings.push({ code: 'text_without_i18n', file: 'tideapp.json', field, message: `"${value}" looks like a text of ${I18N_FILE}, but there is no such file.` });
        continue;
      }
      if (value.startsWith('$$')) continue;
      labels[field] = textByLanguage(i18n, value.slice(1));
      if (!labels[field]) {
        errors.push({ code: 'missing_text', file: 'tideapp.json', field, message: `${I18N_FILE} has no text "${value.slice(1)}" in its default language "${i18n.default}".` });
        delete labels[field];
        continue;
      }
      const max = field === 'name' ? 30 : 200;
      for (const [language, text] of Object.entries(labels[field])) {
        // The default language is checked below, with the manifest itself.
        if (language !== i18n.default && ((field === 'name' && !text.trim()) || text.length > max)) {
          errors.push({ code: `invalid_${field}`, file: I18N_FILE, field: `strings.${language}.${value.slice(1)}`, message: `The ${field} must be ${field === 'name' ? '1-30' : 'at most 200'} characters in every language.` });
        }
      }
    }
    manifest = localizeManifest(raw, i18n, i18n?.default);
  }

  // Unknown top-level fields -> warning
  for (const key of Object.keys(manifest)) {
    if (!KNOWN_MANIFEST_FIELDS.has(key)) {
      warnings.push({ code: 'unknown_field', file: 'tideapp.json', field: key, message: `Unknown manifest field "${key}".` });
    }
  }

  // format
  if (manifest.format !== 1) {
    errors.push({ code: 'invalid_format', file: 'tideapp.json', field: 'format', message: 'manifest.format must be 1.' });
  }

  // id: 3-100 chars, lower-case a-z 0-9 . -, at least one dot, starts and ends with letter or digit
  if (typeof manifest.id !== 'string') {
    errors.push({ code: 'invalid_id', file: 'tideapp.json', field: 'id', message: 'manifest.id is required and must be a string.' });
  } else if (
    manifest.id.length < 3 ||
    manifest.id.length > 100 ||
    !/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(manifest.id) ||
    !manifest.id.includes('.')
  ) {
    errors.push({
      code: 'invalid_id',
      file: 'tideapp.json',
      field: 'id',
      message: 'manifest.id must be 3-100 chars of [a-z0-9.-], include at least one ".", and start/end with [a-z0-9].',
    });
  }

  // name: 1-30 chars
  if (typeof manifest.name !== 'string' || manifest.name.length < 1 || manifest.name.length > 30) {
    errors.push({
      code: 'invalid_name',
      file: 'tideapp.json',
      field: 'name',
      message: 'manifest.name is required and must be 1-30 characters.',
    });
  }

  // version: 1.2.3
  if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    errors.push({
      code: 'invalid_version',
      file: 'tideapp.json',
      field: 'version',
      message: 'manifest.version is required and must follow "major.minor.patch" (three numbers).',
    });
  }

  // description: optional, up to 200 chars
  if (manifest.description !== undefined) {
    if (typeof manifest.description !== 'string' || manifest.description.length > 200) {
      errors.push({
        code: 'invalid_description',
        file: 'tideapp.json',
        field: 'description',
        message: 'manifest.description must be a string of at most 200 characters.',
      });
    }
  }

  // author: optional, up to 60 chars
  if (manifest.author !== undefined) {
    if (typeof manifest.author !== 'string' || manifest.author.length > 60) {
      errors.push({
        code: 'invalid_author',
        file: 'tideapp.json',
        field: 'author',
        message: 'manifest.author must be a string of at most 60 characters.',
      });
    }
  }

  // entry: optional, default index.html
  const entryPath = manifest.entry === undefined ? 'index.html' : manifest.entry;
  if (typeof entryPath !== 'string' || entryPath.length === 0) {
    errors.push({ code: 'invalid_entry', file: 'tideapp.json', field: 'entry', message: 'manifest.entry must be a non-empty relative path.' });
  } else {
    try {
      const classified = classifyArchivePath(entryPath);
      if (classified.ignored || !files.has(classified.path)) {
        errors.push({ code: 'missing_entry', file: 'tideapp.json', field: 'entry', message: `Entry file "${entryPath}" does not exist in package.` });
      }
    } catch (err) {
      errors.push({ code: 'invalid_entry', file: 'tideapp.json', field: 'entry', message: err.message });
    }
  }

  // icon: optional, square PNG 180-1024 px
  if (manifest.icon !== undefined) {
    if (typeof manifest.icon !== 'string' || manifest.icon.length === 0) {
      errors.push({ code: 'invalid_icon', file: 'tideapp.json', field: 'icon', message: 'manifest.icon must be a relative path string.' });
    } else {
      let iconPath = null;
      try {
        const classified = classifyArchivePath(manifest.icon);
        if (classified.ignored) {
          errors.push({ code: 'invalid_icon', file: 'tideapp.json', field: 'icon', message: `Icon path "${manifest.icon}" is ignored/hidden.` });
        } else {
          iconPath = classified.path;
        }
      } catch (err) {
        errors.push({ code: 'invalid_icon', file: 'tideapp.json', field: 'icon', message: err.message });
      }
      if (iconPath) {
        const iconBuf = files.get(iconPath);
        if (!iconBuf) {
          errors.push({ code: 'missing_icon', file: 'tideapp.json', field: 'icon', message: `Icon file "${iconPath}" not found in package.` });
        } else {
          const dims = parsePngDimensions(iconBuf);
          if (!dims) {
            errors.push({ code: 'invalid_icon', file: iconPath, field: 'icon', message: `Icon "${iconPath}" is not a valid PNG file.` });
          } else if (dims.width !== dims.height) {
            errors.push({
              code: 'invalid_icon',
              file: iconPath,
              field: 'icon',
              message: `Icon "${iconPath}" must be square (got ${dims.width}x${dims.height}).`,
            });
          } else if (dims.width < LIMITS.minIconPx || dims.width > LIMITS.maxIconPx) {
            errors.push({
              code: 'invalid_icon',
              file: iconPath,
              field: 'icon',
              message: `Icon "${iconPath}" must be ${LIMITS.minIconPx}-${LIMITS.maxIconPx} px (got ${dims.width}x${dims.height}).`,
            });
          }
        }
      }
    }
  }

  // hosts: optional, array of <= 20 host rules
  const declaredHosts = [];
  if (manifest.hosts !== undefined) {
    if (!Array.isArray(manifest.hosts)) {
      errors.push({ code: 'invalid_hosts', file: 'tideapp.json', field: 'hosts', message: 'manifest.hosts must be an array.' });
    } else {
      if (manifest.hosts.length > LIMITS.maxHosts) {
        errors.push({
          code: 'too_many_hosts',
          file: 'tideapp.json',
          field: 'hosts',
          message: `manifest.hosts allows at most ${LIMITS.maxHosts} entries (got ${manifest.hosts.length}).`,
        });
      }
      for (const h of manifest.hosts) {
        const check = isValidHostRule(h);
        if (!check.ok) {
          errors.push({
            code: 'invalid_host',
            file: 'tideapp.json',
            field: 'hosts',
            message: `Invalid host "${String(h)}": ${check.reason}.`,
          });
        } else {
          declaredHosts.push(check.normalized);
        }
      }
    }
  }

  // capabilities: optional, array of known capabilities
  const declaredCapabilities = new Set();
  if (manifest.capabilities !== undefined) {
    if (!Array.isArray(manifest.capabilities)) {
      errors.push({ code: 'invalid_capabilities', file: 'tideapp.json', field: 'capabilities', message: 'manifest.capabilities must be an array.' });
    } else {
      for (const cap of manifest.capabilities) {
        if (typeof cap !== 'string' || !KNOWN_CAPABILITIES.has(cap)) {
          errors.push({
            code: 'invalid_capability',
            file: 'tideapp.json',
            field: 'capabilities',
            message: `Unknown capability "${String(cap)}". Supported: player, login, page.`,
          });
        } else {
          declaredCapabilities.add(cap);
        }
      }
    }
  }

  for (const cap of ['login', 'page']) {
    if (!declaredCapabilities.has(cap) || declaredHosts.length > 0) continue;
    warnings.push({
      code: `${cap}_without_hosts`,
      file: 'tideapp.json',
      field: 'hosts',
      message: `Capability "${cap}" is declared without any hosts in manifest.hosts.`,
    });
  }

  // background: optional, { light?: "#rrggbb", dark?: "#rrggbb" }
  if (manifest.background !== undefined) {
    if (!manifest.background || typeof manifest.background !== 'object' || Array.isArray(manifest.background)) {
      errors.push({ code: 'invalid_background', file: 'tideapp.json', field: 'background', message: 'manifest.background must be an object.' });
    } else {
      for (const [k, v] of Object.entries(manifest.background)) {
        if (k !== 'light' && k !== 'dark') {
          warnings.push({ code: 'unknown_field', file: 'tideapp.json', field: `background.${k}`, message: `Unknown background field "${k}".` });
          continue;
        }
        if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) {
          errors.push({
            code: 'invalid_background',
            file: 'tideapp.json',
            field: `background.${k}`,
            message: `background.${k} must be a #rrggbb hex color.`,
          });
        }
      }
    }
  }

  // Static CSP & host checks across package source files
  for (const [filePath, buf] of files) {
    if (filePath.split('/')[0] === '__tide__') {
      errors.push({ code: 'reserved_path', file: filePath, message: 'The folder "__tide__" belongs to Tide (tide.image and tide.file): a file in it is never served.' });
    }
    const ext = path.posix.extname(filePath).toLowerCase();
    if (ext === '.html' || ext === '.htm') {
      for (const issue of scanHtml(buf.toString('utf8'))) {
        errors.push({ ...issue, file: filePath });
      }
    } else if (ext === '.js' || ext === '.mjs') {
      const { issues, literalFetchUrls, capabilityUsages } = scanJavaScript(buf.toString('utf8'));
      for (const issue of [...issues, ...(i18n || !i18nBuf ? checkTextUse(buf.toString('utf8'), i18n) : [])]) {
        errors.push({ ...issue, file: filePath });
      }
      for (const usage of capabilityUsages.filter(({ capability }) => !declaredCapabilities.has(capability))) {
        warnings.push({
          code: `undeclared_${usage.capability}_capability`,
          file: filePath,
          line: usage.line,
          message: usage.message,
        });
      }
      for (const item of literalFetchUrls) {
        try {
          const parsed = new URL(item.url);
          if (parsed.protocol === 'http:') {
            warnings.push({
              code: 'insecure_fetch_url',
              file: filePath,
              line: item.line,
              message: `"${item.url}" in ${item.call} uses HTTP, which is denied (only HTTPS on port 443 is allowed).`,
            });
          } else if (parsed.protocol === 'https:' && !hostMatchesAny(parsed.hostname, declaredHosts)) {
            warnings.push({
              code: 'undeclared_fetch_host',
              file: filePath,
              line: item.line,
              message: `Host "${parsed.hostname}" in literal ${item.call} address ${item.url} is not declared in manifest.hosts.`,
            });
          }
        } catch {
          // Ignore malformed template URL prefixes like https://${...}
        }
      }
    } else if (ext === '.css') {
      for (const issue of scanCss(buf.toString('utf8'))) {
        errors.push({ ...issue, file: filePath });
      }
    }
  }

  const stepsBuf = files.get('steps.json');
  if (stepsBuf) {
    const stepsCheck = checkSteps(stepsBuf);
    errors.push(...stepsCheck.errors);
    warnings.push(...stepsCheck.warnings);
  }

  return {
    ok: errors.length === 0,
    manifest,
    ...(i18n && { languages: { default: i18n.default, all: Object.keys(i18n.strings) } }),
    ...(labels.name && { names: labels.name }),
    stats,
    errors,
    warnings,
  };
}
