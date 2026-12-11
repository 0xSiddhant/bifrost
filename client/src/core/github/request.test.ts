import { describe, expect, it, vi } from 'vitest';
import {
  GITHUB_API,
  GithubError,
  decodeUtf8,
  fetchGistRaw,
  githubRequest,
  resetPhrase,
  type GithubErrorKind,
} from './request';

/**
 * The shared GitHub client (PLAN-45; PLAN-46 reuses it unchanged). Every case
 * runs on a stand-in `fetch`, so nothing here reaches GitHub.
 */

type FetchArgs = [string, RequestInit];

function reply(body: BodyInit | null, init: ResponseInit = {}) {
  return vi.fn<typeof fetch>(async () => new Response(body, init));
}

const lastCall = (fetchImpl: ReturnType<typeof vi.fn>) =>
  fetchImpl.mock.calls[fetchImpl.mock.calls.length - 1] as FetchArgs;

async function failure(promise: Promise<unknown>): Promise<GithubError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof GithubError) return error;
    throw error;
  }
  throw new Error('expected a GithubError');
}

describe('githubRequest: the request it sends', () => {
  it('asks api.github.com with no credentials, no referrer and only the Accept header', async () => {
    const fetchImpl = reply('{}');
    await githubRequest(
      { path: '/repos/o/r/contents/a.json?ref=main', accept: 'application/vnd.github.raw+json' },
      fetchImpl,
    );
    const [url, init] = lastCall(fetchImpl);
    expect(url).toBe(`${GITHUB_API}/repos/o/r/contents/a.json?ref=main`);
    expect(init.method).toBe('GET');
    expect(init.mode).toBe('cors');
    expect(init.credentials).toBe('omit');
    expect(init.referrerPolicy).toBe('no-referrer');
    // The default cache mode: the browser may revalidate; nothing counts on it.
    expect(init.cache).toBeUndefined();
    expect(init.body).toBeUndefined();
    // No Authorization, no X-GitHub-Api-Version, no Content-Type: no preflight.
    expect(init.headers).toEqual({ Accept: 'application/vnd.github.raw+json' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('sends no headers at all when no Accept is given', async () => {
    const fetchImpl = reply('{}');
    await githubRequest({ path: '/gists/abc' }, fetchImpl);
    expect(lastCall(fetchImpl)[1].headers).toEqual({});
  });

  it('POSTs a body with its content type', async () => {
    const fetchImpl = reply('<p>hi</p>', { headers: { 'content-type': 'text/html' } });
    const response = await githubRequest(
      {
        path: '/markdown/raw',
        method: 'POST',
        accept: 'text/html',
        body: { contentType: 'text/plain', text: '# hi' },
      },
      fetchImpl,
    );
    const [url, init] = lastCall(fetchImpl);
    expect(url).toBe(`${GITHUB_API}/markdown/raw`);
    expect(init.method).toBe('POST');
    expect(init.body).toBe('# hi');
    expect(init.headers).toEqual({ Accept: 'text/html', 'Content-Type': 'text/plain' });
    expect(init.credentials).toBe('omit');
    expect(decodeUtf8(response.bytes)).toBe('<p>hi</p>');
    expect(response.contentType).toBe('text/html');
  });
});

describe('githubRequest: answers', () => {
  it('returns the bytes, the status, the content type and the rate figures', async () => {
    const fetchImpl = reply('{"a":1}', {
      status: 200,
      headers: {
        'content-type': 'application/vnd.github.raw+json; charset=utf-8',
        'x-ratelimit-limit': '60',
        'x-ratelimit-remaining': '57',
        'x-ratelimit-reset': '1797016936',
      },
    });
    const response = await githubRequest({ path: '/x' }, fetchImpl);
    expect(response.status).toBe(200);
    expect(decodeUtf8(response.bytes)).toBe('{"a":1}');
    expect(response.contentType).toBe('application/vnd.github.raw+json; charset=utf-8');
    expect(response.rate).toEqual({
      limit: 60,
      remaining: 57,
      resetAt: new Date(1797016936 * 1000),
    });
  });

  it('reads rate headers defensively: missing, non-numeric or fractional is null', async () => {
    const missing = await githubRequest({ path: '/x' }, reply('ok'));
    expect(missing.rate).toEqual({ limit: null, remaining: null, resetAt: null });
    const odd = await githubRequest(
      { path: '/x' },
      reply('ok', {
        headers: {
          'x-ratelimit-limit': 'sixty',
          'x-ratelimit-remaining': '12.5',
          'x-ratelimit-reset': '-4',
        },
      }),
    );
    expect(odd.rate).toEqual({ limit: null, remaining: null, resetAt: null });
  });

  const kinds: Array<[string, ResponseInit, GithubErrorKind, RegExp]> = [
    ['a 404', { status: 404 }, 'not-found', /couldn't find that.*private repository/],
    [
      'a 403 with nothing remaining',
      { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1797016936' } },
      'rate-limited',
      /anonymous limit is used up for this network\. It resets at \d\d:\d\d\./,
    ],
    [
      'a 429 with a Retry-After',
      { status: 429, headers: { 'retry-after': '120' } },
      'rate-limited',
      /It resets at \d\d:\d\d\./,
    ],
    [
      'a 403 with a Retry-After date and budget left (a secondary limit)',
      {
        status: 403,
        headers: { 'x-ratelimit-remaining': '40', 'retry-after': 'Wed, 21 Oct 2099 07:28:00 GMT' },
      },
      'rate-limited',
      /It resets at \d\d:\d\d\./,
    ],
    [
      'a 403 that is not a rate limit',
      { status: 403, headers: { 'x-ratelimit-remaining': '41' } },
      'http',
      /^GitHub answered with an error \(403\)\.$/,
    ],
    ['a 503', { status: 503 }, 'http', /^GitHub answered with an error \(503\)\.$/],
  ];

  it.each(kinds)('%s is %s', async (_label, init, kind, message) => {
    const error = await failure(githubRequest({ path: '/x' }, reply('{"message":"nope"}', init)));
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(init.status);
    expect(error.message).toMatch(message);
    expect(error.rate).not.toBeNull();
  });

  it('says "within the hour" when a rate limit gives no time', async () => {
    const error = await failure(
      githubRequest(
        { path: '/x' },
        reply('', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }),
      ),
    );
    expect(error.kind).toBe('rate-limited');
    expect(error.message).toBe(
      "GitHub's anonymous limit is used up for this network. It resets within the hour.",
    );
  });

  it('calls a rejected fetch a network failure', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new TypeError('Failed to fetch');
    });
    const error = await failure(githubRequest({ path: '/x' }, fetchImpl));
    expect(error.kind).toBe('network');
    expect(error.status).toBeNull();
    expect(error.message).toBe("Couldn't reach GitHub. Check your connection.");
  });
});

/** A fetch that answers only when its signal aborts, as a stalled network does. */
const hanging = () =>
  vi.fn<typeof fetch>(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) reject(init.signal.reason);
        init?.signal?.addEventListener('abort', () =>
          reject(init.signal?.reason ?? new DOMException('aborted', 'AbortError')),
        );
      }),
  );

