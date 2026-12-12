// @vitest-environment jsdom
/**
 * The From URL dialog (PLAN-45), against a stand-in GitHub: what it requests
 * and when, what it hands the editor, what it says on each failure, and its
 * keyboard and focus behaviour (which `Modal` does not provide).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const logged = vi.hoisted(() => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), reportError: vi.fn() },
}));
vi.mock('../log', () => logged);
const clipboard = vi.hoisted(() => ({ copyText: vi.fn(async () => true) }));
vi.mock('../copy', () => clipboard);

import { ImportFromUrl, PRIVACY_LINE, budgetLine, fromLink } from './ImportFromUrl';
import { importRulesFor, type ImportRules } from '../github/import';
import { GITHUB_API } from '../github/request';

const RULES = importRulesFor('runestone', 2048 * 1024);
const EDDA = importRulesFor('edda', 2048 * 1024, { readme: true });
const JSON_TYPE = 'application/json; charset=utf-8';
const RAW = 'application/vnd.github.raw+json; charset=utf-8';
const GIST = 'aa5a315d61ae9438b18d';
const RATE = {
  'x-ratelimit-limit': '60',
  'x-ratelimit-remaining': '57',
  'x-ratelimit-reset': '1797016936',
};
const FILE_URL = `${GITHUB_API}/repos/acme/secret-plans/contents/config/app.json?ref=main`;

type Reply = { status?: number; type?: string; body: BodyInit; headers?: Record<string, string> };

function github(replies: Record<string, Reply | (() => Promise<Response>)>) {
  return vi.fn<typeof fetch>(async (input) => {
    const reply = replies[String(input)];
    if (typeof reply === 'function') return reply();
    if (!reply) {
      return new Response('{"message":"Not Found"}', {
        status: 404,
        headers: { 'content-type': JSON_TYPE, ...RATE },
      });
    }
    return new Response(reply.body, {
      status: reply.status ?? 200,
      headers: { 'content-type': reply.type ?? RAW, ...RATE, ...reply.headers },
    });
  });
}

const gistReply = (files: Array<Record<string, unknown>>) => ({
  type: JSON_TYPE,
  body: JSON.stringify({
    id: GIST,
    html_url: `https://gist.github.com/${GIST}`,
    files: Object.fromEntries(files.map((file) => [file.filename, file])),
  }),
});
const gistFile = (
  filename: string,
  content: string | null,
  extra: Record<string, unknown> = {},
) => ({
  filename,
  language: 'JSON',
  raw_url: `https://gist.githubusercontent.com/u/${GIST}/raw/x/${filename}`,
  size: content?.length ?? 0,
  truncated: false,
  content,
  ...extra,
});

describe('ImportFromUrl', () => {
  let container: HTMLDivElement;
  let root: Root;
  let onImport: ReturnType<typeof vi.fn<(file: File) => Promise<void>>>;
  let onClose: ReturnType<typeof vi.fn<() => void>>;

  function Harness(props: {
    fetchImpl: typeof fetch;
    rules?: ImportRules;
    initialUrl?: string;
    startOpen?: boolean;
  }) {
    const [open, setOpen] = useState(props.startOpen ?? true);
    const buttonRef = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button type="button" ref={buttonRef} onClick={() => setOpen(true)}>
          From URL
        </button>
        <ImportFromUrl
          open={open}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
          rules={props.rules ?? RULES}
          onImport={onImport}
          initialUrl={props.initialUrl}
          returnFocusRef={buttonRef}
          linkPath="/runestone"
          fetchImpl={props.fetchImpl}
        />
      </>
    );
  }

  const render = async (props: Parameters<typeof Harness>[0]) => {
    await act(async () => root.render(<Harness {...props} />));
  };
  const flush = async () => {
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      });
    }
  };
  const input = () => {
    const found = container.querySelector<HTMLInputElement>('input.ifu__input');
    if (!found) throw new Error('no link input');
    return found;
  };
  const button = (label: string) => {
    const found = [...container.querySelectorAll('button')].find(
      (el) => el.textContent?.trim() === label,
    );
    if (!found) throw new Error(`no button "${label}"`);
    return found;
  };
  const type = async (value: string) => {
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input(), value);
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const click = async (el: HTMLElement) => {
    await act(async () => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
  };
  const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? null;
  const dialog = () => container.querySelector('[role="dialog"]');

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    onImport = vi.fn<(file: File) => Promise<void>>(async () => undefined);
    onClose = vi.fn<() => void>();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it('shows a prefilled link and requests nothing until Load', async () => {
    const fetchImpl = github({});
    await render({
      fetchImpl,
      initialUrl: 'https://github.com/acme/secret-plans/blob/main/config/app.json',
    });
    await flush();
    expect(input().value).toBe('https://github.com/acme/secret-plans/blob/main/config/app.json');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(container.textContent).toContain(PRIVACY_LINE);
  });

  it('moves focus to the link on open, closes on Esc and gives focus back to the button', async () => {
    await render({ fetchImpl: github({}) });
    expect(document.activeElement).toBe(input());
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(button('From URL'));
  });

  it('closes on the close button and the scrim, as every Modal does', async () => {
    await render({ fetchImpl: github({}) });
    await click(
      container.querySelector<HTMLButtonElement>('button[aria-label="Close"]') as HTMLButtonElement,
    );
    expect(dialog()).toBeNull();
    await click(button('From URL'));
    expect(dialog()).not.toBeNull();
    await click(container.querySelector<HTMLElement>('.modal-scrim') as HTMLElement);
    expect(dialog()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('loads a file into the editor, then closes', async () => {
    const fetchImpl = github({ [FILE_URL]: { body: '{"debug": false}' } });
    await render({ fetchImpl });
    await type('github.com/acme/secret-plans/blob/main/config/app.json');
    await click(button('Load'));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onImport).toHaveBeenCalledTimes(1);
    const file = onImport.mock.calls[0]?.[0] as File;
    expect(file.name).toBe('app.json');
    expect(await file.text()).toBe('{"debug": false}');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    // Opened again, it says what the last call left.
    await click(button('From URL'));
    expect(container.querySelector('.ifu__budget')?.textContent).toBe(
      '57 of 60 GitHub requests left this hour on this network.',
    );
    expect(input().value).toBe('');
  });

  it('submits with Enter', async () => {
    const fetchImpl = github({ [FILE_URL]: { body: '{}' } });
    await render({ fetchImpl });
    await type('github.com/acme/secret-plans/blob/main/config/app.json');
    await act(async () => {
      container
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it('opens ready again after a close cut a Load short', async () => {
    // GitHub never answers; only the close's abort ends the request.
    const fetchImpl = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    await render({ fetchImpl });
    await type('github.com/acme/secret-plans/blob/main/config/app.json');
    await click(button('Load'));
    expect(button('Loading…').disabled).toBe(true);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flush();
    expect(dialog()).toBeNull();
    await click(button('From URL'));
    await type('github.com/acme/secret-plans/blob/main/config/app.json');
    expect(button('Load').disabled).toBe(false);
    expect(alertText()).toBeNull();
    expect(logged.log.warn).not.toHaveBeenCalled();
    expect(logged.log.error).not.toHaveBeenCalled();
  });

  it('drops a Load still running when the link is edited', async () => {
    // GitHub answers only when the test says so, or fails on the abort.
    let release: () => void = () => undefined;
    const fetchImpl = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((resolve, reject) => {
          release = () =>
            resolve(
              new Response('{"old": true}', {
                status: 200,
                headers: { 'content-type': RAW, ...RATE },
              }),
            );
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    await render({ fetchImpl });
    await type('github.com/acme/secret-plans/blob/main/config/app.json');
    await click(button('Load'));
    expect(button('Loading…').disabled).toBe(true);
    await type('github.com/acme/secret-plans/blob/main/config/other.json');
    expect(button('Load').disabled).toBe(false);
    await act(async () => release());
    await flush();
    expect(onImport).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
    expect(input().value).toBe('github.com/acme/secret-plans/blob/main/config/other.json');
    expect(alertText()).toBeNull();
    expect(logged.log.warn).not.toHaveBeenCalled();
  });

  it("stays open and does not blame GitHub when the editor can't open the file", async () => {
    const fetchImpl = github({ [FILE_URL]: { body: '{}' } });
    onImport.mockRejectedValueOnce(new TypeError('boom'));
    await render({ fetchImpl });
    await type('github.com/acme/secret-plans/blob/main/config/app.json');
    await click(button('Load'));
    expect(onImport).toHaveBeenCalledTimes(1);
    expect(dialog()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(alertText()).toBe("The editor couldn't open that file.");
    expect(button('Load').disabled).toBe(false);
    expect(logged.log.error).toHaveBeenCalledTimes(1);
    const [line] = logged.log.error.mock.calls[0] as [string];
    expect(line).toBe('github import: the editor could not open the file (TypeError)');
    expect(line).not.toMatch(/acme|secret|app\.json/);
  });

  const failures: Array<[string, Reply | (() => Promise<Response>), RegExp, string]> = [
    [
      'not found',
      { status: 404, type: JSON_TYPE, body: '{}' },
      /couldn't find that/,
      'not-found (404)',
    ],
    [
      'rate-limited',
      { status: 403, type: JSON_TYPE, body: '{}', headers: { 'x-ratelimit-remaining': '0' } },
      /anonymous limit is used up for this network\. It resets at \d\d:\d\d\./,
      'rate-limited (403)',
    ],
    [
      'too large',
      { body: 'x'.repeat(3 * 1024 * 1024) },
      /^That file is over the 2\.0 MB limit\.$/,
      'too-large (200)',
    ],
    ['an error', { status: 503, type: JSON_TYPE, body: '{}' }, /error \(503\)/, 'http (503)'],
    [
      'unreachable',
      async () => {
        throw new TypeError('Failed to fetch');
      },
      /Couldn't reach GitHub/,
      'network',
    ],
  ];

  it.each(failures)(
    'says so on %s, stays open, imports nothing and logs no link',
    async (_label, reply, message, logged_) => {
      const fetchImpl = github({ [FILE_URL]: reply });
      await render({ fetchImpl });
      await type('github.com/acme/secret-plans/blob/main/config/app.json');
      await click(button('Load'));
      expect(alertText()).toMatch(message);
      expect(dialog()).not.toBeNull();
      expect(onImport).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(logged.log.warn).toHaveBeenCalledWith(`github import failed: ${logged_}`, {
        module: 'github',
      });
      const everything = JSON.stringify([logged.log.warn.mock.calls, logged.log.error.mock.calls]);
      for (const secret of ['acme', 'secret-plans', 'config', 'app.json']) {
        expect(everything).not.toContain(secret);
      }
    },
  );

  it('says when the budget is gone', async () => {
    const fetchImpl = github({
      [FILE_URL]: {
        status: 403,
        type: JSON_TYPE,
        body: '{}',
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1797016936' },
      },
    });
    await render({ fetchImpl });
    await type('github.com/acme/secret-plans/blob/main/config/app.json');
    await click(button('Load'));
    expect(container.querySelector('.ifu__budget')?.textContent).toMatch(
      /^No GitHub requests left this hour\. It resets at \d\d:\d\d\.$/,
    );
  });

  it('times out after 15 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fetchImpl = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    await render({ fetchImpl });
    await type('github.com/acme/secret-plans/blob/main/config/app.json');
    await act(async () => {
      button('Load').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(button('Loading…').disabled).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    vi.useRealTimers();
    await flush();
    expect(alertText()).toBe('GitHub took too long to answer. Try again in a moment.');
    expect(button('Load').disabled).toBe(false);
  });

  it('refuses a wrong type with no request and nothing logged', async () => {
    const fetchImpl = github({});
    await render({ fetchImpl });
    await type('github.com/acme/secret-plans/blob/main/deploy.yaml');
    await click(button('Load'));
    expect(alertText()).toBe(
      'Runestone opens .json, .jsonc and .jsonl files; this one is deploy.yaml. Open it in Groot.',
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(logged.log.warn).not.toHaveBeenCalled();
    // A new link clears what was said about the old one.
    await type('github.com/acme/secret-plans/blob/main/x.json');
    expect(alertText()).toBeNull();
  });

  it('links to GitHub when a README cannot be imported here', async () => {
    const fetchImpl = github({
      [`${GITHUB_API}/repos/o/r/readme`]: {
        type: JSON_TYPE,
        body: JSON.stringify({
          name: 'README.rst',
          size: 4,
          encoding: 'base64',
          content: 'eHh4eA==',
          html_url: 'https://github.com/o/r/blob/main/README.rst',
        }),
      },
    });
    await render({ fetchImpl, rules: EDDA });
    await type('https://github.com/o/r');
    await click(button('Load'));
    expect(alertText()).toContain('This README is README.rst');
    const link = container.querySelector<HTMLAnchorElement>('[role="alert"] a');
    expect(link?.href).toBe('https://github.com/o/r/blob/main/README.rst');
    expect(link?.rel).toBe('noreferrer');
  });

  describe('a Gist', () => {
    const GIST_API = `${GITHUB_API}/gists/${GIST}`;

    it('with one file it loads, in one request', async () => {
      const fetchImpl = github({
        [GIST_API]: gistReply([gistFile('a.json', '{"a":1}'), gistFile('x.py', 'x')]),
      });
      await render({ fetchImpl });
      await type(`gist.github.com/u/${GIST}`);
      await click(button('Load'));
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect((onImport.mock.calls[0]?.[0] as File).name).toBe('a.json');
    });

    it('with several it lists them, preselects the anchor, and imports the one chosen', async () => {
      const rawUrl = `https://gist.githubusercontent.com/u/${GIST}/raw/x/big.json`;
      const fetchImpl = github({
        [GIST_API]: gistReply([
          gistFile('a.json', '{"a":1}'),
          gistFile('b.json', '{"b":2}'),
          gistFile('big.json', null, { truncated: true, size: 1_500_000, raw_url: rawUrl }),
          gistFile('huge.json', null, {
            truncated: true,
            size: 1_500_000,
            raw_url: 'https://example.com/x',
          }),
        ]),
        [rawUrl]: { body: '{"big":true}', type: 'text/plain' },
      });
      await render({ fetchImpl });
      await type(`gist.github.com/u/${GIST}#file-b-json`);
      await click(button('Load'));
      expect(onImport).not.toHaveBeenCalled();
      const radios = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
      expect(radios.map((radio) => radio.value)).toEqual([
        'a.json',
        'b.json',
        'big.json',
        'huge.json',
      ]);
      expect(radios.find((radio) => radio.checked)?.value).toBe('b.json');
      // One that cannot be fetched is listed, off, with a way to GitHub.
      expect(radios[3]?.disabled).toBe(true);
      expect(container.textContent).toContain('too large to import here');
      expect(container.querySelector<HTMLAnchorElement>('.ifu__gist a')?.href).toBe(
        `https://gist.github.com/${GIST}`,
      );

      // The truncated one is fetched in full on choosing it.
      await click(radios[2] as HTMLInputElement);
      await click(button('Import file'));
      expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([GIST_API, rawUrl]);
      const file = onImport.mock.calls[0]?.[0] as File;
      expect(file.name).toBe('big.json');
      expect(await file.text()).toBe('{"big":true}');
      expect(dialog()).toBeNull();
    });

    it('does not preselect a linked file too large to import, but the first that can be', async () => {
      const fetchImpl = github({
        [GIST_API]: gistReply([
          gistFile('a.json', '{"a":1}'),
          gistFile('huge.json', null, {
            truncated: true,
            size: 1_500_000,
            raw_url: 'https://example.com/x',
          }),
        ]),
      });
      await render({ fetchImpl });
      await type(`gist.github.com/u/${GIST}#file-huge-json`);
      await click(button('Load'));
      const radios = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
      expect(radios.find((radio) => radio.checked)?.value).toBe('a.json');
      expect(radios[1]?.disabled).toBe(true);
      expect(button('Import file').disabled).toBe(false);
    });

    it('with none the editor opens, it says what the Gist holds', async () => {
      const fetchImpl = github({
        [GIST_API]: gistReply([gistFile('a.py', 'x'), gistFile('b.rb', 'y')]),
      });
      await render({ fetchImpl });
      await type(`gist.github.com/${GIST}`);
      await click(button('Load'));
      expect(alertText()).toContain('This Gist holds a.py and b.rb');
      // That answer spent a request, so the budget line says what is left.
      expect(container.querySelector('.ifu__budget')?.textContent).toBe(
        '57 of 60 GitHub requests left this hour on this network.',
      );
    });
  });

  it('copies a link that opens this editor prefilled, once the link parses', async () => {
    await render({ fetchImpl: github({}) });
    expect(button('Copy link').disabled).toBe(true);
    await type('example.com/a.json');
    expect(button('Copy link').disabled).toBe(true);
    await type('github.com/o/r/blob/main/a b.json');
    expect(button('Copy link').disabled).toBe(true);
    await type('github.com/o/r/blob/main/a.json');
    await click(button('Copy link'));
    expect(clipboard.copyText).toHaveBeenCalledWith(
      `${window.location.origin}/runestone?from=${encodeURIComponent('https://github.com/o/r/blob/main/a.json')}`,
    );
    expect(button('Link copied')).toBeTruthy();
  });
});

describe('budgetLine and fromLink', () => {
  it('words the budget', () => {
    expect(budgetLine({ limit: 60, remaining: 59, resetAt: null })).toBe(
      '59 of 60 GitHub requests left this hour on this network.',
    );
    expect(budgetLine({ limit: null, remaining: null, resetAt: null })).toBeNull();
    expect(budgetLine({ limit: 60, remaining: 0, resetAt: null })).toBe(
      'No GitHub requests left this hour. It resets within the hour.',
    );
  });

  it('builds the ?from= link, adding the scheme a bare link lacks', () => {
    expect(fromLink('http://bifrost.local:4646', '/edda', 'github.com/o/r')).toBe(
      'http://bifrost.local:4646/edda?from=https%3A%2F%2Fgithub.com%2Fo%2Fr',
    );
    expect(fromLink('https://x.dev', '/groot', ' http://github.com/o/r/blob/main/a.yaml ')).toBe(
      'https://x.dev/groot?from=http%3A%2F%2Fgithub.com%2Fo%2Fr%2Fblob%2Fmain%2Fa.yaml',
    );
  });
});
