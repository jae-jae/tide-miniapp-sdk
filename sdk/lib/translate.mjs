import { isTraditional, toSimplified } from './hant-hans.mjs';
import { isLanguageTag } from './i18n.mjs';

/**
 * `tide.translate` and `tide.prepareTranslation` in the simulator. There is no translation on a computer: a text comes back as `[zh-Hans] text`,
 * always the same, so that steps can look for it. Traditional to simplified Chinese is real. The rules, the limits and the answers are those of
 * the phone (MiniAppTranslation.swift). Languages without kana or hangul are guessed by their letters, where the phone uses Apple's recognizer.
 */

export const TRANSLATE_MAX_TEXTS = 200;
export const TRANSLATE_MAX_LENGTH = 5000;
export const TRANSLATE_MAX_TOTAL = 50_000;

/** What Apple's translation knows. It has nothing from Chinese to Chinese. */
const SUPPORTED = new Set(['ar', 'de', 'en', 'es', 'fr', 'hi', 'id', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'ru', 'th', 'tr', 'uk', 'vi', 'zh-Hans', 'zh-Hant']);
const HAN = ['ja', 'zh-Hant', 'zh-Hans'];

export class TranslateError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** `ja`, `en`, `zh-Hans`: a language without its region. Only Chinese is told apart by its script. */
export function baseLanguage(tag) {
  let locale = null;
  try { if (isLanguageTag(tag)) locale = new Intl.Locale(tag).maximize(); } catch { /* below */ }
  if (!locale) throw new TranslateError('bad_request', `"${tag}" is not a language such as ja or zh-Hans.`);
  return locale.language === 'zh' ? `zh-${locale.script === 'Hant' ? 'Hant' : 'Hans'}` : locale.language;
}

/** The characters of an old national standard, which tell simplified, traditional and Japanese ones apart. */
function charactersOf(encoding, leads, trails) {
  const decoder = new TextDecoder(encoding), found = new Set();
  const numbers = ranges => ranges.flatMap(([first, last]) => Array.from({ length: last - first + 1 }, (_, i) => first + i));
  for (const lead of numbers(leads)) {
    for (const trail of numbers(trails)) {
      const character = decoder.decode(Uint8Array.of(lead, trail));
      if (/^\p{Script=Han}$/u.test(character)) found.add(character);
    }
  }
  return found;
}
let standards = null;
const standard = name => (standards ??= {
  simplified: charactersOf('gb18030', [[0xb0, 0xf7]], [[0xa1, 0xfe]]),
  traditional: charactersOf('big5', [[0xa4, 0xc6], [0xc9, 0xf9]], [[0x40, 0x7e], [0xa1, 0xfe]]),
  japanese: charactersOf('shift_jis', [[0x88, 0x9f], [0xe0, 0xea]], [[0x40, 0x7e], [0x80, 0xfc]]),
})[name];

/** Words that are Japanese although all their characters are Chinese too. 僕 is, unless it is a servant (女僕, 僕人). */
const JAPANESE_WORDS = /々|(?<![公奴女男忠主家童老臣])僕(?![人役從歐婦])|[俺私君]達|彼[女氏]|貴[方女]|無料/;
/** Characters hardly any Japanese text without kana has. */
const CHINESE_WORDS = /[的是這們個你妳她嗎吧呢啊沒還很麼甚哪誰跟把]/;

/** The language of one text, or null. `candidates` is null without `from`. */
export function detectLanguage(text, candidates, target) {
  const allows = language => !candidates || candidates.includes(language);
  // ー and ・ are in Chinese texts too.
  if (/[\u3041-\u309f\u30a1-\u30fa\u30fd-\u30ff\u31f0-\u31ff\uff66-\uff6f\uff71-\uff9d]/.test(text)) return allows('ja') ? 'ja' : null;
  if (/\p{Script=Hangul}/u.test(text)) return allows('ko') ? 'ko' : null;

  const han = text.match(/\p{Script=Han}/gu) ?? [];
  const words = text.match(/[\p{L}\p{M}]+/gu)?.filter(word => !/\p{Script=Han}/u.test(word)) ?? [];
  if (han.length && words.length <= han.length) return detectHan(text, han, candidates, target);

  const letters = words.join('');
  if (!letters) return null;
  const script = [['Cyrl', /\p{Script=Cyrillic}/u, 'ru'], ['Arab', /\p{Script=Arabic}/u, 'ar'], ['Thai', /\p{Script=Thai}/u, 'th'], ['Deva', /\p{Script=Devanagari}/u, 'hi'], ['Latn', /\p{Script=Latin}/u, 'en']]
    .find(([, pattern]) => pattern.test(letters));
  if (!script) return null;
  if (!candidates) return letters.length < 4 ? null : script[2];
  return candidates.find(language => new Intl.Locale(language).maximize().script === script[0]) ?? null;
}

