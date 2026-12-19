// @vitest-environment jsdom
/**
 * Runestone's JSONL mode (PLAN-44): a third format beside JSON and JSONC, read
 * one strict JSON value per line. The switch never touches the buffer; the
 * Record Navigator follows physical lines; transforms work record by record or
 * not at all; and the format rides along through drafts, seeds, saves,
 * imports and exports.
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

import { EditorView } from '@codemirror/view';
import { RunestonePage } from './RunestonePage';
import { putRunestoneSeed } from '../../core/runestoneSeed';
import { SCRATCH, recordKey } from '../../core/drafts/records';
import { installTestSession, uninstallTestSession } from '../../core/drafts/testing';

/** Three valid records, raw tokens that a parse would round. */
const RECORDS = [
  '{"id": 1, "big": 9007199254740993, "tags": ["a", "b"]}',
  '{"id":2,"ratio":1.50}',
  '"three"',
].join('\n');

/** The same, with line 2 broken and line 4 blank. */
const BROKEN = ['{"id": 1}', '{"id" 2}', '{"id": 3}', '', '{"id": 5}'].join('\n');

const SAVED = {
  id: 'doc-1',
  name: 'Event Log',
  slug: 'event-log-abc123',
  authorDeviceId: null,
  sizeBytes: RECORDS.length,
  createdAt: 0,
  modifiedAt: 0,
  content: RECORDS,
  format: 'jsonl',
};

