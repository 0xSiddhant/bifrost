// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { ensureSyntaxTree, matchBrackets } from '@codemirror/language';
import { diagnosticCount, forEachDiagnostic, forceLinting } from '@codemirror/lint';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { jsonModeExtensions, jsoncModeExtensions, jsonlModeExtensions } from './JsonEditor';

/**
 * Runestone's JSONL mode (PLAN-44) against the real extension list. The first
 * block is the spike the plan asked for, kept as tests: it pins why the
 * installed one-root grammars could not be used, so a future grammar that
 * fixes this shows up here.
 */

const VALID = [
  '{"id": 1, "tags": ["a", "b"], "note": "has { and ] inside"}',
  '[1, 2.5, -3e2]',
  '"a bare string"',
  '42',
  'true',
  'null',
  '{"text": "one\\ntwo"}',
].join('\n');

const stateFor = (doc: string, extensions: Extension[] = jsonlModeExtensions()) =>
  EditorState.create({ doc, extensions });

/** Error nodes in the fully parsed syntax tree. */
function syntaxErrors(state: EditorState): number[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  const errors: number[] = [];
  tree?.iterate({
    enter(node) {
      if (node.type.isError) errors.push(node.from);
    },
  });
  return errors;
}

/** What each part of the text is tinted as, by tag rather than by theme. */
const byTag = tagHighlighter([
  { tag: tags.propertyName, class: 'key' },
  { tag: tags.string, class: 'string' },
  { tag: tags.number, class: 'number' },
  { tag: tags.bool, class: 'bool' },
  { tag: tags.null, class: 'null' },
  { tag: tags.bracket, class: 'bracket' },
  { tag: tags.separator, class: 'separator' },
  { tag: tags.invalid, class: 'invalid' },
]);

function tintAt(state: EditorState, offset: number): string {
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  let found = '';
  if (!tree) return found;
  highlightTree(tree, byTag, (from, to, classes) => {
    if (offset >= from && offset < to) found = classes;
  });
  return found;
}

async function diagnostics(doc: string): Promise<Array<{ from: number; message: string }>> {
  const view = new EditorView({ state: stateFor(doc), parent: document.body });
  forceLinting(view);
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  const found: Array<{ from: number; message: string }> = [];
  forEachDiagnostic(view.state, (diagnostic) => {
    found.push({ from: diagnostic.from, message: diagnostic.message });
  });
  expect(found).toHaveLength(diagnosticCount(view.state));
  view.destroy();
  return found;
}

describe('the spike: the installed grammars have one root', () => {
  for (const [name, extensions] of [
    ['@codemirror/lang-json', jsonModeExtensions],
    ['@shopify/lang-jsonc', jsoncModeExtensions],
  ] as const) {
    it(`${name} parses every record after the first as an error`, () => {
      const errors = syntaxErrors(stateFor('{"a": 1}\n{"b": 2}\n[3]', extensions()));
      expect(errors.length).toBeGreaterThanOrEqual(2);
    });

    it(`${name} folds the lines after an unclosed record into it`, () => {
      const doc = '{"a": [1, 2\n{"b": "x"}\n{"c": 3}';
      const state = stateFor(doc, extensions());
      const tree = ensureSyntaxTree(state, doc.length, 5000);
      const roots: string[] = [];
      for (let node = tree?.topNode.firstChild; node; node = node.nextSibling) {
        roots.push(node.name);
      }
      // One Object for three lines: the records after it are read as its members.
      expect(roots).toEqual(['Object']);
    });
  }

  it('@shopify/lang-jsonc accepts the comments and trailing commas a record may not have', () => {
    expect(syntaxErrors(stateFor('{"a": 1} // c\n', jsoncModeExtensions()))).toEqual([]);
  });
});

