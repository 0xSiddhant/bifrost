// @vitest-environment jsdom
/**
 * From URL in each document editor (PLAN-45), against a stand-in GitHub: a
 * linked file goes through the same funnel as a picked one (cap, title,
 * notice), `?from=` fills the dialog in and spends nothing, and a saved
 * document never offers it. Each editor wires the dialog itself, so this runs
 * against all four rather than trusting that they agree.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';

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
  runestone: {
    fetchRunestone: vi.fn(),
    saveRunestone: vi.fn(),
    updateRunestone: vi.fn(),
    RUNESTONE_CONFIG: { maxDocKb: 2048 },
  },
  edda: {
    fetchEdda: vi.fn(),
    saveEdda: vi.fn(),
    updateEdda: vi.fn(),
    EDDA_CONFIG: { maxDocKb: 2048, livePreviewMaxKb: 512 },
  },
  groot: {
    fetchGroot: vi.fn(),
    saveGroot: vi.fn(),
    updateGroot: vi.fn(),
    GROOT_CONFIG: { maxDocKb: 2048 },
  },
  atlas: {
    fetchAtlas: vi.fn(),
    saveAtlas: vi.fn(),
    updateAtlas: vi.fn(),
    ATLAS_CONFIG: { maxDocKb: 2048 },
  },
}));
vi.mock('../core/runestone', () => wire.runestone);
vi.mock('../core/edda', () => wire.edda);
vi.mock('../core/groot', () => wire.groot);
vi.mock('../core/atlas', () => wire.atlas);

const files = vi.hoisted(() => ({ saveText: vi.fn(), saveBlob: vi.fn() }));
vi.mock('../core/saveBlob', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../core/saveBlob')>()),
  ...files,
}));
vi.mock('../core/log', () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), reportError: vi.fn() },
}));

import { RunestonePage } from './runestone/RunestonePage';
import { EddaPage } from './edda/EddaPage';
import { GrootPage } from './groot/GrootPage';
import { AtlasPage } from './atlas/AtlasPage';
import { GITHUB_API } from '../core/github/request';
import { JSONC_PROMOTED_NOTICE } from '../core/json';
import { installTestSession, uninstallTestSession } from '../core/drafts/testing';

const PLIST =
  '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n  <key>k</key>\n  <string>v</string>\n</dict>\n</plist>\n';
const RAW = 'application/vnd.github.raw+json; charset=utf-8';

interface Editor {
  id: 'runestone' | 'edda' | 'groot' | 'atlas';
  Page: ComponentType;
  config: { maxDocKb: number };
  fetchDoc: ReturnType<typeof vi.fn>;
  path: string;
  body: string;
}

const EDITORS: Editor[] = [
  {
    id: 'runestone',
    Page: RunestonePage,
    config: wire.runestone.RUNESTONE_CONFIG,
    fetchDoc: wire.runestone.fetchRunestone,
    path: 'config/bridge.json',
    body: '{"port": 4646}',
  },
  {
    id: 'edda',
    Page: EddaPage,
    config: wire.edda.EDDA_CONFIG,
    fetchDoc: wire.edda.fetchEdda,
    path: 'docs/field-notes.md',
    body: '# Field notes\n',
  },
  {
    id: 'groot',
    Page: GrootPage,
    config: wire.groot.GROOT_CONFIG,
    fetchDoc: wire.groot.fetchGroot,
    path: 'deploy/release-train.yaml',
    body: 'replicas: 2\n',
  },
  {
    id: 'atlas',
    Page: AtlasPage,
    config: wire.atlas.ATLAS_CONFIG,
    fetchDoc: wire.atlas.fetchAtlas,
    path: 'App/Info.plist',
    body: PLIST,
  },
];

describe.each(EDITORS)('$id: From URL', (editor) => {
  let container: HTMLDivElement;
  let root: Root;
  let github: ReturnType<typeof vi.fn<typeof fetch>>;
  let replies: Record<string, { body: string; type?: string; status?: number }>;

  const name = editor.path.split('/').pop() as string;
  const link = `https://github.com/acme/bridge/blob/main/${editor.path}`;
  const api = `${GITHUB_API}/repos/acme/bridge/contents/${editor.path}?ref=main`;

  const button = (label: string): HTMLButtonElement => {
    const found = [...container.querySelectorAll('button')].find(
      (el) => el.textContent?.trim() === label,
    );
    if (!found) throw new Error(`no button labelled "${label}"`);
    return found;
  };
  const settle = async (ms = 50) => {
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, ms));
    });
  };
  const click = async (el: HTMLElement) => {
    await act(async () => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  };
  const dialog = () => container.querySelector('[role="dialog"]');
  /** The page's notice: a floating toast is portalled to <body>. */
  const notices = () =>
    [...document.querySelectorAll('.toast[role="status"]')].map((el) => el.textContent).join(' | ');
  const linkInput = () => container.querySelector<HTMLInputElement>('input.ifu__input');
  const title = () =>
    container.querySelector<HTMLInputElement>('input[aria-label="Document title"]')?.value;
  const typeLink = async (value: string) => {
    const input = linkInput();
    if (!input) throw new Error('the dialog is not open');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  /** What the editor holds, read back through Download. */
  const held = async () => {
    files.saveText.mockClear();
    await click(button('Download'));
    return files.saveText.mock.calls[0]?.[0] as string;
  };
  const load = async (value: string) => {
    await click(button('From URL'));
    await typeLink(value);
    await click(button('Load'));
    await settle(400);
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const empty = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
    Range.prototype.getClientRects = empty as unknown as () => DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    localStorage.clear();
    sessionStorage.clear();
    installTestSession();
    vi.clearAllMocks();
    editor.config.maxDocKb = 2048;
    params.slug = undefined;
    window.history.replaceState(null, '', `/${editor.id}`);
    replies = { [api]: { body: editor.body } };
    github = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (!url.startsWith('https://api.github.com/')) throw new Error(`unexpected request: ${url}`);
      const reply = replies[url];
      return new Response(reply?.body ?? '{"message":"Not Found"}', {
        status: reply?.status ?? (reply ? 200 : 404),
        headers: {
          'content-type': reply?.type ?? (reply ? RAW : 'application/json'),
          'x-ratelimit-limit': '60',
          'x-ratelimit-remaining': '41',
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
    window.history.replaceState(null, '', '/');
  });

  it('imports a linked file the way the picker does: buffer, title and notice', async () => {
    await act(async () => root.render(<editor.Page />));
    await settle();
    await load(link);

    expect(github).toHaveBeenCalledTimes(1);
    expect(String(github.mock.calls[0]?.[0])).toBe(api);
    expect(dialog()).toBeNull();
    expect(notices()).toContain(`Imported ${name}`);
    expect(title()).toBe(name.replace(/\.[a-z]+$/, ''));
    expect(await held()).toBe(editor.body);
  });

  it("refuses a file over the editor's limit and leaves the buffer alone", async () => {
    editor.config.maxDocKb = 1;
    replies[api] = { body: `${editor.body}${' '.repeat(2048)}` };
    await act(async () => root.render(<editor.Page />));
    await settle();
    const before = await held();
    await load(link);

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'That file is over the 1.0 KB limit.',
    );
    expect(notices()).not.toContain('Imported');
    expect(await held()).toBe(before);
  });

  it('opens with ?from= filled in, requests nothing, and drops the parameter', async () => {
    window.history.replaceState(
      null,
      '',
      `/${editor.id}?from=${encodeURIComponent(link)}&view=split#top`,
    );
    await act(async () => root.render(<editor.Page />));
    await settle();

    expect(dialog()).not.toBeNull();
    expect(linkInput()?.value).toBe(link);
    expect(github).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(
      { pathname: `/${editor.id}`, search: '?view=split', hash: '#top' },
      { replace: true },
    );
  });

  it('never offers ?from= over a saved document', async () => {
    params.slug = 'saved-abc123';
    editor.fetchDoc.mockResolvedValue({
      id: `${editor.id}-1`,
      name: 'Saved',
      slug: params.slug,
      authorDeviceId: null,
      sizeBytes: editor.body.length,
      createdAt: 0,
      modifiedAt: 1,
      content: editor.body,
      format: editor.id === 'runestone' ? 'json' : undefined,
    });
    window.history.replaceState(
      null,
      '',
      `/${editor.id}/${params.slug}?from=${encodeURIComponent(link)}`,
    );
    await act(async () => root.render(<editor.Page />));
    await settle(200);

    expect(dialog()).toBeNull();
    expect(github).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalledWith(expect.anything(), { replace: true });
  });
});

