/**
 * What a pasted GitHub link points at (PLAN-45), decided from the link alone:
 * no request is made here, so a link that cannot work costs no budget.
 *
 * The parser reads the path itself rather than `URL.pathname`, which would
 * quietly resolve `..` and `%2e%2e` into a different path; any such segment,
 * an empty one inside the path, userinfo, a port or a host that is not exactly
 * one of GitHub's is refused instead. Every segment is decoded here and
 * re-encoded with `encodeURIComponent` when a request path is built, so
 * nothing in a link can add a segment, a query or a fragment of its own.
 */

export type GithubLink =
  /** A file: `/blob/…`, `/raw/…` or `raw.githubusercontent.com`; `rest` is ref + path, still unsplit. */
  | { kind: 'file'; owner: string; repo: string; rest: string[] }
  /** A folder: `/tree/<ref>[/<dir>]`; `rest` is ref + directory, still unsplit. */
  | { kind: 'tree'; owner: string; repo: string; rest: string[] }
  /** A repository's front page. */
  | { kind: 'repo'; owner: string; repo: string }
  /** A Gist, at a revision or its latest; `anchor` is GitHub's `#file-…` name for one of its files. */
  | {
      kind: 'gist';
      id: string;
      revision: string | null;
      anchor: string | null;
      fileName: string | null;
    };

export type ParseResult = { ok: true; link: GithubLink } | { ok: false; reason: string };

/** One way to read an ambiguous ref + path: the ref's segments, then the path's. */
export interface Split {
  ref: string;
  path: string[];
}

/** How many leading segments may be tried as the ref (`release/1.90/x` is three). */
export const MAX_REF_SEGMENTS = 3;
/**
 * Longer than any real link; refused before anything else is read. A fixed
 * guard on what the visitor pastes, not a deployment setting, so not in `.env`.
 */
const MAX_LINK_LENGTH = 2000;

const NAME = /^[A-Za-z0-9._-]+$/;
const HEX = /^[0-9a-f]+$/i;
const SHA = /^[0-9a-f]{40}$/i;

export const URL_MESSAGES = {
  empty: 'Paste a link to a file on GitHub, or to a Gist.',
  tooLong: 'That link is too long to be a GitHub link.',
  notGithub:
    'That is not a GitHub link. Paste a link from github.com, raw.githubusercontent.com or gist.github.com.',
  malformed: "That GitHub link doesn't point at a file Bifrost can read.",
  unsafe: 'That link has an empty, "." or ".." part in its path, which a GitHub link never needs.',
  noFile: 'Paste a link to a file: that GitHub page is not one.',
} as const;