describe('githubRequest: stopping', () => {
  it('times out', async () => {
    const error = await failure(githubRequest({ path: '/x', timeoutMs: 20 }, hanging()));
    expect(error.kind).toBe('timeout');
    expect(error.message).toBe('GitHub took too long to answer. Try again in a moment.');
  });

  it("rejects with the caller's own abort, never as GitHub's failure", async () => {
    const controller = new AbortController();
    const pending = githubRequest({ path: '/x', signal: controller.signal }, hanging());
    controller.abort(new DOMException('closed', 'AbortError'));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError', message: 'closed' });
  });

  it('honours a signal that was aborted before the call', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('early', 'AbortError'));
    const fetchImpl = hanging();
    await expect(
      githubRequest({ path: '/x', signal: controller.signal }, fetchImpl),
    ).rejects.toMatchObject({ name: 'AbortError', message: 'early' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('cuts off a body that never ends once it passes the cap', async () => {
    let pulled = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024).fill(0x61));
      },
      cancel() {
        cancelled = true;
      },
    });
    const error = await failure(githubRequest({ path: '/x', maxBytes: 4096 }, reply(endless)));
    expect(error.kind).toBe('too-large');
    expect(error.message).toBe("GitHub's answer is over the 4.0 KB limit.");
    expect(cancelled).toBe(true);
    // Five chunks pass 4 KB; the stream is not drained any further.
    expect(pulled).toBeLessThan(8);
  });

  it('keeps the budget on an over-cap answer, since the request was spent', async () => {
    const fetchImpl = reply('x'.repeat(10), {
      headers: {
        'x-ratelimit-limit': '60',
        'x-ratelimit-remaining': '41',
        'x-ratelimit-reset': '1797016936',
      },
    });
    const error = await failure(githubRequest({ path: '/x', maxBytes: 4 }, fetchImpl));
    expect(error.kind).toBe('too-large');
    expect(error.rate).toEqual({ limit: 60, remaining: 41, resetAt: new Date(1797016936000) });
  });

  it('keeps a body exactly at the cap', async () => {
    const response = await githubRequest(
      { path: '/x', maxBytes: 3 },
      reply(new Uint8Array([1, 2, 3])),
    );
    expect([...response.bytes]).toEqual([1, 2, 3]);
  });

  it('applies the cap after the download where a browser gives no stream', async () => {
    const noStream = vi.fn<typeof fetch>(
      async () =>
        ({
          ok: true,
          status: 200,
          headers: new Headers(),
          body: null,
          arrayBuffer: async () => new Uint8Array(10).buffer,
        }) as unknown as Response,
    );
    const error = await failure(githubRequest({ path: '/x', maxBytes: 4 }, noStream));
    expect(error.kind).toBe('too-large');
    const fits = await githubRequest({ path: '/x', maxBytes: 10 }, noStream);
    expect(fits.bytes.byteLength).toBe(10);
  });
});

