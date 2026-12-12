import { formatBytes } from '../format';
import { EDITOR_FILES, editorAccepts, editorFor, type EditorId } from './editors';
import {
  GITHUB_MESSAGES,
  GithubError,
  decodeUtf8,
  fetchGistRaw,
  githubRequest,
  type GithubRequest,
  type GithubResponse,
  type RateInfo,
} from './request';
import {
  candidateSplits,
  encodePath,
  gistAnchor,
  parseGithubUrl,
  refMayBeLonger,
  type GithubLink,
  type Split,
} from './url';

/**
 * From a pasted GitHub link to a `File` an editor can import (PLAN-45). The
 * editor's own import funnel then runs on that `File` exactly as it runs on
 * one from the file picker, so a URL import gets the same cap, title, toast
 * and (for JSONL) byte rules.
 *
 * Requests are spent deliberately: a link of the wrong type, a folder in an
 * editor with no README rule, or a malformed link is refused before any
 * request; a `main` or tag link costs one; a branch with slashes up to three.
 */

export interface ImportRules {
  /** The editor's name, for refusals ("Runestone opens …"). */
  editor: string;
  /** Does this editor open a file with this name? The same test its drop uses. */
  accepts(name: string): boolean;
  /** For refusals: ".json and .jsonc files". */
  acceptsLabel: string;
  /** Edda only: a repository or /tree/ link loads that directory's README. */
  readme?: boolean;
  /** The editor's document cap in bytes; null = none. */
  maxBytes: number | null;
}

export interface GistEntry {
  name: string;
  sizeBytes: number;
  language: string | null;
  /** The text, when the Gist API sent it whole; null when `truncated`. */
  text: string | null;
  /**
   * Set only when `truncated` and the full text can be fetched.
   * An entry with both `text` and `rawUrl` null cannot be imported: the dialog
   * lists it as too large and points at GitHub.
   */
  rawUrl: string | null;
}

export type ImportOutcome =
  /** A `File` built from the downloaded bytes, so the editor's picker code runs on it unchanged. */
  | { kind: 'file'; file: File; rate: RateInfo | null }
  | {
      kind: 'pick';
      entries: GistEntry[];
      preselect: string | null;
      rate: RateInfo | null;
      /** The Gist's own page, for an entry too large to import here. */
      gistUrl: string;
    };

/** A refusal whose `message` is already written for the visitor. */
export class ImportRefusal extends Error {
  constructor(
    message: string,
    /** Where to open the thing on GitHub instead, when there is such a place. */
    readonly href: string | null = null,
    /** GitHub's budget from the answer that led here; null when nothing was asked. */
    readonly rate: RateInfo | null = null,
  ) {
    super(message);
    this.name = 'ImportRefusal';
  }
}

/** An editor's rules from the shared table, with its build-time cap. */
export function importRulesFor(
  id: EditorId,
  maxBytes: number | null,
  options: { readme?: boolean } = {},
): ImportRules {
  const files = EDITOR_FILES[id];
  return {
    editor: files.editor,
    accepts: (name) => editorAccepts(id, name),
    acceptsLabel: files.label,
    readme: options.readme ?? false,
    maxBytes,
  };
}

/** Raw bytes for a file; JSON is what a folder, a submodule or a dangling symlink answers. */
const RAW = 'application/vnd.github.raw+json';
/** The default JSON (README, Gist). Safelisted like any Accept value: no preflight. */
const JSON_ACCEPT = 'application/vnd.github+json';
/**
 * README and Gist answers are JSON with the text inside; bounded so a hostile
 * one cannot fill memory. Not in `.env`: it guards the visitor's browser, the
 * standalone build has no server to read it from, and the file itself is
 * still held to the editor's own cap (`ImportRules.maxBytes`).
 */
const METADATA_CAP = 8 * 1024 * 1024;
/** A README's name when it has no extension; any other must be one the editor opens. */
const BARE_README = /^readme$/i;

