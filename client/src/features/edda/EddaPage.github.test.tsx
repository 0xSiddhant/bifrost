// @vitest-environment jsdom
/**
 * Edda's GitHub surface (PLAN-46), on the real page against a stand-in
 * GitHub: switching, typing and opening a document never ask GitHub for
 * anything; one press of Render asks once; an edit makes the render stale and
 * Render again asks again; a failure keeps the old render and says why; the
 * pane follows the theme's mode; in-page links and the outline find GitHub's
 * headings; Bifrost's live render pauses while GitHub's surface shows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView } from '@codemirror/view';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const navigate = vi.fn();
const params: { slug?: string } = {};
vi.mock('react-router-dom', () => ({
  useNavigate: () => navigate,
  useParams: () => params,
}));

const wire = vi.hoisted(() => ({
  fetchEdda: vi.fn(),
  saveEdda: vi.fn(),
  updateEdda: vi.fn(),
  EDDA_CONFIG: { maxDocKb: 2048, livePreviewMaxKb: 512 },
}));
vi.mock('../../core/edda', () => wire);
vi.mock('../../core/log', () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), reportError: vi.fn() },
}));
// Bifrost's own renders, counted: the live render must pause behind GitHub's.
const local = vi.hoisted(() => ({ renders: 0 }));
vi.mock('../../core/markdown', async (load) => {
  const real = await load<typeof import('../../core/markdown')>();
  return {
    ...real,
    renderMarkdown: (md: string) => {
      local.renders += 1;
      return real.renderMarkdown(md);
    },
  };
});

import { EddaPage, githubPreviewChunk } from './EddaPage';
import { shortBudget } from './GithubPreview';
import { putEddaSeed } from '../../core/eddaSeed';
import { installTestSession, uninstallTestSession } from '../../core/drafts/testing';

const API = 'https://api.github.com/markdown';
const RESET = Math.floor(Date.UTC(2026, 11, 12, 14, 32) / 1000);
const DOC = '# Field notes\n\n## Usage\n\nThe bridge holds.\n\n[Jump](#usage)\n';
const GITHUB_HTML =
  '<h1>Field notes</h1><h2>Usage</h2><p>The bridge holds, says GitHub.</p><p><a href="#usage">Jump</a></p>';

/** A Unix reset time as the header writes it, in this machine's zone. */
const clock = (seconds: number) => {
  const at = new Date(seconds * 1000);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};

describe('the budget label', () => {
  const resetAt = new Date(RESET * 1000);
  it.each([
    [
      { limit: 60, remaining: 59, resetAt },
      `59 of 60 GitHub requests left · resets ${clock(RESET)}`,
    ],
    [{ limit: 60, remaining: 0, resetAt }, `No GitHub requests left · resets ${clock(RESET)}`],
    [{ limit: 60, remaining: 59, resetAt: null }, '59 of 60 GitHub requests left'],
    [
      { limit: 60, remaining: 0, resetAt: null },
      'No GitHub requests left · resets within the hour',
    ],
    [{ limit: null, remaining: 1, resetAt: null }, '1 GitHub request left'],
    [{ limit: 60, remaining: null, resetAt }, null],
  ])('%o → %j', (rate, label) => {
    expect(shortBudget(rate)).toBe(label);
  });
});

interface Reply {
  status?: number;
  body: string;
  headers?: Record<string, string>;
}

