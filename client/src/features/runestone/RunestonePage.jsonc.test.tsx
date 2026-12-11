// @vitest-environment jsdom
/**
 * Runestone's JSON/JSONC mode (PLAN-42): strict JSON by default, a switch that
 * changes how the buffer is read and never the buffer, and the format carried
 * through drafts, hand-offs, saves, imports and exports.
 *
 * The buffer is read back through Download (saveText is mocked), which hands over
 * exactly what the editor holds — no reading CodeMirror's DOM.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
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
  fetchRunestone: vi.fn(),
  RUNESTONE_CONFIG: { maxDocKb: 2048 },
  saveRunestone: vi.fn(),
  updateRunestone: vi.fn(),
}));
vi.mock('../../core/runestone', () => wire);

const files = vi.hoisted(() => ({ saveText: vi.fn(), saveBlob: vi.fn() }));
// Only the saving is stood in for: the file name is the real helper's.
vi.mock('../../core/saveBlob', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../core/saveBlob')>()),
  ...files,
}));

const clipboard = vi.hoisted(() => ({ copyText: vi.fn(() => Promise.resolve(true)) }));
vi.mock('../../core/copy', () => clipboard);

import { RunestonePage } from './RunestonePage';
import { putRunestoneSeed } from '../../core/runestoneSeed';
import { SCRATCH, recordKey } from '../../core/drafts/records';
import { installTestSession, uninstallTestSession } from '../../core/drafts/testing';

const COMMENTED = '{\n  // the port\n  "port": 4646,\n  "big": 9007199254740993,\n}';

const SAVED = {
  id: 'doc-1',
  name: 'Bridge Settings',
  slug: 'bridge-settings-abc123',
  authorDeviceId: null,
  sizeBytes: 9,
  createdAt: 0,
  modifiedAt: 0,
  content: '{"a":1}',
  format: 'json',
};

describe('RunestonePage — JSON and JSONC', () => {
  let container: HTMLDivElement;
  let root: Root;
  let tab: string;

  /** This tab's scratch draft, as stored. */
  const ownDraft = () => {
    const raw = localStorage.getItem(recordKey('runestone', tab, SCRATCH));
    return raw === null ? null : (JSON.parse(raw) as { payload: Record<string, unknown> }).payload;
  };

  const render = async () => {
    await act(async () => {
      root.render(<RunestonePage />);
    });
  };

  /** Past the 300 ms validation debounce (and the 500 ms draft mirror). */
  const settle = async (ms = 350) => {
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, ms));
    });
  };

  const button = (label: string): HTMLButtonElement => {
    const found = [...container.querySelectorAll('button')].find(
      (el) => el.textContent?.trim() === label,
    );
    if (!found) throw new Error(`no button labelled "${label}"`);
    return found;
  };
  const maybeButton = (label: string) =>
    [...container.querySelectorAll('button')].find((el) => el.textContent?.trim() === label);

  const radio = (value: 'json' | 'jsonc'): HTMLInputElement => {
    const found = container.querySelector<HTMLInputElement>(
      `input[name="rune-format"][value="${value}"]`,
    );
    if (!found) throw new Error(`no ${value} radio`);
    return found;
  };

  const click = async (el: HTMLElement) => {
    await act(async () => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  };

  /** What the editor holds, and the name and type it exports under. */
  const exported = async (): Promise<{ text: string; name: string; mime: string }> => {
    files.saveText.mockClear();
    await click(button('Download'));
    const [text, name, mime] = files.saveText.mock.calls[0] as [string, string, string];
    return { text, name, mime };
  };

  const status = () => container.querySelector('.rune-status')?.textContent ?? '';

  const importFile = async (name: string, content: string, type = '') => {
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('no file input');
    const file = new File([content], name, { type });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // file.text() resolves on a later task; the checks wait for the debounce.
    await settle();
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    // jsdom has no layout; CodeMirror measures text ranges after an edit.
    const empty = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
    Range.prototype.getClientRects = empty as unknown as () => DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    localStorage.clear();
    sessionStorage.clear();
    // A tab of its own per test, with drafts coordinated in memory (PLAN-43).
    tab = installTestSession().me()?.tab ?? '';
    vi.clearAllMocks();
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    delete params.slug;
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

  it('opens a new document in strict JSON, which refuses comments', async () => {
    putRunestoneSeed({ title: 'Seeded', text: COMMENTED });
    await render();
    expect(radio('json').checked).toBe(true);
    expect(radio('jsonc').checked).toBe(false);
    await settle();
    expect(status()).toMatch(/errors? in JSON/);
    // The comments are not lost, just not valid here: the hint says where they are.
    expect(status()).toContain('Valid as JSONC');
    expect(button('Save to Pensieve').disabled).toBe(true);
  });

  it('switches to JSONC without touching a byte, and saves in it', async () => {
    putRunestoneSeed({ title: 'Seeded', text: COMMENTED });
    await render();
    await click(radio('jsonc'));
    expect(radio('jsonc').checked).toBe(true);
    await settle();
    expect(status()).toContain('Valid JSONC');
    expect((await exported()).text).toBe(COMMENTED);

    wire.saveRunestone.mockResolvedValue({ ...SAVED, content: COMMENTED, format: 'jsonc' });
    await click(button('Save to Pensieve'));
    expect(wire.saveRunestone).toHaveBeenCalledWith({
      name: 'Seeded',
      content: COMMENTED,
      format: 'jsonc',
    });

    // And back to JSON: still the same bytes, now invalid, and unsaveable.
    await click(radio('json'));
    await settle();
    expect((await exported()).text).toBe(COMMENTED);
    expect(status()).toMatch(/errors? in JSON/);
    expect(button('Save').disabled).toBe(true);
  });

  it('opens a seed in the format it was handed', async () => {
    putRunestoneSeed({ title: 'Handed', text: COMMENTED, format: 'jsonc' });
    await render();
    expect(radio('jsonc').checked).toBe(true);
    await settle();
    expect(status()).toContain('Valid JSONC');
  });

  it('loads a saved JSONC document in JSONC', async () => {
    params.slug = SAVED.slug;
    wire.fetchRunestone.mockResolvedValue({ ...SAVED, content: COMMENTED, format: 'jsonc' });
    await render();
    expect(radio('jsonc').checked).toBe(true);
    expect(button('Saved')).toBeTruthy();
  });

  it('marks a saved document dirty on a mode change alone, and persists it', async () => {
    params.slug = SAVED.slug;
    wire.fetchRunestone.mockResolvedValue(SAVED);
    await render();
    expect(button('Saved').disabled).toBe(true);

    await click(radio('jsonc'));
    await settle();
    expect(container.textContent).toContain('Unsaved changes');
    wire.updateRunestone.mockResolvedValue({ ...SAVED, format: 'jsonc' });
    await click(button('Save'));
    // The text did not change, so the update carries none (the format-only path).
    expect(wire.updateRunestone).toHaveBeenCalledWith('doc-1', {
      name: SAVED.name,
      format: 'jsonc',
    });
    expect(button('Saved')).toBeTruthy();

    // Switching back is a change again.
    await click(radio('json'));
    expect(button('Save').disabled).toBe(false);
  });

  it('switches the format of a document past a lowered size cap, sending no content', async () => {
    params.slug = SAVED.slug;
    wire.fetchRunestone.mockResolvedValue(SAVED);
    const cap = wire.RUNESTONE_CONFIG.maxDocKb;
    // 5 bytes: the saved 7-byte document is now over the cap.
    wire.RUNESTONE_CONFIG.maxDocKb = 5 / 1024;
    try {
      await render();
      await settle();
      expect(container.textContent).toContain('past the');
      await click(radio('jsonc'));
      await settle();
      expect(button('Save').disabled).toBe(false);
      wire.updateRunestone.mockResolvedValue({ ...SAVED, format: 'jsonc' });
      await click(button('Save'));
      expect(wire.updateRunestone).toHaveBeenCalledWith('doc-1', {
        name: SAVED.name,
        format: 'jsonc',
      });
    } finally {
      wire.RUNESTONE_CONFIG.maxDocKb = cap;
    }
  });

  it('still refuses to save new text past the cap', async () => {
    const cap = wire.RUNESTONE_CONFIG.maxDocKb;
    wire.RUNESTONE_CONFIG.maxDocKb = 5 / 1024;
    try {
      putRunestoneSeed({ title: 'Too big', text: '{"too": "big"}' });
      await render();
      await settle();
      expect(button('Save to Pensieve').disabled).toBe(true);
    } finally {
      wire.RUNESTONE_CONFIG.maxDocKb = cap;
    }
  });

  it('mirrors the format into the scratch draft and brings it back on return', async () => {
    putRunestoneSeed({ title: 'Drafted', text: COMMENTED, format: 'jsonc' });
    await render();
    await settle(600);
    expect(ownDraft()).toMatchObject({ title: 'Drafted', text: COMMENTED, format: 'jsonc' });

    // Leaving and coming back (or reloading) in this tab restores it silently.
    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    expect(radio('jsonc').checked).toBe(true);
    await settle();
    expect((await exported()).text).toBe(COMMENTED);
  });

  it('restores a JSONC draft saved before the per-tab update in JSONC', async () => {
    localStorage.setItem(
      'bifrost.runestone.draft',
      JSON.stringify({ title: 'Earlier', text: COMMENTED, format: 'jsonc', savedAt: 1 }),
    );
    await render();
    await settle(50);
    // Offered, not applied: the editor opens blank in strict JSON.
    expect(container.textContent).toContain('Restore draft saved before this update?');
    expect(radio('json').checked).toBe(true);
    await click(button('Restore'));
    await settle(50);
    expect(radio('jsonc').checked).toBe(true);
    expect(localStorage.getItem('bifrost.runestone.draft')).toBeNull();
    await settle();
    expect((await exported()).text).toBe(COMMENTED);
  });

  it('reads a draft cached before PLAN-42 (no format) as strict JSON', async () => {
    localStorage.setItem(
      'bifrost.runestone.draft',
      JSON.stringify({ title: 'Old', text: '{"a":1}', savedAt: 1 }),
    );
    await render();
    await settle(50);
    await click(button('Restore'));
    await settle(50);
    expect(radio('json').checked).toBe(true);
    expect(container.querySelector<HTMLInputElement>('input.rune-title')?.value).toBe('Old');
  });

  it('imports .jsonc as JSONC (strict contents included) and .json as JSON', async () => {
    await render();
    await importFile('settings.jsonc', '{"strict": true}');
    expect(radio('jsonc').checked).toBe(true);
    expect(container.querySelector<HTMLInputElement>('input.rune-title')?.value).toBe('settings');
    expect(await exported()).toEqual({
      text: '{"strict": true}',
      name: 'settings.jsonc',
      mime: 'application/jsonc',
    });

    await importFile('plain.json', '{"a": 1}');
    expect(radio('json').checked).toBe(true);
    expect(await exported()).toEqual({
      text: '{"a": 1}',
      name: 'plain.json',
      mime: 'application/json',
    });
  });

  // PLAN-45: one rule for every entry path (picker, drop, From URL). A .json
  // file that parses only as JSONC (tsconfig.json, .vscode/settings.json)
  // opens as JSONC and says so, instead of opening as broken JSON.
  it('opens a commented .json as JSONC and says why, from the picker and from a drop', async () => {
    const notices = () =>
      [...document.querySelectorAll('.toast[role="status"]')]
        .map((el) => el.textContent)
        .join(' | ');
    await render();
    await importFile('tsconfig.json', COMMENTED);
    expect(radio('jsonc').checked).toBe(true);
    expect(notices()).toContain(
      'Imported tsconfig.json. Opened as JSONC: it has comments or trailing commas.',
    );
    expect(await exported()).toEqual({
      text: COMMENTED,
      name: 'tsconfig.jsonc',
      mime: 'application/jsonc',
    });

    await importFile('plain.json', '{"a": 1}');
    expect(radio('json').checked).toBe(true);

    const drop = new Event('drop', { bubbles: true, cancelable: true });
    const file = new File([COMMENTED], 'settings.json', { type: 'application/json' });
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [file] } });
    const zone = container.querySelector('.rune-body');
    if (!zone) throw new Error('no drop zone');
    await act(async () => {
      zone.dispatchEvent(drop);
    });
    await settle();
    expect(radio('jsonc').checked).toBe(true);
    expect(notices()).toContain('Imported settings.json. Opened as JSONC');
  });

  it('keeps Unescape off in JSONC, with the reason, and offers Copy as strict JSON', async () => {
    putRunestoneSeed({ title: 'Seeded', text: COMMENTED, format: 'jsonc' });
    await render();
    await settle();
    // Unavailable, but focusable and described, so the reason reaches everyone.
    const unescape = button('Unescape');
    expect(unescape.disabled).toBe(false);
    expect(unescape.getAttribute('aria-disabled')).toBe('true');
    const reason = document.getElementById(unescape.getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent).toMatch(/drop its comments/);
    await click(unescape);
    expect(container.textContent).toMatch(/Unescape works on strict JSON only/);
    expect((await exported()).text).toBe(COMMENTED);

    await click(button('Copy as strict JSON'));
    expect(clipboard.copyText).toHaveBeenCalledWith(
      '{\n  "port": 4646,\n  "big": 9007199254740993\n}',
    );
    expect((await exported()).text).toBe(COMMENTED);

    await click(radio('json'));
    expect(maybeButton('Copy as strict JSON')).toBeUndefined();
  });

  it('copies a JSONC document as JS without touching it', async () => {
    putRunestoneSeed({ title: 'Seeded', text: COMMENTED, format: 'jsonc' });
    await render();
    await settle();
    await click(button('Copy as JS'));
    const [js] = clipboard.copyText.mock.calls[0] as unknown as [string];
    expect(js).toContain('port: 4646');
    expect((await exported()).text).toBe(COMMENTED);
  });

  it('formats, minifies and sorts JSONC with every comment kept', async () => {
    const doc = '{"b": 2, // bee\n"a": [1, 2,], /* ay */ "c": 1.50}';
    putRunestoneSeed({ title: 'Seeded', text: doc, format: 'jsonc' });
    await render();
    await settle();
    const comments = (text: string) => text.match(/\/\/ bee|\/\* ay \*\//g)?.sort();

    await click(button('Format'));
    let text = (await exported()).text;
    expect(comments(text)).toEqual(['/* ay */', '// bee']);
    await settle();

    await click(button('Sort keys'));
    text = (await exported()).text;
    expect(comments(text)).toEqual(['/* ay */', '// bee']);
    expect(text.indexOf('"a"')).toBeLessThan(text.indexOf('"b"'));
    expect(text).toContain('// bee');
    expect(text).toContain('1.50');
    await settle();

    await click(button('Minify'));
    text = (await exported()).text;
    expect(comments(text)).toEqual(['/* ay */', '// bee']);
    expect(text).toContain('// bee\n');
  });
});
