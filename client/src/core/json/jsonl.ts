import { createScanner, parseTree, type ParseError } from 'jsonc-parser';
import { issuesOf, treeShape, type JsonIssue } from './basics';
import { PARSE_OPTIONS, sortJsoncKeys } from './jsonc';

/**
 * JSON Lines (PLAN-44): one strict JSON value per physical line, and nothing
 * else.
 *
 * - A line ends at LF or CRLF. A carriage return anywhere else is an error,
 *   never a separator, and one final line terminator ends the last record
 *   rather than opening an empty one.
 * - A record is any JSON value (object, array, string, number, boolean,
 *   `null`), checked as strict JSON on its own: no comments, no trailing
 *   commas, nothing from JSON5, and no value spanning two lines.
 * - A blank or whitespace-only line is an invalid record, not one to skip
 *   (skipping it would shift every line number after it), and an empty
 *   document is invalid.
 * - The text must be encodable as UTF-8: no byte-order mark, no unpaired
 *   surrogate. Bytes that are not UTF-8 at all are caught on import, before
 *   they become text (`decodeJsonlFile`).
 *
 * A record is valid only when `JSON.parse` accepts it, exactly as the server
 * checks it, so the editor and the hub agree on what saves. Every transform
 * here copies raw value tokens from the source and checks its own output; each
 * answers `null` rather than return something it cannot vouch for.
 */

/** One physical line of a JSONL document. */
export interface JsonlLine {
  /** One-based line number, counting LF line breaks. */
  line: number;
  /** Offset of the line's first character. */
  from: number;
  /** Offset just past its content, before the CRLF or LF that ends it. */
  to: number;
  /** The record's value, without the whitespace around it; null on an invalid line. */
  value: { from: number; to: number } | null;
  /** The line's first problem, at document offsets; null on a valid line. */
  issue: JsonIssue | null;
}

export interface JsonlDocument {
  lines: JsonlLine[];
  /** One issue per invalid line, in line order; or one for an empty document. */
  issues: JsonIssue[];
}

export const JSONL_MESSAGES = {
  empty: 'Empty document: JSONL needs at least one line holding a JSON value',
  blank: 'Blank line: every JSONL line holds one JSON value',
  bareCr: 'A lone carriage return is not a JSONL line break: end lines with LF or CRLF',
  bom: 'A byte-order mark (U+FEFF) is not allowed in JSONL',
  surrogate: 'An unpaired surrogate cannot be encoded as UTF-8',
  notJson: 'Not valid JSON',
  oneLine: 'a JSONL record must fit on one line',
} as const;

const LF = 10;
const CR = 13;
const BOM = 0xfeff;

/** Only spaces and tabs: what JSON calls whitespace, once the line break is gone. */
const BLANK = /^[ \t]*$/;

/** Offset of the first unpaired UTF-16 surrogate in `text`, or -1. */
function firstLoneSurrogate(text: string): number {
  // A loop, not a lookbehind regex: a lookbehind is a syntax error on the
  // older iPads this app still loads on, and it would take the chunk down.
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
      else return i;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return i;
    }
  }
  return -1;
}