function detectHan(text, characters, candidates, target) {
  const traditional = toSimplified(text) !== text;
  const simplified = characters.some(c => standard('simplified').has(c) && !standard('traditional').has(c));
  const japanese = JAPANESE_WORDS.test(text)
    || characters.some(c => standard('japanese').has(c) && !standard('simplified').has(c) && !standard('traditional').has(c) && !isTraditional(c));
  const possible = (candidates ?? HAN).filter(language => HAN.includes(language) && !(language === 'zh-Hans' && traditional) && !(language === 'zh-Hant' && simplified && !traditional));
  if (japanese && possible.includes('ja')) return 'ja';
  if (possible.includes(target)) return target;
  if (possible.length < 2) return possible[0] ?? null;
  if (traditional && simplified && possible.includes('ja')) return 'ja';
  const chinese = possible.find(language => language !== 'ja');
  return CHINESE_WORDS.test(text) || characters.some(c => !standard('japanese').has(c)) || !candidates ? chinese : possible[0];
}

/** `missing` holds the languages whose pack is not on the phone, `nextPrepare` what the user does with the next question. */
export class SimulatedTranslation {
  missing = new Set();
  nextPrepare = true;

  /** What a step says: `{ missing: ['ja'], prepare: false }`. */
  set({ missing, prepare } = {}) {
    if (missing === undefined && prepare === undefined) throw new Error('A translation step is { "missing": ["ja"] } or { "prepare": true | false }: { "translation": { "missing": ["ja"] } }');
    if (missing !== undefined) {
      if (!Array.isArray(missing)) throw new Error('translation: missing is a list of languages, such as ["ja"]. [] has all of them installed.');
      this.missing = new Set(missing.map(baseLanguage));
    }
    if (prepare !== undefined) {
      if (typeof prepare !== 'boolean') throw new Error('translation: prepare is true (the user downloads the language) or false (the user cancels).');
      this.nextPrepare = prepare;
    }
  }

  _status(from, to) {
    if (!SUPPORTED.has(from) || !SUPPORTED.has(to) || (from.startsWith('zh') && to.startsWith('zh'))) return 'unsupported';
    return this.missing.has(from) || this.missing.has(to) ? 'supported' : 'installed';
  }

  translate({ texts, to, from = [] } = {}) {
    if (!Array.isArray(texts) || !texts.every(text => typeof text === 'string') || !Array.isArray(from)) throw new TranslateError('bad_request', 'translate needs an array of texts.');
    if (texts.length > TRANSLATE_MAX_TEXTS || texts.some(text => text.length > TRANSLATE_MAX_LENGTH) || texts.reduce((sum, text) => sum + text.length, 0) > TRANSLATE_MAX_TOTAL) {
      throw new TranslateError('too_large', `translate takes at most ${TRANSLATE_MAX_TEXTS} texts, ${TRANSLATE_MAX_LENGTH} characters each and ${TRANSLATE_MAX_TOTAL} in all.`);
    }
    const target = baseLanguage(to);
    const candidates = from.length ? [...new Set([...from.map(baseLanguage), target])] : null;
    return texts.map(text => {
      const language = detectLanguage(text, candidates, target);
      if (language === null) return { text, from: null, status: 'unknown' };
      if (language === target) return { text, from: language, status: 'same' };
      if (language === 'zh-Hant' && target === 'zh-Hans') return { text: toSimplified(text), from: language, status: 'translated' };
      const status = this._status(language, target);
      if (status === 'installed') return { text: `[${to}] ${text}`, from: language, status: 'translated' };
      return { text, from: language, status: status === 'supported' ? 'missing' : 'unknown' };
    });
  }

  /** Whether the languages are on the phone now. Asks the user only if one is missing. */
  prepare({ from, to } = {}) {
    const [source, target] = [baseLanguage(from), baseLanguage(to)];
    if (source === target || (source === 'zh-Hant' && target === 'zh-Hans')) return true;
    const status = this._status(source, target);
    if (status === 'unsupported') throw new TranslateError('bad_request', `There is no translation from ${from} to ${to}.`);
    if (status === 'installed') return true;
    const agreed = this.nextPrepare;
    this.nextPrepare = true;
    if (agreed) for (const language of [source, target]) this.missing.delete(language);
    return agreed;
  }
}