describe('fetchGistRaw', () => {
  it('fetches an https address on the Gist raw host with the same request rules', async () => {
    const fetchImpl = reply('a: 1\n');
    const rawUrl = 'https://gist.githubusercontent.com/u/abc/raw/0123/a.yaml';
    const response = await fetchGistRaw(rawUrl, { maxBytes: 100 }, fetchImpl);
    const [url, init] = lastCall(fetchImpl);
    expect(url).toBe(rawUrl);
    expect(init.credentials).toBe('omit');
    expect(init.referrerPolicy).toBe('no-referrer');
    expect(init.headers).toEqual({});
    expect(decodeUtf8(response.bytes)).toBe('a: 1\n');
  });

  it.each([
    'https://example.com/u/abc/raw/a.yaml',
    'http://gist.githubusercontent.com/u/abc/raw/a.yaml',
    'https://gist.githubusercontent.com.evil.example/a',
    'https://user:pw@gist.githubusercontent.com/a',
    'not a url',
  ])('refuses %s without a request', async (rawUrl) => {
    const fetchImpl = reply('x');
    const error = await failure(fetchGistRaw(rawUrl, {}, fetchImpl));
    expect(error.kind).toBe('http');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('decodeUtf8 and resetPhrase', () => {
  it('decodes as File.text() does: a BOM dropped, invalid bytes replaced', async () => {
    const samples = [
      new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]),
      new Uint8Array([0x22, 0xff, 0xfe, 0x22]),
      new TextEncoder().encode('ünïcödé ✓'),
    ];
    for (const bytes of samples) {
      expect(decodeUtf8(bytes)).toBe(await new File([bytes], 'x').text());
    }
  });

  it('names the reset time, or says within the hour', () => {
    expect(resetPhrase(null)).toBe('It resets within the hour');
    expect(resetPhrase({ limit: 60, remaining: 0, resetAt: null })).toBe(
      'It resets within the hour',
    );
    const at = new Date(2026, 11, 11, 9, 5);
    expect(resetPhrase({ limit: 60, remaining: 0, resetAt: at })).toBe('It resets at 09:05');
  });
});