export const IMPORT_MESSAGES = {
  cap: (maxBytes: number) => `That file is over the ${formatBytes(maxBytes)} limit.`,
  wrongType: (rules: ImportRules, name: string) => {
    const other = editorFor(name);
    const elsewhere = other && other.editor !== rules.editor ? ` Open it in ${other.editor}.` : '';
    return `${rules.editor} opens ${rules.acceptsLabel}; this one is ${name}.${elsewhere}`;
  },
  folder: (rules: ImportRules, kind: 'repo' | 'tree') =>
    `Paste a link to a file: that is a ${kind === 'repo' ? 'repository' : 'folder'}, and ${rules.editor} opens ${rules.acceptsLabel}.`,
  notAFile: 'That link is a folder, a submodule or a link to outside the repository, not a file.',
  longRef:
    ' A branch or tag with more than three parts in its name (a/b/c/d) cannot be told apart from the path.',
  readmeType: (rules: ImportRules, name: string) =>
    `This README is ${name}; ${rules.editor} opens ${rules.acceptsLabel}.`,
  readmeTooLarge:
    'This README is over 1 MB, more than GitHub sends here. Open it on GitHub instead.',
  gistNone: (rules: ImportRules, names: string[]) =>
    `This Gist holds ${listNames(names)}; ${rules.editor} opens ${rules.acceptsLabel}.`,
  gistFileMissing: (name: string, names: string[]) =>
    `This Gist has no file named ${name}; it holds ${listNames(names)}.`,
  gistEntryTooLarge: (name: string) =>
    `${name} is too large for GitHub to send here. Open the Gist on GitHub instead.`,
  unreadable: "GitHub's answer could not be read.",
} as const;

