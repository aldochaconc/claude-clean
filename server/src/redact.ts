import { readFileSync } from 'node:fs';

import { isRecord } from './util.ts';

const SECRET_KEY =
  /token|secret|passw|api[_-]?key|credential|cookie|authorization/i;
const FLAG_VALUE = /^(true|false|0|1|yes|no|on|off)$/i;
const REDACT_WHOLE = new Set(['args', 'env', 'headers']);
const ARGS_MARKER = /^<\d+ args redacted>$/;
export const REDACTED = '<redacted>';

export class RedactionError extends Error {}

/**
 * Keys stay visible; values under env, headers and args, and under
 * secret-looking keys, are replaced.
 */
export function redact(value: unknown, key = ''): unknown {
  if (REDACT_WHOLE.has(key)) {
    if (isRecord(value)) {
      // on/off flags are shown; any other value may be a secret
      return Object.fromEntries(
        Object.entries(value).map(([name, inner]) => [
          name,
          typeof inner === 'boolean' || FLAG_VALUE.test(String(inner))
            ? inner
            : REDACTED,
        ]),
      );
    }
    if (Array.isArray(value))
      return value.length ? [`<${value.length} args redacted>`] : [];
    return REDACTED;
  }
  if (
    SECRET_KEY.test(key) &&
    !isRecord(value) &&
    !Array.isArray(value) &&
    typeof value !== 'boolean'
  )
    return REDACTED;
  if (isRecord(value))
    return Object.fromEntries(
      Object.entries(value).map(([name, inner]) => [name, redact(inner, name)]),
    );
  if (Array.isArray(value)) return value.map((item) => redact(item));
  return value;
}

/**
 * The page showed the file redacted: returns the text to write. Throws on
 * invalid JSON or an unresolvable marker.
 */
export function restoreRedacted(content: string, realPath: string): string {
  const edited: unknown = JSON.parse(content);
  const stored: unknown = JSON.parse(readFileSync(realPath, 'utf8'));
  return JSON.stringify(unredact(edited, stored), null, 2) + '\n';
}

/**
 * Puts the stored value back wherever the edited JSON still holds a redaction
 * marker. A marker with no stored value at the same path cannot be resolved and
 * throws RedactionError.
 */
export function unredact(edited: unknown, stored: unknown, at = '$'): unknown {
  if (edited === REDACTED) {
    if (stored == null)
      throw new RedactionError(
        `${at}: ${REDACTED} with no stored value at that path`,
      );
    return stored;
  }
  if (
    Array.isArray(edited) &&
    edited.length === 1 &&
    typeof edited[0] === 'string' &&
    ARGS_MARKER.test(edited[0])
  ) {
    if (!Array.isArray(stored))
      throw new RedactionError(
        `${at}: ${edited[0]} with no stored list at that path`,
      );
    return stored;
  }
  if (isRecord(edited)) {
    const storedRecord = isRecord(stored) ? stored : {};
    return Object.fromEntries(
      Object.entries(edited).map(([key, value]) => [
        key,
        unredact(value, storedRecord[key], `${at}.${key}`),
      ]),
    );
  }
  if (Array.isArray(edited)) {
    const storedList = Array.isArray(stored) ? stored : [];
    return edited.map((value, index) =>
      unredact(value, storedList[index], `${at}[${index}]`),
    );
  }
  return edited;
}
