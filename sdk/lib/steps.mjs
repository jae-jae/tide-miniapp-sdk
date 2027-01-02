import { isLanguageTag } from './i18n.mjs';
import { parseScreenSize } from './screen-size.mjs';

export const STEP_ACTIONS = [
  'tap',
  'type',
  'press',
  'scroll',
  'wait',
  'screenshot',
  'eval',
  'expect',
  'player',
  'resume',
  'login',
  'page',
  'embed',
  'translation',
  'saveImage',
];

const WHEN_KEYS = new Set(['lang', 'theme', 'size']);
const VALID_THEMES = new Set(['light', 'dark']);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalizes a shorthand or explicit step object into `{ action, ...fields }`.
 */
export function normalizeStep(raw) {
  if (!isPlainObject(raw)) {
    throw new Error('Step must be an object.');
  }
  if (raw.action) return raw;
  for (const key of STEP_ACTIONS) {
    if (key in raw) {
      const { [key]: val, ...rest } = raw;
      if (isPlainObject(val)) {
        return { ...rest, action: key, ...val };
      }
      return { ...rest, action: key, value: val };
    }
  }
  throw new Error(`Unknown step format: ${JSON.stringify(raw)}`);
}

/**
 * Validates a step's `when` condition object.
 */
export function validateWhen(when) {
  const errors = [];
  if (!isPlainObject(when)) {
    return {
      ok: false,
      errors: [{ field: 'when', message: 'Step "when" must be a plain object.' }],
    };
  }
  const keys = Object.keys(when);
  if (keys.length === 0) {
    return {
      ok: false,
      errors: [{ field: 'when', message: 'Step "when" must specify at least one condition (lang, theme, size).' }],
    };
  }

  for (const key of keys) {
    if (!WHEN_KEYS.has(key)) {
      errors.push({
        field: `when.${key}`,
        message: `Unknown condition "${key}" in step "when". Allowed: lang, theme, size.`,
      });
      continue;
    }

    const value = when[key];
    const items = Array.isArray(value) ? value : [value];
    if (Array.isArray(value) && value.length === 0) {
      errors.push({
        field: `when.${key}`,
        message: `Condition "when.${key}" must not be an empty array.`,
      });
      continue;
    }

    if (key === 'lang') {
      for (const item of items) {
        if (!isLanguageTag(item)) {
          errors.push({
            field: 'when.lang',
            message: `Invalid language tag "${String(item)}" in "when.lang".`,
          });
        }
      }
    } else if (key === 'theme') {
      for (const item of items) {
        if (typeof item !== 'string' || !VALID_THEMES.has(item)) {
          errors.push({
            field: 'when.theme',
            message: `Invalid theme "${String(item)}" in "when.theme". Allowed: light, dark.`,
          });
        }
      }
    } else if (key === 'size') {
      for (const item of items) {
        if (typeof item !== 'string') {
          errors.push({
            field: 'when.size',
            message: `Invalid size "${String(item)}" in "when.size". Expected a preset name or "<width>x<height>".`,
          });
          continue;
        }
        try {
          parseScreenSize(item);
        } catch (err) {
          errors.push({
            field: 'when.size',
            message: `Invalid size "${item}" in "when.size": ${err.message}`,
          });
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Validates and normalizes the contents of a `steps.json` file.
 */
export function checkSteps(bufOrText) {
  const errors = [];
  const warnings = [];
  const text = Buffer.isBuffer(bufOrText) ? bufOrText.toString('utf8') : String(bufOrText);

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      errors: [{ code: 'invalid_steps_json', file: 'steps.json', message: `steps.json is not valid JSON: ${err.message}` }],
      warnings,
      steps: [],
      allowErrors: false,
    };
  }

  const allowErrors = !Array.isArray(parsed) && isPlainObject(parsed) && Boolean(parsed.allowErrors);
  const rawSteps = Array.isArray(parsed) ? parsed : isPlainObject(parsed) ? parsed.steps : null;
  if (!Array.isArray(rawSteps)) {
    return {
      ok: false,
      errors: [{ code: 'invalid_steps_json', file: 'steps.json', message: 'steps.json must be an array or { "steps": [...] }.' }],
      warnings,
      steps: [],
      allowErrors: false,
    };
  }

  const steps = [];
  for (let i = 0; i < rawSteps.length; i++) {
    let step;
    try {
      step = normalizeStep(rawSteps[i]);
    } catch (err) {
      errors.push({
        code: 'invalid_step',
        file: 'steps.json',
        field: `steps[${i}]`,
        message: `Step #${i + 1}: ${err.message}`,
      });
      continue;
    }

    if (typeof step.action !== 'string' || !STEP_ACTIONS.includes(step.action)) {
      errors.push({
        code: 'invalid_step',
        file: 'steps.json',
        field: `steps[${i}].action`,
        message: `Step #${i + 1}: Unsupported step action "${String(step.action)}".`,
      });
    }

    if (step.when !== undefined) {
      const check = validateWhen(step.when);
      for (const err of check.errors) {
        errors.push({
          code: 'invalid_step_when',
          file: 'steps.json',
          field: `steps[${i}].${err.field}`,
          message: `Step #${i + 1}: ${err.message}`,
        });
      }
    }

    steps.push(step);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    steps,
    allowErrors,
  };
}

/**
 * Case-insensitive BCP-47 prefix match (`"zh"` matches `"zh-Hans"`, not `"zho"`).
 */
export function matchesLang(actualLang, pattern) {
  if (typeof actualLang !== 'string' || typeof pattern !== 'string') return false;
  const actual = actualLang.trim().toLowerCase();
  const pat = pattern.trim().toLowerCase();
  if (!actual || !pat) return false;
  return actual === pat || actual.startsWith(`${pat}-`);
}

/**
 * Matches a `{ width, height }` screen size against a preset name or `"<width>x<height>"` pattern.
 */
export function matchesSize(actualSize, pattern) {
  if (!actualSize || typeof actualSize !== 'object' || typeof pattern !== 'string') return false;
  try {
    const parsed = parseScreenSize(pattern);
    return parsed.width === actualSize.width && parsed.height === actualSize.height;
  } catch {
    return false;
  }
}

/**
 * Evaluates a step's `when` condition against the active run environment.
 */
export function matchesWhen(when, { lang, theme, size } = {}) {
  if (!when) return { matched: true };

  if (Object.hasOwn(when, 'lang')) {
    const patterns = Array.isArray(when.lang) ? when.lang : [when.lang];
    if (!patterns.some(p => matchesLang(lang, p))) {
      return {
        matched: false,
        reason: `when.lang ${JSON.stringify(when.lang)} did not match ${JSON.stringify(lang ?? '')}`,
      };
    }
  }

  if (Object.hasOwn(when, 'theme')) {
    const patterns = Array.isArray(when.theme) ? when.theme : [when.theme];
    if (!patterns.includes(theme)) {
      return {
        matched: false,
        reason: `when.theme ${JSON.stringify(when.theme)} did not match ${JSON.stringify(theme ?? '')}`,
      };
    }
  }

  if (Object.hasOwn(when, 'size')) {
    const patterns = Array.isArray(when.size) ? when.size : [when.size];
    if (!patterns.some(p => matchesSize(size, p))) {
      const actual = size && typeof size === 'object' ? `${size.width}x${size.height}` : '';
      return {
        matched: false,
        reason: `when.size ${JSON.stringify(when.size)} did not match ${JSON.stringify(actual)}`,
      };
    }
  }

  return { matched: true };
}