function checkLine(text: string, line: number, from: number, to: number): JsonlLine {
  const content = text.slice(from, to);
  // Encoding and line-ending problems win over syntax errors on the same line:
  // they have to be fixed whatever else is wrong, and they masquerade as
  // syntax errors (a CR inside a string reads as an unterminated string).
  const problems: JsonIssue[] = [];
  const cr = content.indexOf('\r');
  if (cr !== -1) problems.push({ offset: from + cr, length: 1, message: JSONL_MESSAGES.bareCr });
  if (from === 0 && content.charCodeAt(0) === BOM) {
    problems.push({ offset: 0, length: 1, message: JSONL_MESSAGES.bom });
  }
  const surrogate = firstLoneSurrogate(content);
  if (surrogate !== -1) {
    problems.push({ offset: from + surrogate, length: 1, message: JSONL_MESSAGES.surrogate });
  }
  if (problems.length === 0 && BLANK.test(content)) {
    const issue = { offset: from, length: Math.max(to - from, 1), message: JSONL_MESSAGES.blank };
    return { line, from, to, value: null, issue };
  }

  const errors: ParseError[] = [];
  const root = parseTree(content, errors, PARSE_OPTIONS.json);
  const syntax = problems.length === 0 ? issuesOf(errors)[0] : undefined;
  if (syntax) {
    // Running out of line is the usual sign of a record split over two.
    const end = content.trimEnd().length;
    problems.push({
      offset: from + syntax.offset,
      length: syntax.length,
      message:
        syntax.offset >= end ? `${syntax.message}: ${JSONL_MESSAGES.oneLine}` : syntax.message,
    });
  }
  if (problems.length === 0) {
    try {
      JSON.parse(content);
    } catch {
      // The server's own check: a record jsonc-parser passes but `JSON.parse`
      // refuses must be refused here too, or the editor would offer a save the
      // hub rejects.
      problems.push({
        offset: from,
        length: Math.max(to - from, 1),
        message: JSONL_MESSAGES.notJson,
      });
    }
  }
  if (problems.length > 0) {
    const first = problems.reduce((best, next) => (next.offset < best.offset ? next : best));
    return { line, from, to, value: null, issue: first };
  }
  // Valid, so the parser found exactly one root value on the line.
  const value = root
    ? { from: from + root.offset, to: from + root.offset + root.length }
    : { from, to };
  return { line, from, to, value, issue: null };
}

/**
 * Check each physical line of a non-empty text in order, handing each to
 * `visit`; stops early when `visit` answers false.
 */
function walkLines(text: string, visit: (line: JsonlLine) => boolean): void {
  let start = 0;
  for (let number = 1; ; number += 1) {
    const lf = text.indexOf('\n', start);
    const end = lf === -1 ? text.length : lf;
    // CRLF: the CR belongs to the line break. A CR anywhere else stays in the
    // content, where `checkLine` reports it.
    const to = lf !== -1 && end > start && text.charCodeAt(end - 1) === CR ? end - 1 : end;
    if (!visit(checkLine(text, number, start, to))) return;
    // A final line break ends the last record; it does not open another.
    if (lf === -1 || lf + 1 >= text.length) return;
    start = lf + 1;
  }
}

/** Every physical line of the text, each checked as one record. */
export function parseJsonl(text: string): JsonlDocument {
  if (text.length === 0) {
    return { lines: [], issues: [{ offset: 0, length: 1, message: JSONL_MESSAGES.empty }] };
  }
  const lines: JsonlLine[] = [];
  const issues: JsonIssue[] = [];
  walkLines(text, (line) => {
    lines.push(line);
    if (line.issue) issues.push(line.issue);
    return true;
  });
  return { lines, issues };
}

/**
 * Is the text a valid JSONL document: at least one line, every line a record?
 * Stops at the first invalid line, so asking it of a large document that is
 * not JSONL (the JSON mode hint, content detection) costs one line, not all.
 */
export function isValidJsonl(text: string): boolean {
  if (text.length === 0) return false;
  let valid = true;
  walkLines(text, (line) => (valid = line.issue === null));
  return valid;
}

