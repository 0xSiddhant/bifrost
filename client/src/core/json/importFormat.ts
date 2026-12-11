import { parseTree, type ParseError } from 'jsonc-parser';
import { FORMAT_FILE, JSON_FORMATS, PARSE_OPTIONS, type JsonFormat } from './jsonc';

/**
 * Which format an imported file opens as in Runestone (PLAN-45): one rule for
 * the file picker, a drop and a URL import alike.
 *
 * 1. `.jsonl` (or `application/jsonl`) is JSONL, and `.jsonc` (or
 *    `application/jsonc`) is JSONC, always, whatever the contents.
 * 2. `.json` (or `application/json`) is JSON, unless the text fails strict
 *    JSON and passes as JSONC: then it opens as JSONC, with one notice (a
 *    `tsconfig.json` full of comments used to open red). A file that fails
 *    both opens as JSON, its errors shown as before. Valid strict JSON is
 *    never promoted, and the second parse runs only for a file that was about
 *    to open red, so a large strict document pays nothing extra.
 * 3. Any other name: null, and the editor keeps its current format.
 */

export const JSONC_PROMOTED_NOTICE = 'Opened as JSONC: it has comments or trailing commas';

export interface ImportFormat {
  format: JsonFormat;
  /** A `.json` file that opened as JSONC: say so. */
  promoted: boolean;
}

/** The format a file's name or media type says it is, before its contents are read. */
export function declaredFormat(name: string, type: string): JsonFormat | null {
  const lower = name.toLowerCase();
  // Most specific first: `.jsonl` and `.jsonc` before `.json`.
  const order: JsonFormat[] = [...JSON_FORMATS].sort(
    (a, b) => FORMAT_FILE[b].extension.length - FORMAT_FILE[a].extension.length,
  );
  for (const format of order) {
    if (lower.endsWith(FORMAT_FILE[format].extension) || type === FORMAT_FILE[format].mimeType) {
      return format;
    }
  }
  return null;
}

/** Does this text parse in this format with no error at all? */
export function isCleanAs(text: string, format: JsonFormat): boolean {
  const errors: ParseError[] = [];
  parseTree(text, errors, PARSE_OPTIONS[format]);
  return errors.length === 0;
}

export function resolveImportFormat(
  name: string,
  type: string,
  text: string,
  clean: (text: string, format: JsonFormat) => boolean = isCleanAs,
): ImportFormat | null {
  const declared = declaredFormat(name, type);
  if (declared !== 'json') return declared === null ? null : { format: declared, promoted: false };
  if (clean(text, 'json')) return { format: 'json', promoted: false };
  if (clean(text, 'jsonc')) return { format: 'jsonc', promoted: true };
  return { format: 'json', promoted: false };
}