/** Parse, fetch, and decide. Throws `GithubError` or `ImportRefusal`; never returns a partial file. */
export async function resolveGithubUrl(
  input: string,
  rules: ImportRules,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ImportOutcome> {
  const parsed = parseGithubUrl(input);
  if (!parsed.ok) throw new ImportRefusal(parsed.reason);
  const { link } = parsed;
  const ask = (request: GithubRequest) => githubRequest({ ...request, signal }, fetchImpl);
  switch (link.kind) {
    case 'file':
      return loadFile(link, rules, ask);
    case 'repo':
    case 'tree':
      if (!rules.readme) throw new ImportRefusal(IMPORT_MESSAGES.folder(rules, link.kind));
      return loadReadme(link, rules, ask);
    case 'gist':
      return loadGist(link, rules, ask, fetchImpl, signal);
  }
}

/**
 * The file a visitor chose from a `pick` outcome: its text as sent, or fetched
 * from `rawUrl` when it was truncated. Applies `rules.maxBytes` either way.
 */
export async function loadGistEntry(
  entry: GistEntry,
  rules: ImportRules,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  gistUrl: string | null = null,
): Promise<File> {
  if (rules.maxBytes !== null && entry.sizeBytes > rules.maxBytes) throw overCap(rules, null, null);
  if (entry.text !== null) {
    const bytes = new TextEncoder().encode(entry.text);
    if (rules.maxBytes !== null && bytes.byteLength > rules.maxBytes)
      throw overCap(rules, null, null);
    return new File([bytes], entry.name);
  }
  if (entry.rawUrl !== null) {
    const response = await withCap(rules, () =>
      fetchGistRaw(entry.rawUrl ?? '', { maxBytes: rules.maxBytes, signal }, fetchImpl),
    );
    return new File([response.bytes], entry.name);
  }
  throw new ImportRefusal(IMPORT_MESSAGES.gistEntryTooLarge(entry.name), gistUrl);
}

type Ask = (request: GithubRequest) => Promise<GithubResponse>;

async function loadFile(
  link: Extract<GithubLink, { kind: 'file' }>,
  rules: ImportRules,
  ask: Ask,
): Promise<ImportOutcome> {
  const name = link.rest[link.rest.length - 1] ?? '';
  if (!rules.accepts(name)) throw new ImportRefusal(IMPORT_MESSAGES.wrongType(rules, name));
  const repo = `/repos/${encodeURIComponent(link.owner)}/${encodeURIComponent(link.repo)}`;
  const response = await walk(link.rest, 1, (split) =>
    withCap(rules, () =>
      ask({
        path: `${repo}/contents/${encodePath(split.path)}?ref=${encodeURIComponent(split.ref)}`,
        accept: RAW,
        maxBytes: rules.maxBytes,
      }),
    ),
  );
  if (isContentsMetadata(response)) {
    throw new ImportRefusal(IMPORT_MESSAGES.notAFile, null, response.rate);
  }
  return { kind: 'file', file: new File([response.bytes], name), rate: response.rate };
}

interface ReadmeAnswer {
  name: string;
  size: number;
  encoding: string;
  content: string;
  html_url: string | null;
}

async function loadReadme(
  link: Extract<GithubLink, { kind: 'repo' | 'tree' }>,
  rules: ImportRules,
  ask: Ask,
): Promise<ImportOutcome> {
  const repo = `/repos/${encodeURIComponent(link.owner)}/${encodeURIComponent(link.repo)}`;
  const readmeOf = (split: { ref: string | null; path: string[] }) =>
    ask({
      path: `${repo}/readme${split.path.length > 0 ? `/${encodePath(split.path)}` : ''}${
        split.ref === null ? '' : `?ref=${encodeURIComponent(split.ref)}`
      }`,
      accept: JSON_ACCEPT,
      maxBytes: METADATA_CAP,
    });
  // A repository's own page names no ref: GitHub's default branch, in one request.
  const response =
    link.kind === 'repo'
      ? await readmeOf({ ref: null, path: [] })
      : await walk(link.rest, 0, readmeOf);
  const readme = readJson(response, asReadme);
  if (!BARE_README.test(readme.name) && !rules.accepts(readme.name)) {
    throw new ImportRefusal(
      IMPORT_MESSAGES.readmeType(rules, readme.name),
      readme.html_url,
      response.rate,
    );
  }
  if (rules.maxBytes !== null && readme.size > rules.maxBytes) {
    throw overCap(rules, response.status, response.rate);
  }
  // GitHub sends a README over 1 MB with its content empty.
  if (readme.encoding !== 'base64' || (readme.content === '' && readme.size > 0)) {
    throw new ImportRefusal(IMPORT_MESSAGES.readmeTooLarge, readme.html_url, response.rate);
  }
  const bytes = base64Bytes(readme.content);
  if (bytes === null) throw new ImportRefusal(IMPORT_MESSAGES.unreadable, null, response.rate);
  if (rules.maxBytes !== null && bytes.byteLength > rules.maxBytes) {
    throw overCap(rules, response.status, response.rate);
  }
  return { kind: 'file', file: new File([bytes], readme.name), rate: response.rate };
}

interface GistFileAnswer {
  filename: string;
  size: number;
  language: string | null;
  truncated: boolean;
  content: string | null;
  raw_url: string | null;
}

async function loadGist(
  link: Extract<GithubLink, { kind: 'gist' }>,
  rules: ImportRules,
  ask: Ask,
  fetchImpl: typeof fetch,
  signal: AbortSignal | undefined,
): Promise<ImportOutcome> {
  // A raw link names its file: a wrong type is refused before any request.
  if (link.fileName !== null && !rules.accepts(link.fileName)) {
    throw new ImportRefusal(IMPORT_MESSAGES.wrongType(rules, link.fileName));
  }
  const response = await ask({
    path: `/gists/${encodeURIComponent(link.id)}${
      link.revision === null ? '' : `/${encodeURIComponent(link.revision)}`
    }`,
    accept: JSON_ACCEPT,
    maxBytes: METADATA_CAP,
  });
  const { files, htmlUrl } = readJson(response, asGist);
  const gistUrl = htmlUrl ?? `https://gist.github.com/${encodeURIComponent(link.id)}`;
  // A raw link names its file exactly: if the Gist no longer holds it (deleted
  // or renamed), another file is not what was linked. A page's `#file-` anchor
  // is only a hint, as on GitHub, so a stale one falls back to the list.
  const hinted =
    link.fileName !== null
      ? (files.find((file) => file.filename === link.fileName) ?? null)
      : (files.find((file) => link.anchor !== null && gistAnchor(file.filename) === link.anchor) ??
        null);
  if (link.fileName !== null && hinted === null) {
    throw new ImportRefusal(
      IMPORT_MESSAGES.gistFileMissing(
        link.fileName,
        files.map((file) => file.filename),
      ),
      gistUrl,
      response.rate,
    );
  }
  if (hinted && !rules.accepts(hinted.filename)) {
    throw new ImportRefusal(IMPORT_MESSAGES.wrongType(rules, hinted.filename), null, response.rate);
  }
  const accepted = files.filter((file) => rules.accepts(file.filename)).map(entryOf);
  if (accepted.length === 0) {
    throw new ImportRefusal(
      IMPORT_MESSAGES.gistNone(
        rules,
        files.map((file) => file.filename),
      ),
      gistUrl,
      response.rate,
    );
  }
  const [only] = accepted;
  if (only && accepted.length === 1) {
    const file = await loadGistEntry(only, rules, fetchImpl, signal, gistUrl);
    return { kind: 'file', file, rate: response.rate };
  }
  return {
    kind: 'pick',
    entries: accepted,
    preselect: hinted?.filename ?? null,
    rate: response.rate,
    gistUrl,
  };
}

function entryOf(file: GistFileAnswer): GistEntry {
  return {
    name: file.filename,
    sizeBytes: file.size,
    language: file.language,
    text: file.truncated ? null : (file.content ?? null),
    rawUrl:
      file.truncated && file.raw_url !== null && isGistRawUrl(file.raw_url) ? file.raw_url : null,
  };
}

function isGistRawUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.host === 'gist.githubusercontent.com';
  } catch {
    // Ordinary validation: not an address at all, so not one to fetch.
    return false;
  }
}

/**
 * Try each reading of an ambiguous ref + path, shortest ref first, and stop at
 * the first answer that is not a 404. Anything else (a rate limit, a network
 * failure) stops the walk at once: a later reading would meet the same thing.
 * GitHub's plain "Not Found" (the ref resolved, the path did not) does not
 * stop it: a tag `release` and a branch `release/1.90` can both exist, and
 * the file may be on the longer one. A typo therefore costs every reading.
 */