/** The line holding `offset` (a line break belongs to the line it ends); null when there is none. */
export function jsonlLineAt(doc: JsonlDocument, offset: number): JsonlLine | null {
  const { lines } = doc;
  let low = 0;
  let high = lines.length - 1;
  let found: JsonlLine | null = null;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const line = lines[mid];
    if (!line) break;
    if (line.from <= offset) {
      found = line;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found ?? lines[0] ?? null;
}

/**
 * Offset of a physical line's first character in `text` (one-based, LF line
 * breaks, a final line break opening no line), without parsing anything; null
 * when the text has fewer lines. For moving to a line in a buffer that may be
 * newer than the last parse of it.
 */
export function jsonlLineStart(text: string, line: number): number | null {
  if (text.length === 0 || !Number.isSafeInteger(line) || line < 1) return null;
  let start = 0;
  for (let number = 1; number < line; number += 1) {
    const lf = text.indexOf('\n', start);
    if (lf === -1 || lf + 1 >= text.length) return null;
    start = lf + 1;
  }
  return start;
}

/** The record text of a valid line, exactly as written; null on an invalid one. */
export function recordText(text: string, line: JsonlLine): string | null {
  return line.value ? text.slice(line.value.from, line.value.to) : null;
}

/** Nodes and depth over every valid record, for the status line. */
export function jsonlShape(text: string, doc: JsonlDocument): { nodes: number; depth: number } {
  let nodes = 0;
  let depth = 0;
  for (const line of doc.lines) {
    const record = recordText(text, line);
    if (record === null) continue;
    const shape = treeShape(parseTree(record, undefined, PARSE_OPTIONS.json));
    nodes += shape.nodes;
    depth = Math.max(depth, shape.depth);
  }
  return { nodes, depth };
}

// jsonc-parser publishes SyntaxKind/ScanError as ambient const enums, which
// isolatedModules cannot import — these are their published numeric values.
const COMMA = 5;
const COLON = 6;
const EOF = 17;
const SCAN_ERROR_NONE = 0;

/** The record's tokens, trivia skipped; null when the scanner hits a broken one. */
function tokensOf(text: string): Array<{ kind: number; text: string }> | null {
  const scanner = createScanner(text, /* ignoreTrivia */ true);
  const tokens: Array<{ kind: number; text: string }> = [];
  for (;;) {
    const kind = scanner.scan();
    if (kind === EOF) return tokens;
    if (scanner.getTokenError() !== SCAN_ERROR_NONE) return null;
    const start = scanner.getTokenOffset();
    tokens.push({ kind, text: text.slice(start, start + scanner.getTokenLength()) });
  }
}

/**
 * One record on one line, every token copied as written: `spaced` puts a
 * space after each `,` and `:` (`{"a": 1, "b": [1, 2]}`), otherwise nothing
 * goes between tokens (`{"a":1,"b":[1,2]}`).
 */
function oneLine(text: string, spaced: boolean): string | null {
  const tokens = tokensOf(text);
  if (!tokens) return null;
  let out = '';
  for (const token of tokens) {
    out += token.text;
    if (spaced && (token.kind === COMMA || token.kind === COLON)) out += ' ';
  }
  return out;
}

/** The same tokens, in the same order: only the whitespace between them moved. */
function sameTokens(before: string, after: string): boolean {
  const a = tokensOf(before);
  const b = tokensOf(after);
  return (
    a !== null &&
    b !== null &&
    a.length === b.length &&
    a.every((token, index) => token.text === b[index]?.text)
  );
}

/**
 * Rewrite every record and nothing else: each line's content is replaced, its
 * line break kept, and the number and order of lines never change. All or
 * nothing — null when any line is invalid, a record's rewrite fails its check
 * or breaks a line, or the result does not read back as the same number of
 * valid records.
 */
function rewriteRecords(
  text: string,
  rewrite: (record: string) => string | null,
  check: (before: string, after: string) => boolean,
): string | null {
  const doc = parseJsonl(text);
  if (doc.issues.length > 0) return null;
  let out = '';
  let cursor = 0;
  for (const line of doc.lines) {
    const record = recordText(text, line);
    if (record === null) return null;
    const next = rewrite(record);
    if (next === null || /[\r\n]/.test(next) || !check(record, next)) return null;
    out += text.slice(cursor, line.from) + next;
    cursor = line.to;
  }
  out += text.slice(cursor);
  const after = parseJsonl(out);
  if (after.issues.length > 0 || after.lines.length !== doc.lines.length) return null;
  return out;
}

/** Format, JSONL's way: each record on its own line, a space after every `,` and `:`. */
export function formatJsonl(text: string): string | null {
  return rewriteRecords(text, (record) => oneLine(record, true), sameTokens);
}

/** Minify each record on its own line; raw tokens are kept as written. */
export function minifyJsonl(text: string): string | null {
  return rewriteRecords(text, (record) => oneLine(record, false), sameTokens);
}

/**
 * Sort every object's keys within each record, recursively, in the order
 * strict JSON's Sort keys uses; records and array elements keep their order.
 * The comment-safe sort does the work, on source slices, and checks its own
 * output (same value as a sorted parse, same raw tokens, keys in order); the
 * result is laid out as Format lays out a record.
 */
export function sortJsonlKeys(text: string): string | null {
  return rewriteRecords(
    text,
    (record) => sortJsoncKeys(record, (sorted) => oneLine(sorted, true) ?? sorted),
    () => true,
  );
}

/**
 * Copy as JSON array (PLAN-44): the records, as written, as the elements of
 * one strict JSON array. A copy, never applied to the buffer.
 *
 * Built from source slices, so raw tokens such as `9007199254740993` or `1.50`
 * survive; then read back and compared, element by element, with each line's
 * own value. Null when any line is invalid or that check fails: the caller
 * refuses, and never falls back to stringifying parsed values.
 */
export function jsonlToJsonArray(text: string): string | null {
  const doc = parseJsonl(text);
  if (doc.issues.length > 0 || doc.lines.length === 0) return null;
  const records: string[] = [];
  for (const line of doc.lines) {
    const record = recordText(text, line);
    if (record === null) return null;
    records.push(record);
  }
  const out = `[\n${records.map((record) => `  ${record}`).join(',\n')}\n]`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(out);
  } catch {
    // Unreachable for valid records; refused below rather than guessed at.
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== records.length) return null;
  const sameValues = records.every((record, index) => {
    try {
      return JSON.stringify(JSON.parse(record)) === JSON.stringify(parsed[index]);
    } catch {
      return false;
    }
  });
  if (!sameValues) return null;
  // And the raw tokens, which the value check cannot see (`1.50` parses as 1.5).
  const expected = [
    '[',
    ...records.flatMap((record, index) => [
      ...(index > 0 ? [','] : []),
      ...(tokensOf(record) ?? []).map((token) => token.text),
    ]),
    ']',
  ];
  const actual = (tokensOf(out) ?? []).map((token) => token.text);
  const sameTokenList =
    expected.length === actual.length && expected.every((token, index) => token === actual[index]);
  return sameTokenList ? out : null;
}

/**
 * Read an imported file's bytes as JSONL text without the browser's own
 * repairs: `File.text()` replaces bytes that are not UTF-8 and silently drops
 * a byte-order mark, and both must be reported instead.
 *
 * Bytes that are not UTF-8 cannot become text faithfully, so they are refused.
 * A byte-order mark is kept, as U+FEFF, so the editor reports it where it is.
 */
export function decodeJsonlFile(
  bytes: ArrayBuffer | Uint8Array,
): { ok: true; text: string; bom: boolean } | { ok: false; reason: string } {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const bom = view.length >= 3 && view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(view);
  } catch {
    // The fatal decoder's only failure: bytes that are not UTF-8.
    return { ok: false, reason: 'it is not valid UTF-8, which JSONL requires' };
  }
  // A carriage return that does not start a CRLF would turn into a line break
  // the moment the editor shows it, silently changing where records end.
  for (let i = text.indexOf('\r'); i !== -1; i = text.indexOf('\r', i + 1)) {
    if (text.charCodeAt(i + 1) !== LF) {
      const line = text.slice(0, i).split('\n').length;
      return {
        ok: false,
        reason: `line ${line} has a lone carriage return, which is not a JSONL line break`,
      };
    }
  }
  return { ok: true, text, bom };
}
