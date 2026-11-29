// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { JsonEditor, type EditorMode, type JsonEditorHandle } from './JsonEditor';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

/**
 * Runestone's format switch (PLAN-42, PLAN-44) changes the editor's language,
 * and nothing else: the same editor stays mounted with its text and undo history.
 */
describe('JsonEditor mode switch', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    // jsdom has no layout; CodeMirror measures text ranges after an edit.
    const empty = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
    Range.prototype.getClientRects = empty as unknown as () => DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('reconfigures in place, keeping the buffer and the undo history', async () => {
    const ref = createRef<JsonEditorHandle>();
    const onChange = vi.fn();
    const render = async (mode: EditorMode, value: string) => {
      await act(async () => {
        root.render(<JsonEditor ref={ref} value={value} mode={mode} onChange={onChange} />);
      });
    };

    await render('json', '{"a": 1}');
    const editor = container.querySelector('.cm-editor');
    await act(async () => ref.current?.replaceRange(1, 1, ' // note\n'));
    const edited = '{ // note\n"a": 1}';
    expect(onChange).toHaveBeenLastCalledWith(edited);

    await render('jsonc', edited);
    expect(container.querySelector('.cm-editor')).toBe(editor);
    expect(container.querySelector('.cm-content')?.textContent).toContain('// note');

    await act(async () => ref.current?.undo());
    expect(onChange).toHaveBeenLastCalledWith('{"a": 1}');

    // And back again: still the same editor.
    await render('json', '{"a": 1}');
    expect(container.querySelector('.cm-editor')).toBe(editor);
  });

  it('switches to JSONL and back keeping the buffer, selection, scroll and history (PLAN-44)', async () => {
    const ref = createRef<JsonEditorHandle>();
    const onChange = vi.fn();
    const onCursor = vi.fn();
    const render = async (mode: EditorMode, value: string) => {
      await act(async () => {
        root.render(
          <JsonEditor
            ref={ref}
            value={value}
            mode={mode}
            onChange={onChange}
            onCursor={onCursor}
          />,
        );
      });
    };
    const records = Array.from({ length: 40 }, (_, i) => `{"i": ${i}}`).join('\n');

    await render('json', records);
    const editor = container.querySelector('.cm-editor');
    await act(async () => ref.current?.replaceRange(0, 0, '{"first": true}\n'));
    const edited = `{"first": true}\n${records}`;
    expect(onChange).toHaveBeenLastCalledWith(edited);
    await act(async () => ref.current?.gotoOffset(edited.indexOf('"i": 7')));
    const scroller = ref.current?.scrollerElement();
    if (scroller) scroller.scrollTop = 120;
    onChange.mockClear();
    onCursor.mockClear();

    await render('jsonl', edited);
    expect(container.querySelector('.cm-editor')).toBe(editor);
    // A mode change is configuration only: no edit, no cursor move, no scroll.
    expect(onChange).not.toHaveBeenCalled();
    expect(onCursor).not.toHaveBeenCalled();
    expect(ref.current?.scrollerElement()?.scrollTop).toBe(120);

    await act(async () => ref.current?.undo());
    expect(onChange).toHaveBeenLastCalledWith(records);

    await render('jsonc', records);
    await render('json', records);
    expect(container.querySelector('.cm-editor')).toBe(editor);
  });
});
