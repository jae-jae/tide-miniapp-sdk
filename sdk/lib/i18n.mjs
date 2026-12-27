// The texts of a mini app in several languages. The rules are in SPEC.md, "Languages"; Tide has the same in MiniAppStrings.swift.
export const I18N_FILE = 'i18n.json';
export const I18N_MAX_BYTES = 1024 * 1024;

export const isLanguageTag = tag => typeof tag === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(tag);
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const byName = (a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1);

/** The best of the languages there are: the same tag, a shorter one, or another of the same language. */
export function matchLanguage(locale, available) {
  const sorted = [...available].sort(byName);
  const parts = String(locale).toLowerCase().split('-');
  while (parts.length) {
    const tag = parts.join('-');
    const exact = sorted.find(language => language.toLowerCase() === tag);
    if (exact) return exact;
    if (parts.length === 1) return sorted.find(language => language.toLowerCase().startsWith(`${tag}-`)) ?? null;
    parts.pop();
  }
  return null;
}

/** Every text for one language; the ones it lacks come from the default language. */
export function textsFor(i18n, locale) {
  if (!i18n) return {};
  const language = matchLanguage(locale, Object.keys(i18n.strings));
  return { ...i18n.strings[i18n.default], ...(language && i18n.strings[language]) };
}

/** One text in every language, or null when the default language lacks it. */
export function textByLanguage(i18n, key) {
  const base = i18n.strings[i18n.default];
  if (!Object.hasOwn(base, key)) return null;
  return Object.fromEntries(Object.entries(i18n.strings).map(([language, texts]) => [language, Object.hasOwn(texts, key) ? texts[key] : base[key]]));
}

/** The manifest as Tide shows it in that language. A reference to a text that does not exist stays as it is. */
export function localizeManifest(manifest, i18n, locale) {
  if (!i18n) return manifest;
  const texts = textsFor(i18n, locale), result = { ...manifest };
  for (const field of ['name', 'description']) {
    const value = manifest[field];
    if (typeof value !== 'string' || !value.startsWith('$')) continue;
    const key = value.slice(1);
    if (key.startsWith('$')) result[field] = key;
    else if (Object.hasOwn(texts, key)) result[field] = texts[key];
  }
  return result;
}

/** Reads `i18n.json`. `i18n` is null when it breaks a rule. */
export function checkI18n(bytes) {
  const errors = [], warnings = [];
  const fail = (message, field) => { errors.push({ code: 'invalid_i18n', file: I18N_FILE, ...(field && { field }), message }); };
  const done = i18n => ({ i18n: errors.length ? null : i18n, errors, warnings });
  if (bytes.length > I18N_MAX_BYTES) { fail('i18n.json is larger than 1 MB.'); return done(null); }
  let file;
  try { file = JSON.parse(bytes.toString('utf8')); } catch (err) { fail(`i18n.json is not valid JSON: ${err.message}`); return done(null); }
  if (!isObject(file) || typeof file.default !== 'string' || !isObject(file.strings)) {
    fail('i18n.json needs "default" (a language) and "strings" (the texts of each language): { "default": "en", "strings": { "en": { "key": "text" } } }.');
    return done(null);
  }
  for (const key of Object.keys(file)) {
    if (key !== 'default' && key !== 'strings') warnings.push({ code: 'unknown_field', file: I18N_FILE, field: key, message: `Unknown field "${key}".` });
  }
  const seen = new Set();
  for (const [language, texts] of Object.entries(file.strings)) {
    if (!isLanguageTag(language)) fail(`"${language}" is not a language tag such as en, zh-Hans or pt-BR.`, 'strings');
    if (seen.has(language.toLowerCase())) fail(`The language "${language}" is there twice.`, 'strings');
    seen.add(language.toLowerCase());
    if (!isObject(texts)) { fail(`strings.${language} must be an object of texts.`, `strings.${language}`); continue; }
    for (const [key, text] of Object.entries(texts)) {
      if (typeof text !== 'string') fail('A text must be a string. Lists and groups are not supported.', `strings.${language}.${key}`);
    }
  }
  const fallback = Object.keys(file.strings).find(language => language.toLowerCase() === file.default.toLowerCase());
  if (!fallback) fail(`The default language "${file.default}" is not in "strings".`, 'default');
  if (errors.length) return done(null);

  const base = file.strings[fallback];
  const list = keys => keys.slice(0, 5).join(', ') + (keys.length > 5 ? `, and ${keys.length - 5} more` : '');
  for (const [language, texts] of Object.entries(file.strings)) {
    if (language === fallback) continue;
    const lacks = Object.keys(base).filter(key => !Object.hasOwn(texts, key));
    const extra = Object.keys(texts).filter(key => !Object.hasOwn(base, key));
    if (lacks.length) warnings.push({ code: 'untranslated', file: I18N_FILE, field: `strings.${language}`, message: `${lacks.length} text(s) will be shown in "${fallback}": ${list(lacks)}.` });
    if (extra.length) warnings.push({ code: 'not_in_default', file: I18N_FILE, field: `strings.${language}`, message: `The default language "${fallback}" lacks ${extra.length} text(s) that are here: ${list(extra)}.` });
  }
  return done({ default: fallback, strings: file.strings });
}

/** Calls of `tide.t` with a literal key that no text has. */
export function checkTextUse(code, i18n) {
  const issues = [];
  code.split('\n').forEach((line, index) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    for (const [, , key] of line.matchAll(/\btide\.t\(\s*(['"])((?:(?!\1).)*)\1\s*[,)]/g)) {
      if (i18n && Object.hasOwn(i18n.strings[i18n.default], key)) continue;
      issues.push({
        code: 'missing_text', line: index + 1,
        message: i18n ? `${I18N_FILE} has no text "${key}" in its default language "${i18n.default}".` : `tide.t('${key}') needs an ${I18N_FILE} next to tideapp.json.`,
      });
    }
  });
  return issues;
}