/** GitHub's own anchor for a Gist file: lower-case, each run of other characters a `-`. */
export function gistAnchor(fileName: string): string {
  return fileName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/** Read a pasted link. Scheme optional; `http`, `https` or none. */
export function parseGithubUrl(input: string): ParseResult {
  const refuse = (reason: string): ParseResult => ({ ok: false, reason });
  const text = input.trim();
  if (text === '') return refuse(URL_MESSAGES.empty);
  if (text.length > MAX_LINK_LENGTH) return refuse(URL_MESSAGES.tooLong);
  if (/\s/.test(text)) return refuse(URL_MESSAGES.notGithub);
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(text);
  if (hasScheme && !/^https?:\/\//i.test(text)) return refuse(URL_MESSAGES.notGithub);
  const absolute = hasScheme ? text : `https://${text}`;

  let url: URL;
  try {
    url = new URL(absolute);
  } catch {
    return refuse(URL_MESSAGES.notGithub);
  }
  if (url.username || url.password || url.port) return refuse(URL_MESSAGES.notGithub);

  // The path exactly as written: after the authority, before `?` or `#`. The
  // query and fragment go first, so a `/` inside them (`github.com#/o/r/…`)
  // can never be read as the path.
  const beforeQuery = absolute.replace(/^https?:\/\//i, '').replace(/[?#].*$/, '');
  const slash = beforeQuery.indexOf('/');
  const rawPath = slash === -1 ? '' : beforeQuery.slice(slash);
  const segments = pathSegments(rawPath);
  if (segments === null) return refuse(URL_MESSAGES.unsafe);

  const fragment = url.hash.replace(/^#/, '');
  switch (url.hostname.toLowerCase()) {
    case 'github.com':
    case 'www.github.com':
      return fromGithubCom(segments) ?? refuse(URL_MESSAGES.noFile);
    case 'raw.githubusercontent.com':
      return fromRawHost(segments) ?? refuse(URL_MESSAGES.malformed);
    case 'gist.github.com':
      return fromGistPage(segments, fragment) ?? refuse(URL_MESSAGES.malformed);
    case 'gist.githubusercontent.com':
      return fromGistRaw(segments) ?? refuse(URL_MESSAGES.malformed);
    default:
      return refuse(URL_MESSAGES.notGithub);
  }
}

/**
 * Up to three readings of `rest` as ref + path, shortest ref first; one for a
 * 40-hex commit. `minPath` is 1 for a file (it needs a name) and 0 for a
 * folder (the ref alone is the repository's root).
 */
export function candidateSplits(rest: readonly string[], minPath: 0 | 1): Split[] {
  const first = rest[0];
  if (first === undefined) return [];
  if (SHA.test(first)) {
    return rest.length - 1 >= minPath ? [{ ref: first, path: rest.slice(1) }] : [];
  }
  const splits: Split[] = [];
  for (let size = 1; size <= MAX_REF_SEGMENTS && rest.length - size >= minPath; size += 1) {
    splits.push({ ref: rest.slice(0, size).join('/'), path: rest.slice(size) });
  }
  return splits;
}

/** True when the ref might be longer than the splits that were tried. */
export function refMayBeLonger(rest: readonly string[], minPath: 0 | 1): boolean {
  const first = rest[0];
  if (first === undefined || SHA.test(first)) return false;
  return rest.length - minPath > MAX_REF_SEGMENTS;
}

/** A path under a request, each segment encoded on its own. */
export function encodePath(segments: readonly string[]): string {
  return segments.map((segment) => encodeURIComponent(segment)).join('/');
}

/**
 * The decoded segments of a link's path, or null when one is unsafe: `.` or
 * `..` (in any encoding), an empty one between two slashes, a malformed escape
 * or a control character. One trailing slash is allowed (`github.com/o/r/`).
 */
function pathSegments(rawPath: string): string[] | null {
  if (rawPath === '' || rawPath === '/') return [];
  const parts = rawPath.replace(/^\//, '').replace(/\/$/, '').split('/');
  const decoded: string[] = [];
  for (const part of parts) {
    let segment: string;
    try {
      segment = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (segment === '' || segment === '.' || segment === '..') return null;
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f/\\]/.test(segment)) return null;
    decoded.push(segment);
  }
  return decoded;
}

function ownerAndRepo(owner: string | undefined, repo: string | undefined) {
  if (owner === undefined || repo === undefined) return null;
  const name = repo.replace(/\.git$/i, '');
  if (!NAME.test(owner) || !NAME.test(name)) return null;
  return { owner, repo: name };
}

/** `refs/heads/main/…` and `refs/tags/v1/…` name the same ref as `main/…` and `v1/…`. */
function stripRefsPrefix(rest: string[]): string[] {
  return rest[0] === 'refs' && (rest[1] === 'heads' || rest[1] === 'tags') ? rest.slice(2) : rest;
}

function fromGithubCom(segments: string[]): ParseResult | null {
  const [owner, repo, view, ...after] = segments;
  const names = ownerAndRepo(owner, repo);
  if (!names) return null;
  if (view === undefined) return { ok: true, link: { kind: 'repo', ...names } };
  const rest = stripRefsPrefix(after);
  if ((view === 'blob' || view === 'raw') && rest.length >= 2) {
    return { ok: true, link: { kind: 'file', ...names, rest } };
  }
  if (view === 'tree' && rest.length >= 1) {
    return { ok: true, link: { kind: 'tree', ...names, rest } };
  }
  return null;
}

function fromRawHost(segments: string[]): ParseResult | null {
  const [owner, repo, ...after] = segments;
  const names = ownerAndRepo(owner, repo);
  const rest = stripRefsPrefix(after);
  if (!names || rest.length < 2) return null;
  return { ok: true, link: { kind: 'file', ...names, rest } };
}

/** `gist.github.com/<id>`, `/<user>/<id>`, `/<user>/<id>/<revision>`, `/<user>/<id>/raw/…`. */
function fromGistPage(segments: string[], fragment: string): ParseResult | null {
  const anchor = fragment.startsWith('file-') ? fragment.slice('file-'.length) || null : null;
  if (segments.length === 1) {
    const [id] = segments;
    if (id === undefined || !HEX.test(id)) return null;
    return gist(id, null, anchor, null);
  }
  const [user, id, third, ...after] = segments;
  if (user === undefined || id === undefined || !NAME.test(user) || !HEX.test(id)) return null;
  if (third === undefined) return gist(id, null, anchor, null);
  if (third === 'raw') return fromRawTail(id, after);
  if (SHA.test(third) && after.length === 0) return gist(id, third, anchor, null);
  return null;
}

/** `gist.githubusercontent.com/<user>/<id>/raw[/<revision>][/<file>]`. */
function fromGistRaw(segments: string[]): ParseResult | null {
  const [user, id, raw, ...after] = segments;
  if (user === undefined || id === undefined || !NAME.test(user) || !HEX.test(id)) return null;
  if (raw !== 'raw') return null;
  return fromRawTail(id, after);
}

function fromRawTail(id: string, after: string[]): ParseResult | null {
  if (after.length === 0) return gist(id, null, null, null);
  if (after.length === 1) {
    const [only] = after as [string];
    return SHA.test(only) ? gist(id, only, null, null) : gist(id, null, gistAnchor(only), only);
  }
  if (after.length === 2) {
    const [revision, file] = after as [string, string];
    if (!SHA.test(revision)) return null;
    return gist(id, revision, gistAnchor(file), file);
  }
  return null;
}

function gist(
  id: string,
  revision: string | null,
  anchor: string | null,
  fileName: string | null,
): ParseResult {
  return { ok: true, link: { kind: 'gist', id, revision, anchor, fileName } };
}
