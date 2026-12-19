import { formatBytes } from '../format';

/**
 * The one way the client talks to GitHub (PLAN-45, PLAN-46): straight from the
 * browser to GitHub's public REST API, anonymously, only when a person asked.
 * Bifrost's server is never involved, so this works the same on the hub and on
 * the standalone site, and the hub never becomes a fetcher of URLs for anyone
 * on the LAN.
 *
 * Every request is `credentials: 'omit'` (no cookie GitHub may hold), sends no
 * referrer, and adds no header that would make the browser preflight a `GET`
 * (`Accept` is CORS-safelisted; `Authorization` or `X-GitHub-Api-Version`
 * would not be). It keeps the browser's default cache mode; GitHub's `ETag`
 * may let a repeat be revalidated, but the PLAN-45 spike saw an anonymous
 * `304` still spend one of the 60, so nothing here counts on caching.
 *
 * Anonymous calls share 60 requests an hour per IP address: a household, or an
 * office behind one NAT, shares one budget. Each `GithubError` therefore
 * carries the rate figures GitHub sent, and its `message` is already written
 * for the visitor, so every caller shows the same words.
 */

export const GITHUB_API = 'https://api.github.com';

/** A truncated Gist file's full text lives here (its `raw_url`), not on the API host. */
export const GIST_RAW_HOST = 'gist.githubusercontent.com';

const DEFAULT_TIMEOUT_MS = 15_000;

export interface RateInfo {
  limit: number | null;
  remaining: number | null;
  /** When the window resets; null when the header is missing or unreadable. */
  resetAt: Date | null;
}

export type GithubErrorKind =
  | 'rate-limited' // 403 or 429 with remaining 0 or a Retry-After
  | 'not-found' // 404; a private repository answers this too
  | 'too-large' // the body passed maxBytes
  | 'timeout'
  | 'network' // fetch rejected: offline, DNS, blocked
  | 'http'; // any other non-2xx, including a 403 that is not a rate limit

export class GithubError extends Error {
  constructor(
    readonly kind: GithubErrorKind,
    message: string,
    readonly status: number | null,
    readonly rate: RateInfo | null,
  ) {
    super(message);
    this.name = 'GithubError';
  }
}

export interface GithubRequest {
  /** Path and query under api.github.com, starting with `/`. */
  path: string;
  method?: 'GET' | 'POST';
  /** The Accept header. Keep it a safelisted value: no preflight. */
  accept?: string;
  /** POST only. A non-safelisted contentType makes the browser preflight. */
  body?: { contentType: string; text: string };
  /** Abort the body once it passes this many bytes; null or omitted = no cap. */
  maxBytes?: number | null;
  /** Default 15_000. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface GithubResponse {
  status: number;
  contentType: string;
  /** Always on a plain `ArrayBuffer`, so it can go straight into a `File`. */
  bytes: Uint8Array<ArrayBuffer>;
  rate: RateInfo;
}

export const GITHUB_MESSAGES = {
  notFound: "GitHub couldn't find that. Check the link; a private repository answers the same way.",
  timeout: 'GitHub took too long to answer. Try again in a moment.',
  network: "Couldn't reach GitHub. Check your connection.",
  tooLarge: (maxBytes: number) => `GitHub's answer is over the ${formatBytes(maxBytes)} limit.`,
  http: (status: number) => `GitHub answered with an error (${status}).`,
  badRawUrl: "GitHub pointed that file at an address Bifrost won't fetch.",
  rateLimited: (when: string) => `GitHub's anonymous limit is used up for this network. ${when}.`,
} as const;

/** Always `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, `mode: 'cors'`, default cache mode. */
export async function githubRequest(
  request: GithubRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<GithubResponse> {
  const method = request.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (request.accept) headers.Accept = request.accept;
  if (method === 'POST' && request.body) headers['Content-Type'] = request.body.contentType;
  return send(
    `${GITHUB_API}${request.path}`,
    {
      method,
      headers,
      body: method === 'POST' ? request.body?.text : undefined,
    },
    request,
    fetchImpl,
  );
}

/**
 * The full text of a truncated Gist file, from its `raw_url` (PLAN-45). Same
 * request rules, cap and errors as `githubRequest`; the URL must be an https
 * address on the Gist raw host, so a response can never point this at any
 * other site.
 */
export async function fetchGistRaw(
  rawUrl: string,
  options: Pick<GithubRequest, 'maxBytes' | 'timeoutMs' | 'signal'> = {},
  fetchImpl: typeof fetch = fetch,
): Promise<GithubResponse> {
  let url: URL | null = null;
  try {
    url = new URL(rawUrl);
  } catch {
    // Ordinary validation: an unreadable address is refused just below.
  }
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.host !== GIST_RAW_HOST ||
    url.username ||
    url.password
  ) {
    throw new GithubError('http', GITHUB_MESSAGES.badRawUrl, null, null);
  }
  return send(url.href, { method: 'GET', headers: {} }, options, fetchImpl);
}