describe('Edda: the GitHub surface', () => {
  let container: HTMLDivElement;
  let root: Root;
  let github: ReturnType<typeof vi.fn<typeof fetch>>;
  let reply: Reply;
  let scrolled: Element[];

  const buttons = () => [...container.querySelectorAll('button')];
  const button = (label: string): HTMLButtonElement => {
    const found = buttons().find((el) => el.textContent?.trim() === label);
    if (!found) throw new Error(`no button labelled "${label}"`);
    return found;
  };
  const maybeButton = (label: string) => buttons().find((el) => el.textContent?.trim() === label);
  const settle = async (ms = 50) => {
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, ms));
    });
  };
  const click = async (el: Element) => {
    await act(async () => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
  };
  const surface = (name: 'Bifrost' | 'GitHub') => {
    const group = container.querySelector('[role="group"][aria-label="Preview surface"]');
    const found = [...(group?.querySelectorAll('button') ?? [])].find(
      (el) => el.textContent === name,
    );
    if (!found) throw new Error(`no ${name} switch`);
    return found;
  };
  const showGithub = async () => {
    await click(surface('GitHub'));
    await settle(100);
    expect(container.querySelector('.gh-preview')).not.toBeNull();
  };
  const view = () => {
    const dom = container.querySelector<HTMLElement>('.cm-editor');
    const found = dom ? EditorView.findFromDOM(dom) : null;
    if (!found) throw new Error('no editor');
    return found;
  };
  const type = async (insert: string) => {
    await act(async () => {
      const editor = view();
      editor.dispatch({ changes: { from: editor.state.doc.length, insert } });
    });
  };
  const sentTexts = () =>
    github.mock.calls.map(([, init]) => (JSON.parse(String(init?.body)) as { text: string }).text);
  const mount = async (text = DOC) => {
    putEddaSeed({ text, title: 'Field notes' });
    await act(async () => root.render(<EddaPage />));
    await settle(400);
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const empty = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
    Range.prototype.getClientRects = empty as unknown as () => DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    scrolled = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    localStorage.clear();
    sessionStorage.clear();
    installTestSession();
    vi.clearAllMocks();
    params.slug = undefined;
    document.documentElement.style.colorScheme = 'dark';
    reply = { body: GITHUB_HTML };
    github = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url !== API) throw new Error(`unexpected request: ${url}`);
      return new Response(reply.body, {
        status: reply.status ?? 200,
        headers: {
          'content-type': 'text/html;charset=utf-8',
          'x-ratelimit-limit': '60',
          'x-ratelimit-remaining': '41',
          'x-ratelimit-reset': String(RESET),
          ...reply.headers,
        },
      });
    });
    vi.stubGlobal('fetch', github);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    uninstallTestSession();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute('data-theme');
  });

  it('asks GitHub for nothing on opening, switching or typing', async () => {
    await mount();
    await showGithub();
    expect(container.textContent).toContain("sends this document's text to GitHub's Markdown API");
    expect(button('Render with GitHub').disabled).toBe(false);

    await type('\nMore text.');
    await settle(400);
    await click(surface('Bifrost'));
    await settle();
    await click(surface('GitHub'));
    await settle(100);

    expect(github).not.toHaveBeenCalled();
  });

  it('asks nothing when a saved document opens', async () => {
    params.slug = 'field-notes-abc123';
    wire.fetchEdda.mockResolvedValue({
      id: 'abc123',
      slug: 'field-notes-abc123',
      name: 'Field notes',
      content: DOC,
    });
    await act(async () => root.render(<EddaPage />));
    await settle(400);
    await showGithub();
    expect(github).not.toHaveBeenCalled();
  });

  it("renders once per press, in GitHub's look, with the budget", async () => {
    await mount();
    await showGithub();
    await click(button('Render with GitHub'));
    await settle();

    expect(github).toHaveBeenCalledTimes(1);
    expect(sentTexts()).toEqual([DOC]);
    const body = container.querySelector('.gh-preview .markdown-body');
    expect(body?.classList.contains('gh-scheme-dark')).toBe(true);
    expect(body?.textContent).toContain('The bridge holds, says GitHub.');
    expect(container.textContent).toContain("GitHub's Markdown API, in comment style");
    expect(container.querySelector('.gh-budget')?.textContent).toBe(
      `41 of 60 GitHub requests left · resets ${clock(RESET)}`,
    );
    const state = container.querySelector('.gh-state');
    expect(state?.textContent).toBe('Up to date');
    expect(state?.getAttribute('title')).toMatch(/^Rendered by GitHub at \d\d:\d\d$/);
    // Nothing changed since: another press would spend the budget for nothing.
    expect(maybeButton('Render again')).toBeUndefined();
  });

  it('marks the render stale after an edit, and Render again sends the new text', async () => {
    await mount();
    await showGithub();
    await click(button('Render with GitHub'));
    await settle();

    await type('\nA new line.');
    await settle();
    expect(container.querySelector('.gh-state')?.textContent).toBe('Edited since this render');
    // The old render stays on screen until the visitor asks again.
    expect(container.querySelector('.markdown-body')?.textContent).toContain('says GitHub');
    expect(button('Render again').disabled).toBe(false);

    await click(button('Render again'));
    await settle();
    expect(github).toHaveBeenCalledTimes(2);
    expect(sentTexts()[1]).toBe(`${DOC}\nA new line.`);
    expect(container.textContent).not.toContain('Edited since this render');
    expect(maybeButton('Render again')).toBeUndefined();
  });

  it('refuses a document over 400 KB without a request, naming its size', async () => {
    await mount('a'.repeat(409_600));
    await showGithub();
    await click(button('Render with GitHub'));
    await settle();
    expect(github).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'GitHub renders at most 400 KB, and this document comes to 400 KB in the request, 24 B over. Nothing was sent.',
    );
  });

  it('keeps the old render when a re-render fails, and says why', async () => {
    await mount();
    await showGithub();
    await click(button('Render with GitHub'));
    await settle();

    reply = { status: 502, body: '{"message":"Server Error"}' };
    await type('\nEdit.');
    await click(button('Render again'));
    await settle();

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'GitHub answered with an error (502).',
    );
    expect(container.querySelector('.markdown-body')?.textContent).toContain('says GitHub');
  });

  it('says when a spent budget resets', async () => {
    reply = {
      status: 403,
      body: '{"message":"API rate limit exceeded"}',
      headers: { 'x-ratelimit-remaining': '0' },
    };
    await mount();
    await showGithub();
    await click(button('Render with GitHub'));
    await settle();
    const at = new Date(RESET * 1000);
    const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      `GitHub's anonymous limit is used up for this network. It resets at ${hhmm}.`,
    );
    expect(container.querySelector('.gh-budget')?.textContent).toBe(
      `No GitHub requests left · resets ${hhmm}`,
    );
  });

  it("follows the theme's mode: GitHub's light palette on a light theme", async () => {
    await mount();
    await showGithub();
    await click(button('Render with GitHub'));
    await settle();
    await act(async () => {
      document.documentElement.style.colorScheme = 'light';
      document.documentElement.setAttribute('data-theme', 'daybreak');
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const body = container.querySelector('.gh-preview .markdown-body');
    expect(body?.classList.contains('gh-scheme-light')).toBe(true);
    expect(body?.classList.contains('gh-scheme-dark')).toBe(false);
  });

  it('puts the switch, then Render, in tab order, and Escape changes nothing', async () => {
    await mount();
    await showGithub();
    const order = [...container.querySelectorAll('.edda-preview-wrap button')].map((el) =>
      el.textContent?.trim(),
    );
    expect(order).toEqual(['Bifrost', 'GitHub', 'Render with GitHub']);
    expect(surface('GitHub').getAttribute('aria-pressed')).toBe('true');

    const render = button('Render with GitHub');
    render.focus();
    await act(async () => {
      render.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('.gh-preview')).not.toBeNull();
    expect(github).not.toHaveBeenCalled();
  });

  it("follows a fragment link to GitHub's heading without moving the page's URL", async () => {
    await mount();
    await showGithub();
    await click(button('Render with GitHub'));
    await settle();
    const link = container.querySelector<HTMLAnchorElement>('.markdown-body a[href="#usage"]');
    expect(link).not.toBeNull();
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => {
      link?.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(scrolled.at(-1)?.textContent).toBe('Usage');
    expect(window.location.hash).toBe('');
  });

  it("jumps the outline to GitHub's heading by position", async () => {
    await mount();
    await showGithub();
    await click(button('Render with GitHub'));
    await settle();
    await click(button('Outline'));
    const entry = [...container.querySelectorAll('nav[aria-label="Document outline"] button')].find(
      (el) => el.textContent === 'Usage',
    );
    expect(entry).toBeDefined();
    await click(entry as Element);
    const target = scrolled.at(-1);
    expect(target?.tagName).toBe('H2');
    expect(target?.closest('.markdown-body')).not.toBeNull();
  });

  it("pauses Bifrost's live render while GitHub's shows, and catches up on switching back", async () => {
    await mount();
    await showGithub();
    expect(container.querySelector('.md-preview')).toBeNull();
    local.renders = 0;
    await type('\n\nWritten while GitHub showed.');
    await settle(400);
    expect(local.renders).toBe(0);
    await click(surface('Bifrost'));
    await settle(300);
    expect(local.renders).toBeGreaterThan(0);
    expect(container.querySelector('.md-preview')?.textContent).toContain(
      'Written while GitHub showed.',
    );
    expect(github).not.toHaveBeenCalled();
  });

  it('forgets the render for a new document', async () => {
    await mount();
    await showGithub();
    await click(button('Render with GitHub'));
    await settle();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await click(button('New'));
    await settle();
    expect(container.querySelector('.markdown-body')).toBeNull();
    expect(maybeButton('Render with GitHub')).toBeDefined();
  });

  it('keeps the render when the unsaved document is saved: it is the same document', async () => {
    wire.saveEdda.mockResolvedValue({
      id: 'abc123',
      slug: 'field-notes-abc123',
      name: 'Field notes',
      content: DOC,
    });
    await mount();
    await showGithub();
    await click(button('Render with GitHub'));
    await settle();
    await click(button('Save to Pensieve'));
    await settle();
    expect(wire.saveEdda).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.markdown-body')?.textContent).toContain('says GitHub');
    expect(container.querySelector('.gh-state')?.textContent).toBe('Up to date');
  });

  it("drops the unsaved document's render when a saved one opens in its place (Back)", async () => {
    wire.fetchEdda.mockResolvedValue({
      id: 'abc123',
      slug: 'field-notes-abc123',
      name: 'Field notes',
      content: '# A saved edda\n',
    });
    await mount('# Scratch work\n');
    await showGithub();
    await click(button('Render with GitHub'));
    await settle();
    expect(container.querySelector('.markdown-body')).not.toBeNull();

    // Back to a saved document's URL: the page stays, its document changes.
    params.slug = 'field-notes-abc123';
    await act(async () => root.render(<EddaPage />));
    await settle(400);
    await click(surface('GitHub'));
    await settle(100);
    expect(container.querySelector('.markdown-body')).toBeNull();
    expect(maybeButton('Render with GitHub')).toBeDefined();
  });

  it('never shows a scratch render that lands after a saved document opened', async () => {
    wire.fetchEdda.mockResolvedValue({
      id: 'abc123',
      slug: 'field-notes-abc123',
      name: 'Field notes',
      content: '# A saved edda\n',
    });
    let answer: ((response: Response) => void) | undefined;
    github.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    await mount('# Scratch work\n');
    await showGithub();
    await click(button('Render with GitHub'));
    params.slug = 'field-notes-abc123';
    await act(async () => root.render(<EddaPage />));
    await settle(400);
    answer?.(
      new Response('<p>Late scratch render</p>', { headers: { 'content-type': 'text/html' } }),
    );
    await settle();
    await click(surface('GitHub'));
    await settle(100);
    expect(container.textContent).not.toContain('Late scratch render');
  });

  it('goes back to Bifrost and says so when the surface cannot be fetched', async () => {
    const chunk = vi
      .spyOn(githubPreviewChunk, 'load')
      .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'));
    await mount();
    await click(surface('GitHub'));
    await settle(100);
    expect(chunk).toHaveBeenCalledTimes(1);
    expect(surface('Bifrost').getAttribute('aria-pressed')).toBe('true');
    expect(document.body.textContent).toContain("The GitHub preview couldn't load.");

    // The next switch is a real second attempt.
    await click(surface('GitHub'));
    await settle(100);
    expect(container.querySelector('.gh-preview')).not.toBeNull();
  });
});

describe('Edda on a phone: the GitHub surface', () => {
  let container: HTMLDivElement;
  let root: Root;
  let github: ReturnType<typeof vi.fn<typeof fetch>>;
  const width = window.innerWidth;

  const settle = async (ms = 50) => {
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, ms));
    });
  };
  const press = async (group: string, label: string) => {
    const scope = group
      ? container.querySelector(`[role="group"][aria-label="${group}"]`)
      : container;
    const found = [...(scope?.querySelectorAll('button') ?? [])].find(
      (el) => el.textContent?.trim() === label,
    );
    if (!found) throw new Error(`no button labelled "${label}"`);
    await act(async () => {
      found.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle(100);
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(window, 'innerWidth', { value: 375, configurable: true });
    const empty = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
    Range.prototype.getClientRects = empty as unknown as () => DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    localStorage.clear();
    sessionStorage.clear();
    installTestSession();
    vi.clearAllMocks();
    params.slug = undefined;
    github = vi.fn<typeof fetch>(
      async () => new Response(GITHUB_HTML, { headers: { 'content-type': 'text/html' } }),
    );
    vi.stubGlobal('fetch', github);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    uninstallTestSession();
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
  });

  it('keeps the render across the Edit / Preview toggle, with no new request', async () => {
    putEddaSeed({ text: DOC, title: 'Field notes' });
    await act(async () => root.render(<EddaPage />));
    await settle(400);
    await press('Pane', 'Preview');
    await press('Preview surface', 'GitHub');
    await press('', 'Render with GitHub');
    expect(github).toHaveBeenCalledTimes(1);

    await press('Pane', 'Edit');
    expect(container.querySelector('.gh-preview')).toBeNull();
    await press('Pane', 'Preview');
    expect(container.querySelector('.markdown-body')?.textContent).toContain('says GitHub');
    expect(github).toHaveBeenCalledTimes(1);
  });
});