describe('From URL, editor by editor', () => {
  let container: HTMLDivElement;
  let root: Root;

  const button = (label: string): HTMLButtonElement => {
    const found = [...container.querySelectorAll('button')].find(
      (el) => el.textContent?.trim() === label,
    );
    if (!found) throw new Error(`no button labelled "${label}"`);
    return found;
  };
  const notices = () =>
    [...document.querySelectorAll('.toast[role="status"]')].map((el) => el.textContent).join(' | ');
  const act_ = async (fn: () => unknown) =>
    act(async () => {
      await fn();
    });
  const load = async (value: string) => {
    await act_(() => button('From URL').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const input = container.querySelector<HTMLInputElement>('input.ifu__input') as HTMLInputElement;
    await act_(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act_(() => button('Load').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await act_(() => new Promise((resolve) => window.setTimeout(resolve, 400)));
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const empty = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
    Range.prototype.getClientRects = empty as unknown as () => DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    localStorage.clear();
    sessionStorage.clear();
    installTestSession();
    vi.clearAllMocks();
    params.slug = undefined;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    uninstallTestSession();
    vi.unstubAllGlobals();
  });

  it('Runestone opens a commented tsconfig.json as JSONC and says so', async () => {
    const commented = '{\n  // strict on\n  "compilerOptions": { "strict": true, },\n}';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(commented, { headers: { 'content-type': RAW } })),
    );
    await act(async () => root.render(<RunestonePage />));
    await load('github.com/acme/bridge/blob/main/tsconfig.json');

    expect(notices()).toContain(`Imported tsconfig.json. ${JSONC_PROMOTED_NOTICE}.`);
    expect(
      container.querySelector<HTMLInputElement>('input[name="rune-format"][value="jsonc"]')
        ?.checked,
    ).toBe(true);
  });

  it("Edda imports a repository's README from the repository's link", async () => {
    const readme = '# Bridge\n\nRuns on port 4646.\n';
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            name: 'README.md',
            size: readme.length,
            encoding: 'base64',
            content: btoa(readme),
            html_url: 'https://github.com/acme/bridge/blob/main/README.md',
          }),
          { headers: { 'content-type': 'application/json; charset=utf-8' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<EddaPage />));
    await load('https://github.com/acme/bridge');

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${GITHUB_API}/repos/acme/bridge/readme`);
    expect(notices()).toContain('Imported README.md');
    files.saveText.mockClear();
    await act_(() => button('Download').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(files.saveText.mock.calls[0]?.[0]).toBe(readme);
  });
});
