import { parseTree, type ParseError } from 'jsonc-parser';
import type { RunestoneFormat } from './ports.js';

/** Every format a Runestone can be saved in: the route enum and the list filter read this. */
export const RUNESTONE_FORMATS: readonly RunestoneFormat[] = ['json', 'jsonc', 'jsonl'];

/** Each format's name in a refusal: "document is not valid JSONL". */
export const FORMAT_LABEL: Record<RunestoneFormat, string> = {
  json: 'JSON',
  jsonc: 'JSONC',
  jsonl: 'JSONL',
};

/** True when the text holds an unpaired UTF-16 surrogate, which UTF-8 cannot carry. */
function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
      else return true;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/**
 * JSON Lines (PLAN-44): one strict JSON value per line, the client's
 * `core/json/jsonl.ts` rules exactly. Lines end at LF or CRLF; any other CR is
 * an error, never a separator; one final line break ends the last record
 * rather than opening an empty one; a blank or whitespace-only line, an empty
 * document, a byte-order mark (JSON.parse refuses it) and an unpaired
 * surrogate are all invalid. Every line must pass `JSON.parse`, which is what
 * strict JSON has always been checked with here.
 */
function isValidJsonl(content: string): boolean {
  if (content.length === 0 || hasLoneSurrogate(content)) return false;
  const lines = content.split('\n');
  // A final line break ends the last record: the empty string after it is no line.
  const terminated = content.endsWith('\n');
  if (terminated) lines.pop();
  for (const [index, raw] of lines.entries()) {
    // Only a CR an LF follows is a CRLF; one at the very end of the text is bare.
    const crlf = (index < lines.length - 1 || terminated) && raw.endsWith('\r');
    const line = crlf ? raw.slice(0, -1) : raw;
    if (line.includes('\r') || /^[ \t]*$/.test(line)) return false;
    try {
      JSON.parse(line);
    } catch {
      // Ordinary control flow: one line that is not JSON makes the document invalid.
      return false;
    }
  }
  return true;
}

/**
 * Is this text a valid document in its format (PLAN-42, PLAN-44)? Pure, like
 * `slug.ts`.
 *
 * Strict JSON keeps the `JSON.parse` check it always had, so nothing a client
 * could save before changes. JSONC is JSON plus `//` and block comments and
 * trailing commas, and nothing else (no JSON5): `jsonc-parser`, the release the
 * client validates with, configured exactly as the client's JSONC mode is, so
 * the editor and the server agree on what saves. JSONL is checked line by line.
 */
export function isValidDocument(content: string, format: RunestoneFormat): boolean {
  if (format === 'jsonl') return isValidJsonl(content);
  if (format === 'jsonc') {
    const errors: ParseError[] = [];
    parseTree(content, errors, {
      disallowComments: false,
      allowTrailingComma: true,
      allowEmptyContent: false,
    });
    return errors.length === 0;
  }
  try {
    JSON.parse(content);
    return true;
  } catch {
    // Ordinary control flow: "not JSON" is this function's whole answer.
    return false;
  }
}

/**
 * The media type the public raw URL serves each format as. `application/jsonl`
 * is Bifrost's name for JSON Lines, not an IANA-registered type.
 */
export const RAW_MEDIA_TYPE: Record<RunestoneFormat, string> = {
  json: 'application/json',
  jsonc: 'application/jsonc',
  jsonl: 'application/jsonl',
};

/**
 * What the raw URL sends a document as. Strict JSON is always
 * `application/json`, which browsers render. JSONC and JSONL are their own
 * type for every client that asks for it or takes anything (curl, the CLI,
 * fetch), but no browser renders either: a page navigation — an `Accept` that
 * names `text/html` and not the document's own type — gets the same bytes as
 * `text/plain`, so the Pensieve's API link and `bifrost preview` show the
 * document instead of downloading it.
 */
export function rawMediaType(format: RunestoneFormat, accept: string | undefined): string {
  if (format === 'json') return RAW_MEDIA_TYPE.json;
  const own = RAW_MEDIA_TYPE[format];
  const wanted = (accept ?? '').toLowerCase();
  if (wanted.includes('text/html') && !wanted.includes(own)) return 'text/plain';
  return own;
}