describe('RunestonePage — JSONL', () => {
  let container: HTMLDivElement;
  let root: Root;
  let tab: string;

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

  const buttons = () => [...container.querySelectorAll('button')];
  const button = (label: string): HTMLButtonElement => {
    const found = buttons().find(
      (el) => el.textContent?.trim() === label || el.getAttribute('aria-label') === label,
    );
    if (!found) throw new Error(`no button labelled "${label}"`);
    return found;
  };
  const maybeButton = (label: string) => buttons().find((el) => el.textContent?.trim() === label);

  const radio = (value: 'json' | 'jsonc' | 'jsonl'): HTMLInputElement => {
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

  const exported = async (): Promise<{ text: string; name: string; mime: string }> => {
    files.saveText.mockClear();
    await click(button('Download'));
    const [text, name, mime] = files.saveText.mock.calls[0] as [string, string, string];
    return { text, name, mime };
  };

  const status = () => container.querySelector('.rune-status')?.textContent ?? '';
  const navigator = () => container.querySelector('.rune-records');
  const where = () => container.querySelector('.rune-records__where')?.textContent ?? '';
  /** The floating notice, which is portalled to <body>, outside the page. */
  const toast = () => document.querySelector('.toast-host .toast')?.textContent ?? '';

  /** Type into the navigator's line entry and submit it. */
  const goToLine = async (value: string) => {
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Go to line"]');
    if (!input) throw new Error('no line entry');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      input.form?.requestSubmit();
    });
  };

  const importFile = async (name: string, content: string | Uint8Array, type = '') => {
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('no file input');
    const file = new File([content as BlobPart], name, { type });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
  };

  const open = async (text: string, format: 'json' | 'jsonl' = 'jsonl') => {
    putRunestoneSeed({ title: 'Seeded', text, format });
    await render();
    await settle();
  };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const empty = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
    Range.prototype.getClientRects = empty as unknown as () => DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    localStorage.clear();
    sessionStorage.clear();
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

  it('switches to JSONL without touching a byte, and saves in it', async () => {
    await open(RECORDS, 'json');
    expect(radio('json').checked).toBe(true);
    // Several records are not one JSON document: the hint offers JSONL.
    expect(status()).toMatch(/errors? in JSON/);
    expect(status()).toContain('Valid as JSONL');
    expect(navigator()).toBeNull();

    await click(button('switch to JSONL'));
    expect(radio('jsonl').checked).toBe(true);
    await settle();
    expect(status()).toContain('Valid JSONL · 3 records');
    expect((await exported()).text).toBe(RECORDS);

    wire.saveRunestone.mockResolvedValue(SAVED);
    await click(button('Save to Pensieve'));
    expect(wire.saveRunestone).toHaveBeenCalledWith({
      name: 'Seeded',
      content: RECORDS,
      format: 'jsonl',
    });
  });

  it('reports each invalid line, and will not save until every line is valid', async () => {
    await open(BROKEN);
    expect(status()).toContain('2 invalid lines in JSONL');
    const issues = [...container.querySelectorAll('.rune-issues button')].map(
      (el) => el.textContent,
    );
    expect(issues).toEqual([
      '2:7 Expected ":" after the property name',
      '4:1 Blank line: every JSONL line holds one JSON value',
    ]);
    expect(button('Save to Pensieve').disabled).toBe(true);
    expect(navigator()?.textContent).toContain('3 valid · 2 invalid');
    expect(button('Copy as JSON array').disabled).toBe(true);
    expect(button('Format').disabled).toBe(true);
  });

  it('moves line by line with Previous and Next, and follows the cursor', async () => {
    await open(BROKEN);
    expect(where()).toBe('Line 1 of 5');
    expect(button('Previous line').disabled).toBe(true);
    await click(button('Next line'));
    await settle(200);
    expect(where()).toBe('Line 2 of 5 · not a valid record');
    await click(button('Next line'));
    await click(button('Next line'));
    await settle(200);
    // A blank line is still a line: addressable, and invalid.
    expect(where()).toBe('Line 4 of 5 · not a valid record');
    await click(button('Next line'));
    await settle(200);
    expect(where()).toBe('Line 5 of 5');
    expect(button('Next line').disabled).toBe(true);
  });

  it('takes a line number only from 1 to the line count, and stays put otherwise', async () => {
    await open(BROKEN);
    await goToLine('3');
    await settle(200);
    expect(where()).toBe('Line 3 of 5');
    for (const bad of ['0', '6', 'abc', '2.5', '-1', '']) {
      await goToLine(bad);
      await settle(200);
      expect(container.querySelector('[role="alert"]')?.textContent, bad).toBe(
        'Enter a line from 1 to 5',
      );
      expect(where(), bad).toBe('Line 3 of 5');
    }
  });

  it('refuses a line entry the document has since outgrown', async () => {
    await open(BROKEN);
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Go to line"]');
    // Typed while there were five lines…
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, '5');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // …submitted after the document shrank to two.
    await importFile('short.jsonl', '1\n2\n');
    await act(async () => {
      input?.form?.requestSubmit();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Enter a line from 1 to 2');
    expect(where()).toBe('Line 1 of 2');
  });

  it('jumps from an error to its line', async () => {
    await open(BROKEN);
    const issue = [...container.querySelectorAll<HTMLButtonElement>('.rune-issues button')].find(
      (el) => el.textContent?.startsWith('4:1'),
    );
    if (!issue) throw new Error('no issue for line 4');
    await click(issue);
    await settle(200);
    expect(where()).toBe('Line 4 of 5 · not a valid record');
  });

  /** Where the mounted editor's own cursor is: the editor's state, not the page's copy. */
  const editorHead = () => {
    const dom = container.querySelector<HTMLElement>('.cm-editor');
    return dom ? EditorView.findFromDOM(dom)?.state.selection.main.head : undefined;
  };
  const editorFocused = () => Boolean(document.activeElement?.closest('.cm-editor'));

  it('puts the cursor back on its record after Tree view, column kept, focus untouched', async () => {
    // Codex on #127: Tree view unmounts the editor and the new one opens at 0,
    // so the navigator named line 2 while the cursor sat on line 1.
    await open(BROKEN);
    const issue = [...container.querySelectorAll<HTMLButtonElement>('.rune-issues button')].find(
      (el) => el.textContent?.startsWith('2:7'),
    );
    if (!issue) throw new Error('no issue at 2:7');
    await click(issue);
    await settle(200);
    const atIssue = BROKEN.indexOf('2}');
    expect(editorHead()).toBe(atIssue);
    expect(where()).toBe('Line 2 of 5 · not a valid record');

    await click(button('Tree'));
    expect(container.querySelector('.cm-editor')).toBeNull();
    (document.activeElement as HTMLElement | null)?.blur();
    await click(button('Code'));
    await settle(200);
    // The same line: the same column, and the editor was not focused for it.
    expect(editorHead()).toBe(atIssue);
    expect(editorFocused()).toBe(false);
    expect(where()).toBe('Line 2 of 5 · not a valid record');
  });

  it('puts the cursor on the record picked in Tree view', async () => {
    await open(BROKEN);
    await click(button('Tree'));
    await goToLine('5');
    await click(button('Code'));
    await settle(200);
    expect(editorHead()).toBe(BROKEN.lastIndexOf('\n') + 1);
    expect(where()).toBe('Line 5 of 5');
    await click(button('Copy record'));
    expect(clipboard.copyText).toHaveBeenLastCalledWith('{"id": 5}');
  });

  it('follows a remounted editor after a reload, never the old line', async () => {
    // A rename moves to the new slug, which reloads the document and remounts
    // the editor at offset 0; the navigator must not stay on the old line.
    params.slug = SAVED.slug;
    wire.fetchRunestone.mockResolvedValue(SAVED);
    await render();
    await settle();
    await goToLine('3');
    await settle(200);
    expect(where()).toBe('Line 3 of 3');

    const title = container.querySelector<HTMLInputElement>('input.rune-title');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(title, 'Renamed Log');
      title?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const renamed = { ...SAVED, name: 'Renamed Log', slug: 'renamed-log-abc123' };
    wire.updateRunestone.mockResolvedValue(renamed);
    await click(button('Save'));
    expect(navigate).toHaveBeenCalledWith('/runestone/renamed-log-abc123', { replace: true });
    // The route change the real router makes: the page loads the new slug.
    wire.fetchRunestone.mockResolvedValue(renamed);
    params.slug = renamed.slug;
    await render();
    await settle(400);
    expect(editorHead()).toBe(0);
    expect(where()).toBe('Line 1 of 3');
    await click(button('Copy record'));
    expect(clipboard.copyText).toHaveBeenLastCalledWith(RECORDS.split('\n')[0]);
  });

  it('reports the remounted cursor after Tree view in strict JSON too', async () => {
    const doc = '{"a": {"b": 1}}';
    await open(doc, 'json');
    const dom = container.querySelector<HTMLElement>('.cm-editor');
    const editor = dom ? EditorView.findFromDOM(dom) : null;
    await act(async () => editor?.dispatch({ selection: { anchor: doc.indexOf('1') } }));
    await settle(200);
    const path = () => container.querySelector('.rune-status__path')?.textContent;
    expect(path()).toBe('a.b');
    await click(button('Tree'));
    await click(button('Code'));
    await settle(200);
    // The new editor is at 0, and the page says so instead of the old path.
    expect(editorHead()).toBe(0);
    expect(path()).toBe('$');
  });

  it('moves the cursor from the navigator without taking focus from it', async () => {
    // A second Enter or Space on Next must step again, not type into a record.
    await open(RECORDS);
    const next = button('Next line');
    next.focus();
    await click(next);
    await settle(200);
    expect(editorHead()).toBe(RECORDS.indexOf('\n') + 1);
    expect(where()).toBe('Line 2 of 3');
    expect(document.activeElement).toBe(next);
    expect(editorFocused()).toBe(false);
    expect((await exported()).text).toBe(RECORDS);
  });

  it('moves to a line as it is now, not as the last parse saw it', async () => {
    await open(RECORDS);
    const dom = container.querySelector<HTMLElement>('.cm-editor');
    const editor = dom ? EditorView.findFromDOM(dom) : null;
    // An edit on line 1, then Next before the 300 ms parse catches up.
    await act(async () => editor?.dispatch({ changes: { from: 1, insert: '"new": 0, ' } }));
    await click(button('Next line'));
    const live = editor?.state.doc.toString() ?? '';
    expect(editorHead()).toBe(live.indexOf('\n') + 1);
  });

  it('shows the current record in Tree view, even beside a broken line', async () => {
    await open(BROKEN);
    await click(button('Tree'));
    // Line 1 is valid, though line 2 is not.
    expect(container.querySelector('.rune-tree')).not.toBeNull();
    expect(container.querySelector('.rune-tree')?.textContent).toContain('id');
    await click(button('Next line'));
    expect(container.querySelector('.rune-tree')).toBeNull();
    expect(container.querySelector('.rune-body')?.textContent).toContain(
      'Line 2 is not a valid record — Expected ":" after the property name.',
    );
    await goToLine('5');
    expect(container.querySelector('.rune-tree__value')?.textContent).toContain('5');
  });

  it('copies one record exactly as written, and only a valid one', async () => {
    await open(RECORDS);
    await goToLine('2');
    await settle(200);
    await click(button('Copy record'));
    expect(clipboard.copyText).toHaveBeenLastCalledWith('{"id":2,"ratio":1.50}');

    await importFile('broken.jsonl', BROKEN);
    await goToLine('2');
    await settle(200);
    expect(button('Copy record').disabled).toBe(true);
  });

  it('copies every record as one JSON array, raw tokens kept, and leaves the buffer', async () => {
    await open(RECORDS);
    await click(button('Copy as JSON array'));
    expect(clipboard.copyText).toHaveBeenLastCalledWith(
      '[\n  {"id": 1, "big": 9007199254740993, "tags": ["a", "b"]},\n  {"id":2,"ratio":1.50},\n  "three"\n]',
    );
    expect(toast()).toContain('Copied 3 records as a JSON array');
    expect((await exported()).text).toBe(RECORDS);
  });

  it('formats, minifies and sorts record by record, line count and raw tokens kept', async () => {
    await open(RECORDS);
    await click(button('Format'));
    expect((await exported()).text).toBe(
      [
        '{"id": 1, "big": 9007199254740993, "tags": ["a", "b"]}',
        '{"id": 2, "ratio": 1.50}',
        '"three"',
      ].join('\n'),
    );
    await settle();
    await click(button('Minify'));
    expect((await exported()).text).toBe(
      ['{"id":1,"big":9007199254740993,"tags":["a","b"]}', '{"id":2,"ratio":1.50}', '"three"'].join(
        '\n',
      ),
    );
    await settle();
    await click(button('Sort keys'));
    expect((await exported()).text).toBe(
      [
        '{"big": 9007199254740993, "id": 1, "tags": ["a", "b"]}',
        '{"id": 2, "ratio": 1.50}',
        '"three"',
      ].join('\n'),
    );
  });

  it('keeps Unescape, Copy as JS and folding unavailable in JSONL, each with its reason', async () => {
    await open(RECORDS);
    for (const [label, reason] of [
      ['Unescape', /one per line/],
      ['Copy as JS', /one value per line/],
    ] as const) {
      const el = button(label);
      expect(el.disabled).toBe(false);
      expect(el.getAttribute('aria-disabled')).toBe('true');
      const described = document.getElementById(el.getAttribute('aria-describedby') ?? '');
      expect(described?.textContent).toMatch(reason);
      await click(el);
      expect(toast()).toMatch(reason);
    }
    expect(clipboard.copyText).not.toHaveBeenCalled();
    expect(button('Fold all').disabled).toBe(true);
    expect(button('Fold all').title).toMatch(/nothing to fold/);
    expect((await exported()).text).toBe(RECORDS);
    // Copy as JSON array is JSONL's own.
    await click(radio('json'));
    expect(maybeButton('Copy as JSON array')).toBeUndefined();
  });

  it('imports .jsonl as JSONL, one record included, and exports it as .jsonl', async () => {
    await render();
    await importFile('events.jsonl', '{"only": "record"}\n');
    expect(radio('jsonl').checked).toBe(true);
    expect(container.querySelector<HTMLInputElement>('input.rune-title')?.value).toBe('events');
    expect(await exported()).toEqual({
      text: '{"only": "record"}\n',
      name: 'events.jsonl',
      mime: 'application/jsonl',
    });
    // By media type too.
    await importFile('stream', '1\n2', 'application/jsonl');
    expect(radio('jsonl').checked).toBe(true);
  });

  it('refuses a .jsonl file that is not UTF-8, or has a bare CR', async () => {
    await render();
    await importFile('bad.jsonl', new Uint8Array([0x22, 0xff, 0x22]));
    expect(toast()).toContain('bad.jsonl was not imported: it is not valid UTF-8');
    await importFile('old-mac.jsonl', '1\r2\r');
    expect(toast()).toContain('old-mac.jsonl was not imported: line 1 has a lone carriage return');
    expect(button('Download').disabled).toBe(true);
  });

  it('imports a .jsonl file with a byte-order mark, and reports it', async () => {
    await render();
    await importFile('marked.jsonl', new Uint8Array([0xef, 0xbb, 0xbf, 0x31, 0x0a, 0x32]));
    expect(toast()).toContain('starts with a byte-order mark');
    expect(status()).toContain('1 invalid line in JSONL');
    expect(container.querySelector('.rune-issues')?.textContent).toContain(
      '1:1 A byte-order mark (U+FEFF) is not allowed in JSONL',
    );
    expect(button('Save to Pensieve').disabled).toBe(true);
  });

  it('opens a seed in JSONL and mirrors the format into the scratch draft', async () => {
    await open(RECORDS);
    expect(radio('jsonl').checked).toBe(true);
    await settle(600);
    expect(ownDraft()).toMatchObject({ title: 'Seeded', text: RECORDS, format: 'jsonl' });

    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    expect(radio('jsonl').checked).toBe(true);
    await settle();
    expect((await exported()).text).toBe(RECORDS);
  });

  it('loads a saved JSONL document in JSONL, and saves a format change alone', async () => {
    params.slug = SAVED.slug;
    wire.fetchRunestone.mockResolvedValue(SAVED);
    await render();
    expect(radio('jsonl').checked).toBe(true);
    expect(button('Saved')).toBeTruthy();

    await click(radio('json'));
    await settle();
    // Three records are not one JSON value: nothing to save in JSON.
    expect(button('Save').disabled).toBe(true);
    await click(radio('jsonl'));
    expect(button('Saved').disabled).toBe(true);

    wire.fetchRunestone.mockResolvedValue({ ...SAVED, content: '{"a": 1}', format: 'json' });
    params.slug = 'one-line-abc124';
    await render();
    await settle();
    await click(radio('jsonl'));
    await settle();
    wire.updateRunestone.mockResolvedValue({ ...SAVED, content: '{"a": 1}', format: 'jsonl' });
    await click(button('Save'));
    expect(wire.updateRunestone).toHaveBeenCalledWith('doc-1', {
      name: SAVED.name,
      format: 'jsonl',
    });
  });
});