async function walk<T>(
  rest: readonly string[],
  minPath: 0 | 1,
  attempt: (split: Split) => Promise<T>,
): Promise<T> {
  let last: GithubError | null = null;
  for (const split of candidateSplits(rest, minPath)) {
    try {
      return await attempt(split);
    } catch (error) {
      if (!(error instanceof GithubError) || error.kind !== 'not-found') throw error;
      last = error;
    }
  }
  const longer = refMayBeLonger(rest, minPath) ? IMPORT_MESSAGES.longRef : '';
  throw new GithubError(
    'not-found',
    `${GITHUB_MESSAGES.notFound}${longer}`,
    last?.status ?? 404,
    last?.rate ?? null,
  );
}

/** The cap refusal in the picker's own words, whichever request passed it. */
async function withCap<T>(rules: ImportRules, request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (error instanceof GithubError && error.kind === 'too-large') {
      throw overCap(rules, error.status, error.rate);
    }
    throw error;
  }
}

function overCap(rules: ImportRules, status: number | null, rate: RateInfo | null): GithubError {
  return new GithubError('too-large', IMPORT_MESSAGES.cap(rules.maxBytes ?? 0), status, rate);
}

/**
 * What the Contents API answers instead of a file's bytes, even under the raw
 * media type: a folder's listing (an array), or the object describing a
 * submodule or a symlink that leads outside the repository. Both the JSON
 * content type and GitHub's own metadata shape are required, so a `.json`
 * file can never be mistaken for one.
 */
function isContentsMetadata(response: GithubResponse): boolean {
  if (!/^application\/json\b/i.test(response.contentType)) return false;
  let value: unknown;
  try {
    value = JSON.parse(decodeUtf8(response.bytes));
  } catch {
    // Ordinary control flow: not JSON at all, so it is the file itself.
    return false;
  }
  const described = (item: unknown): boolean =>
    typeof item === 'object' &&
    item !== null &&
    ['dir', 'file', 'symlink', 'submodule'].includes(String((item as { type?: unknown }).type)) &&
    typeof (item as { sha?: unknown }).sha === 'string' &&
    typeof (item as { _links?: unknown })._links === 'object';
  // Git keeps no empty folder, so an empty array is a file holding `[]`.
  return Array.isArray(value) ? value.length > 0 && value.every(described) : described(value);
}

function readJson<T>(response: GithubResponse, read: (value: unknown) => T | null): T {
  let value: unknown;
  try {
    value = JSON.parse(decodeUtf8(response.bytes));
  } catch {
    // Reported to the visitor as unreadable, below.
    value = null;
  }
  const answer = read(value);
  if (answer === null) throw new ImportRefusal(IMPORT_MESSAGES.unreadable, null, response.rate);
  return answer;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function asReadme(value: unknown): ReadmeAnswer | null {
  if (!isRecord(value)) return null;
  const { name, size, encoding, content, html_url: htmlUrl } = value;
  if (typeof name !== 'string' || typeof size !== 'number') return null;
  return {
    name,
    size,
    encoding: typeof encoding === 'string' ? encoding : '',
    content: typeof content === 'string' ? content : '',
    html_url: typeof htmlUrl === 'string' ? htmlUrl : null,
  };
}

function asGist(value: unknown): { files: GistFileAnswer[]; htmlUrl: string | null } | null {
  if (!isRecord(value) || !isRecord(value.files)) return null;
  const files: GistFileAnswer[] = [];
  for (const raw of Object.values(value.files)) {
    if (!isRecord(raw) || typeof raw.filename !== 'string') continue;
    files.push({
      filename: raw.filename,
      size: typeof raw.size === 'number' ? raw.size : 0,
      language: typeof raw.language === 'string' ? raw.language : null,
      truncated: raw.truncated === true,
      content: typeof raw.content === 'string' ? raw.content : null,
      raw_url: typeof raw.raw_url === 'string' ? raw.raw_url : null,
    });
  }
  return { files, htmlUrl: typeof value.html_url === 'string' ? value.html_url : null };
}

/** GitHub's base64 (wrapped at 60 columns) to bytes; null when it is not base64. */
function base64Bytes(content: string): Uint8Array<ArrayBuffer> | null {
  let binary: string;
  try {
    binary = atob(content.replace(/\s+/g, ''));
  } catch {
    // Reported to the visitor as unreadable by the caller.
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function listNames(names: string[]): string {
  if (names.length === 0) return 'no files';
  const shown = names.slice(0, 4);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  if (shown.length === 1) return shown[0] ?? '';
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}