/** UTF-8, non-fatal: the same decoding `File.text()` does for the picker. */
export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

/** "It resets at 14:32", or "It resets within the hour" when the time is unknown. */
export function resetPhrase(rate: RateInfo | null): string {
  const at = rate?.resetAt;
  if (!at || Number.isNaN(at.getTime())) return 'It resets within the hour';
  const hh = String(at.getHours()).padStart(2, '0');
  const mm = String(at.getMinutes()).padStart(2, '0');
  return `It resets at ${hh}:${mm}`;
}

async function send(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  options: Pick<GithubRequest, 'maxBytes' | 'timeoutMs' | 'signal'>,
  fetchImpl: typeof fetch,
): Promise<GithubResponse> {
  const caller = options.signal;
  // A caller that already gave up starts nothing.
  if (caller?.aborted) throw caller.reason ?? new DOMException('Aborted', 'AbortError');
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onCallerAbort = () => controller.abort(caller?.reason);
  caller?.addEventListener('abort', onCallerAbort, { once: true });

  // A failure while the request or its body is in flight: our own timeout,
  // the caller giving up (rethrown as is, so it is never shown as GitHub's
  // fault), or the network.
  const failed = (cause: unknown, rate: RateInfo | null): unknown => {
    if (cause instanceof GithubError) return cause;
    if (timedOut) return new GithubError('timeout', GITHUB_MESSAGES.timeout, null, rate);
    if (caller?.aborted) return caller.reason ?? cause;
    return new GithubError('network', GITHUB_MESSAGES.network, null, rate);
  };

  try {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
    } catch (error) {
      throw failed(error, null);
    }
    const rate = rateOf(response.headers);
    if (!response.ok) {
      // The body is GitHub's JSON message; the status and headers say it all.
      void response.body?.cancel().catch(() => undefined);
      throw statusError(response, rate);
    }
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await readCapped(response, options.maxBytes ?? null, rate, () => controller.abort());
    } catch (error) {
      throw failed(error, rate);
    }
    return {
      status: response.status,
      contentType: response.headers.get('content-type') ?? '',
      bytes,
      rate,
    };
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', onCallerAbort);
  }
}

function statusError(response: Response, rate: RateInfo): GithubError {
  const { status } = response;
  if (status === 404) return new GithubError('not-found', GITHUB_MESSAGES.notFound, status, rate);
  if (status === 403 || status === 429) {
    const retryAt = retryAfterOf(response.headers.get('retry-after'));
    if (rate.remaining === 0 || retryAt !== null) {
      // A secondary limit's Retry-After says when to come back; the primary
      // window's reset says it otherwise.
      const when = resetPhrase({ ...rate, resetAt: retryAt ?? rate.resetAt });
      return new GithubError('rate-limited', GITHUB_MESSAGES.rateLimited(when), status, rate);
    }
  }
  return new GithubError('http', GITHUB_MESSAGES.http(status), status, rate);
}

/**
 * The body, cut off the moment it passes `maxBytes`. Where a browser gives no
 * stream the whole body is read and the cap applied after, as the picker does
 * with a local file: the refusal is unconditional, only the early stop is not.
 * (Read as bytes, not `text()`, so JSONL's byte rules see the file as sent.)
 */
async function readCapped(
  response: Response,
  maxBytes: number | null,
  rate: RateInfo | null,
  abort: () => void,
): Promise<Uint8Array<ArrayBuffer>> {
  // The request was spent all the same: the budget line must say so.
  const tooLarge = (cap: number) =>
    new GithubError('too-large', GITHUB_MESSAGES.tooLarge(cap), response.status, rate);
  if (!response.body) {
    const whole = new Uint8Array(await response.arrayBuffer());
    if (maxBytes !== null && whole.byteLength > maxBytes) throw tooLarge(maxBytes);
    return whole;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (maxBytes !== null && total > maxBytes) {
      abort();
      void reader.cancel().catch(() => undefined);
      throw tooLarge(maxBytes);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** A whole, non-negative number from a header, or null for anything else. */
function headerNumber(value: string | null): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function rateOf(headers: Headers): RateInfo {
  const reset = headerNumber(headers.get('x-ratelimit-reset'));
  return {
    limit: headerNumber(headers.get('x-ratelimit-limit')),
    remaining: headerNumber(headers.get('x-ratelimit-remaining')),
    resetAt: reset === null ? null : new Date(reset * 1000),
  };
}

/** `Retry-After` as seconds or an HTTP date; null when absent or unreadable. */
function retryAfterOf(value: string | null, now = Date.now()): Date | null {
  if (value === null || value.trim() === '') return null;
  const seconds = headerNumber(value);
  if (seconds !== null) return new Date(now + seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : new Date(date);
}
