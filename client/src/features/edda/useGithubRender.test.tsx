// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logged = vi.hoisted(() => ({
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  reportError: vi.fn(),
}));
vi.mock('../../core/log', () => ({ log: logged }));

import {
  GITHUB_RENDER_MAX_BYTES,
  GITHUB_RENDER_MAX_RESPONSE_BYTES,
  githubRenderBody,
  useGithubRender,
  type GithubRender,
} from './useGithubRender';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

/**
 * Edda's GitHub render (PLAN-46): one request per press, nothing sent over
 * GitHub's limit, the previous render kept through a failure, a press or
 * leaving the page abandoning the one in flight, and a log line that carries
 * the kind and status only.
 */

const RESET = Math.floor(Date.UTC(2026, 11, 12, 14, 32) / 1000);
const BUDGET = {
  'x-ratelimit-limit': '60',
  'x-ratelimit-remaining': '41',
  'x-ratelimit-reset': String(RESET),
};

const html = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: { 'content-type': 'text/html;charset=utf-8', ...BUDGET, ...headers },
  });

describe('useGithubRender', () => {
  let container: HTMLDivElement;
  let root: Root;
  let github: GithubRender;
  let fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>;

  function Probe({ impl }: { impl: typeof fetch }) {
    github = useGithubRender(impl);
    return null;
  }

  const mount = async () => {
    await act(async () => root.render(<Probe impl={fetchImpl} />));
  };
  const press = async (text: string) => {
    await act(async () => {
      await github.render(text);
    });
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    fetchImpl = vi.fn<typeof fetch>(async () => html('<p>Rendered</p>'));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('starts idle and asks GitHub for nothing', async () => {
    await mount();
    expect(github.status).toBe('idle');
    expect(github.html).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('makes exactly one comment-style request per press, with no credentials and no referrer', async () => {
    await mount();
    await press('# Hello\n\n- [ ] task');

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('https://api.github.com/markdown');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({ text: '# Hello\n\n- [ ] task', mode: 'gfm' });
    expect(init?.credentials).toBe('omit');
    expect(init?.referrerPolicy).toBe('no-referrer');
    expect(init?.mode).toBe('cors');

    expect(github.status).toBe('ready');
    expect(github.html).toBe('<p>Rendered</p>');
    expect(github.renderedText).toBe('# Hello\n\n- [ ] task');
    expect(github.rate?.remaining).toBe(41);
  });

  it("sanitizes GitHub's answer before keeping it", async () => {
    fetchImpl.mockImplementation(async () =>
      html('<p onclick="x()">Hi</p><script>bad()</script><a href="docs/x.md">rel</a>'),
    );
    await mount();
    await press('Hi');
    expect(github.html).toBe('<p>Hi</p><a>rel</a>');
  });

  it("refuses a document over GitHub's limit before sending anything", async () => {
    await mount();
    // Under the limit as text, over it once the newlines are escaped as JSON.
    const text = 'a\n'.repeat(GITHUB_RENDER_MAX_BYTES / 2 - 100);
    expect(new TextEncoder().encode(text).byteLength).toBeLessThan(GITHUB_RENDER_MAX_BYTES);
    expect(githubRenderBody(text).length).toBeGreaterThan(GITHUB_RENDER_MAX_BYTES);

    await press(text);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(github.status).toBe('error');
    expect(github.error).toMatch(
      /^GitHub renders at most 400 KB, and this document comes to 600 KB in the request, 200 KB over\. Nothing was sent\.$/,
    );
    expect(logged.warn).not.toHaveBeenCalled();
  });

  it('sends a document whose request is exactly at the limit', async () => {
    await mount();
    const text = 'a'.repeat(GITHUB_RENDER_MAX_BYTES - githubRenderBody('').length);
    expect(githubRenderBody(text).length).toBe(GITHUB_RENDER_MAX_BYTES);
    await press(text);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('keeps the previous render on screen when a re-render fails, and says why', async () => {
    await mount();
    await press('first');
    fetchImpl.mockImplementation(async () =>
      html('{"message":"Server Error"}', 502, { 'content-type': 'application/json' }),
    );
    await press('second');

    expect(github.status).toBe('error');
    expect(github.html).toBe('<p>Rendered</p>');
    expect(github.renderedText).toBe('first');
    expect(github.error).toBe('GitHub answered with an error (502).');
    expect(logged.warn).toHaveBeenCalledWith('github render failed: http (502)', {
      module: 'edda',
    });
  });

  it('says when a spent budget resets', async () => {
    fetchImpl.mockImplementation(async () =>
      html('{"message":"API rate limit exceeded"}', 403, {
        'content-type': 'application/json',
        'x-ratelimit-remaining': '0',
      }),
    );
    await mount();
    await press('text');
    const at = new Date(RESET * 1000);
    const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
    expect(github.error).toBe(
      `GitHub's anonymous limit is used up for this network. It resets at ${hhmm}.`,
    );
    expect(github.rate?.remaining).toBe(0);
    expect(logged.warn).toHaveBeenCalledWith('github render failed: rate-limited (403)', {
      module: 'edda',
    });
  });

  it('refuses an answer too large to show', async () => {
    fetchImpl.mockImplementation(async () =>
      html('x'.repeat(GITHUB_RENDER_MAX_RESPONSE_BYTES + 1)),
    );
    await mount();
    await press('text');
    expect(github.error).toBe("GitHub's render is over 6.0 MB, too large to show here.");
    expect(github.html).toBeNull();
  });

  it('says the network failed when GitHub cannot be reached', async () => {
    fetchImpl.mockImplementation(async () => {
      throw new TypeError('Failed to fetch');
    });
    await mount();
    await press('text');
    expect(github.error).toBe("Couldn't reach GitHub. Check your connection.");
    expect(logged.warn).toHaveBeenCalledWith('github render failed: network', { module: 'edda' });
  });

  it('never logs the text or the HTML', async () => {
    const secret = 'my private notes 7f3a';
    fetchImpl.mockImplementation(async () => html(`<p>${secret}</p>`, 500));
    await mount();
    await press(secret);
    const lines = JSON.stringify([...logged.warn.mock.calls, ...logged.error.mock.calls]);
    expect(lines).not.toContain(secret);
  });

  it('abandons a render in flight when pressed again', async () => {
    const signals: AbortSignal[] = [];
    let release: ((response: Response) => void) | undefined;
    fetchImpl.mockImplementationOnce(async (_url, init) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });
    await mount();
    let first: Promise<void> | undefined;
    await act(async () => {
      first = github.render('first');
    });
    expect(github.status).toBe('loading');
    await press('second');
    expect(signals[0]?.aborted).toBe(true);
    release?.(html('<p>Late</p>'));
    await act(async () => {
      await first;
    });
    expect(github.renderedText).toBe('second');
    expect(github.html).toBe('<p>Rendered</p>');
  });

  it('abandons a render in flight when the page goes', async () => {
    const signals: AbortSignal[] = [];
    fetchImpl.mockImplementationOnce(async (_url, init) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => undefined);
    });
    await mount();
    await act(async () => {
      void github.render('text');
    });
    await act(async () => root.unmount());
    expect(signals[0]?.aborted).toBe(true);
    root = createRoot(container);
  });

  it('forgets the render on reset', async () => {
    await mount();
    await press('first');
    await act(async () => github.reset());
    expect(github.status).toBe('idle');
    expect(github.html).toBeNull();
    expect(github.rate).toBeNull();
  });
});