describe('JSONL editor mode', () => {
  beforeEach(() => {
    const empty = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
    Range.prototype.getClientRects = empty as unknown as () => DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('lints valid multi-record JSONL clean', async () => {
    expect(await diagnostics(VALID)).toEqual([]);
    expect(await diagnostics('{"a": 1}\r\n{"b": 2}\r\n')).toEqual([]);
    // An empty buffer is "empty", not broken.
    expect(await diagnostics('')).toEqual([]);
  });

  it('lints a bad line between valid ones, on that line only', async () => {
    const doc = '{"ok": 1}\n{"a" 1}\n{"ok": 2}\n\n{"ok": 3}';
    const found = await diagnostics(doc);
    expect(found.map((diagnostic) => diagnostic.from)).toEqual([
      doc.indexOf('1}\n{"ok": 2'),
      doc.indexOf('\n\n') + 1,
    ]);
    expect(found[0]?.message).toBe('Expected ":" after the property name');
    expect(found[1]?.message).toMatch(/^Blank line/);
  });

  it('lints JSONC-only syntax, and tints it as not JSON', async () => {
    const doc = '{"a": 1} // note\n{"b": 2,}';
    const found = await diagnostics(doc);
    expect(found.map((diagnostic) => diagnostic.from)).toEqual([
      doc.indexOf('//'),
      doc.indexOf('}', doc.indexOf('"b"')),
    ]);
    expect(tintAt(stateFor(doc), doc.indexOf('//'))).toBe('invalid');
  });

  it('tints keys, values and look-alikes inside strings', () => {
    const state = stateFor(VALID);
    expect(tintAt(state, VALID.indexOf('"id"'))).toBe('key');
    expect(tintAt(state, VALID.indexOf('"a"'))).toBe('string');
    expect(tintAt(state, VALID.indexOf('{ and ]'))).toBe('string');
    expect(tintAt(state, VALID.indexOf('2.5'))).toBe('number');
    expect(tintAt(state, VALID.indexOf('-3e2'))).toBe('number');
    expect(tintAt(state, VALID.indexOf('true'))).toBe('bool');
    expect(tintAt(state, VALID.indexOf('null'))).toBe('null');
    expect(tintAt(state, VALID.indexOf('42'))).toBe('number');
    expect(tintAt(state, VALID.indexOf('\\n'))).toBe('string');
    expect(tintAt(state, VALID.indexOf(':'))).toBe('separator');
    expect(tintAt(state, 0)).toBe('bracket');
    // Not JSON: never tinted as a literal.
    expect(tintAt(stateFor('truex'), 0)).toBe('invalid');
    expect(syntaxErrors(state)).toEqual([]);
  });

  it('keeps an unterminated string on its own line', () => {
    const doc = '{"a": "open\n{"b": 2}';
    const state = stateFor(doc);
    expect(tintAt(state, doc.indexOf('"b"'))).toBe('key');
    expect(tintAt(state, doc.indexOf('2}'))).toBe('number');
  });

  it('matches brackets past brackets inside strings', () => {
    const line = VALID.split('\n')[0] ?? '';
    const state = stateFor(VALID);
    const brace = matchBrackets(state, 0, 1);
    expect(brace?.matched).toBe(true);
    expect(brace?.end?.from).toBe(line.length - 1);
    const bracket = matchBrackets(state, line.indexOf('['), 1);
    expect(bracket?.end?.from).toBe(line.indexOf(']'));
  });

  /** The bracket decorations the editor paints with the cursor at `offset`. */
  function paintedBrackets(
    doc: string,
    offset: number,
  ): { matching: number[]; nonmatching: number[] } {
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.cursor(offset),
        extensions: jsonlModeExtensions(),
      }),
      parent: document.body,
    });
    const at = (selector: string) =>
      [...view.contentDOM.querySelectorAll(selector)].map((node) => view.posAtDOM(node));
    const result = {
      matching: at('.cm-matchingBracket'),
      nonmatching: at('.cm-nonmatchingBracket'),
    };
    view.destroy();
    return result;
  }

  it('paints a match on the same line', () => {
    const doc = '{"a": [1]}\n{"b": 2}';
    expect(paintedBrackets(doc, 0)).toEqual({ matching: [0, 9], nonmatching: [] });
  });

  it('never matches a bracket to one on another line', () => {
    // Line 1 never closes its `{`; line 2's `}` is not its match.
    const doc = '{"a": 1\n}';
    expect(matchBrackets(stateFor(doc), 0, 1)?.end?.from).toBe(doc.length - 1);
    expect(paintedBrackets(doc, 0)).toEqual({ matching: [], nonmatching: [0] });
  });

  it('marks a bracket closed by the wrong kind', () => {
    const doc = '{"a": [1}';
    const painted = paintedBrackets(doc, doc.indexOf('['));
    expect(painted.matching).toEqual([]);
    expect(painted.nonmatching).toEqual([doc.indexOf('['), doc.indexOf('}')]);
  });
});
