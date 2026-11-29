import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import {
  Compartment,
  EditorState,
  Prec,
  StateEffect,
  StateField,
  type Extension,
  type Text,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as cmPlaceholder,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  indentWithTab,
  isolateHistory,
  redo,
  undo,
} from '@codemirror/commands';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  type CompletionContext,
} from '@codemirror/autocomplete';
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  foldAll,
  foldGutter,
  foldInside,
  foldKeymap,
  foldService,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
  syntaxTree,
  unfoldAll,
  type MatchResult,
  type StringStream,
} from '@codemirror/language';
import { json } from '@codemirror/lang-json';
import { jsonc as jsoncLang, jsoncLanguage } from '@shopify/lang-jsonc';
import { markdown as markdownLang } from '@codemirror/lang-markdown';
import { javascript } from '@codemirror/lang-javascript';
import { yaml as yamlLang } from '@codemirror/lang-yaml';
import {
  completeFromSchema,
  xml as xmlLang,
  xmlLanguage,
  type ElementSpec,
} from '@codemirror/lang-xml';
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import {
  getSearchQuery,
  openSearchPanel,
  search,
  searchKeymap,
  searchPanelOpen,
} from '@codemirror/search';
import { tags } from '@lezer/highlight';
import { validateJson } from '../json';
import { validateYaml } from '../yaml';
import { validateXml } from '../xml';

/**
 * Reusable CodeMirror 6 JSON editor (PLAN-07). Runestone mounts one; PLAN-08's
 * diff checker mounts two — hence core/ui, not a feature folder. All colors
 * come from theme tokens (--syn-* and friends), so a theme switch recolors the
 * open editor with no re-render.
 */

/**
 * A diff decoration to paint (Variant PLAN-08): `line` tints every line the
 * range touches, `char` marks the exact span for character-level emphasis.
 */
export interface DiffHighlight {
  from: number;
  to: number;
  kind: 'add' | 'remove' | 'change';
  level: 'line' | 'char';
}

/**
 * What the editor is editing. One prop rather than a set of booleans: the modes
 * are mutually exclusive by nature, and as booleans that was enforced only by a
 * doc comment and a nested ternary that grew a branch per language.
 *
 * - `json` (default) — Runestone/Variant: lint, fold, bracket pairing.
 * - `jsonc` — Runestone's JSONC documents and Variant's structured panes
 *   (PLAN-42): the same, over a grammar that knows comments and trailing commas.
 * - `jsonl` — Runestone's JSON Lines documents (PLAN-44): one strict JSON
 *   value per line, tinted, linted and bracket-matched one line at a time.
 * - `markdown` — Edda: syntax tinting only.
 * - `javascript` — Loki: tinting, folding, bracket pairing, no lint.
 * - `yaml` — Groot: tinting, folding, bracket pairing, YAML lint.
 * - `xml` — Atlas: tinting, tag folding, bracket pairing, well-formedness lint.
 * - `plain` — Variant's text panes: nothing, so typing costs nothing.
 */
export type EditorMode =
  'json' | 'jsonc' | 'jsonl' | 'markdown' | 'javascript' | 'plain' | 'yaml' | 'xml';

export interface JsonEditorProps {
  value: string;
  onChange?: (value: string) => void;
  /**
   * Fires on selection movement with the primary cursor's doc offset, and once
   * when the editor is created: a remounted editor starts at its own position
   * (offset 0), which the page's copy must not outlive.
   */
  onCursor?: (offset: number) => void;
  readOnly?: boolean;
  /** CSS height of the editor box (it scrolls internally). */
  height?: string;
  placeholder?: string;
  /** Diff decorations bound to the --diff-* theme tokens. */
  highlights?: DiffHighlight[];
  /** Which language the buffer holds; defaults to JSON. */
  mode?: EditorMode;
  /**
   * Fires when the in-editor find widget lands on a match (the matched text).
   * Variant uses it to reveal the same string in the opposite pane.
   */
  onSearchMatch?: (matchText: string) => void;
}

export interface JsonEditorHandle {
  foldAll(): void;
  unfoldAll(): void;
  /** Open the in-editor find panel (a discoverable button; ⌘/Ctrl-F also works). */
  openSearch(): void;
  /** Undo the last change (a discoverable button; ⌘/Ctrl-Z also works). */
  undo(): void;
  /** Redo the last undone change (⌘/Ctrl-Shift-Z / Ctrl-Y also work). */
  redo(): void;
  /**
   * Apply a pure selection edit (Edda's markdown toolbar/shortcuts): `next`
   * receives the current doc + selection and returns the replacement doc +
   * selection. The editor commits it as a minimal change so undo stays one step
   * and large documents don't re-flow the whole buffer.
   */
  applyEdit(next: (current: { doc: string; from: number; to: number }) => {
    doc: string;
    from: number;
    to: number;
  }): void;
  /**
   * Replace a source range (PLAN-23, Atlas's plist table). The table edits the
   * same buffer the code pane shows, and dispatching a real CodeMirror
   * transaction is what makes that work with no second source of truth: the
   * existing Undo/Redo control then covers table edits and typed edits alike,
   * through one history.
   *
   * Each call is its own undo step — a table edit is one action to the person
   * who made it, however many characters it moved.
   */
  replaceRange(from: number, to: number, insert: string): void;
  /** Move the cursor to a doc offset, scroll it into view, and focus. */
  gotoOffset(offset: number): void;
  /**
   * Move the cursor to a doc offset and scroll it into view, without focusing:
   * restoring a position is not a request to type, and a focused editor raises
   * a phone's keyboard.
   */
  placeCursor(offset: number): void;
  /** Scroll a doc offset into view without stealing focus (pane sync jumps). */
  revealOffset(offset: number): void;
  /** The editor's scrolling element — Variant scroll-locks two panes with it. */
  scrollerElement(): HTMLElement | null;
  focus(): void;
}

const setDiffHighlights = StateEffect.define<DiffHighlight[]>();

function buildDiffDecorations(doc: Text, highlights: DiffHighlight[]): DecorationSet {
  const ranges = [];
  const seenLines = new Map<string, Set<number>>();
  for (const h of highlights) {
    const from = Math.max(0, Math.min(h.from, doc.length));
    const to = Math.min(Math.max(h.to, from), doc.length);
    if (h.level === 'char') {
      if (to > from) {
        ranges.push(Decoration.mark({ class: `cm-diffchar-${h.kind}` }).range(from, to));
      }
      continue;
    }
    const painted = seenLines.get(h.kind) ?? new Set<number>();
    seenLines.set(h.kind, painted);
    let line = doc.lineAt(from);
    for (;;) {
      if (!painted.has(line.from)) {
        painted.add(line.from);
        ranges.push(Decoration.line({ class: `cm-diffline-${h.kind}` }).range(line.from));
      }
      if (line.to >= to || line.to >= doc.length) break;
      line = doc.lineAt(line.to + 1);
    }
  }
  return Decoration.set(ranges, true);
}

/** Diff decorations survive edits by mapping until the next compare replaces them. */
const diffHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setDiffHighlights)) deco = buildDiffDecorations(tr.state.doc, effect.value);
    }
    return deco;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** JSON token colors — every value is a theme token (coding rule: no hex here). */
const jsonHighlightSpecs = [
  { tag: tags.propertyName, color: 'var(--syn-key)' },
  { tag: tags.string, color: 'var(--syn-string)' },
  { tag: tags.number, color: 'var(--syn-number)' },
  { tag: tags.bool, color: 'var(--syn-bool)' },
  { tag: tags.null, color: 'var(--syn-null)' },
  { tag: tags.punctuation, color: 'var(--syn-punct)' },
  { tag: tags.bracket, color: 'var(--syn-punct)' },
  { tag: tags.separator, color: 'var(--syn-punct)' },
  { tag: tags.invalid, color: 'var(--danger)' },
];
const jsonHighlight = HighlightStyle.define(jsonHighlightSpecs);

/** JSONC (PLAN-42): JSON's colours, plus comments styled as Loki styles them. */
export const jsoncHighlight = HighlightStyle.define([
  ...jsonHighlightSpecs,
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: 'var(--syn-null)',
    fontStyle: 'italic',
  },
]);

/** Markdown token colors (Edda) — every value is a theme token, no hex here. */
const markdownHighlight = HighlightStyle.define([
  { tag: tags.heading, color: 'var(--syn-key)', fontWeight: '600' },
  { tag: tags.strong, fontWeight: '700', color: 'var(--text)' },
  { tag: tags.emphasis, fontStyle: 'italic', color: 'var(--text)' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: 'var(--syn-string)' },
  { tag: tags.url, color: 'var(--syn-string)', textDecoration: 'underline' },
  { tag: tags.monospace, color: 'var(--syn-number)' },
  { tag: tags.quote, color: 'var(--text-muted)', fontStyle: 'italic' },
  { tag: tags.list, color: 'var(--syn-punct)' },
  { tag: tags.processingInstruction, color: 'var(--syn-punct)' },
  { tag: tags.contentSeparator, color: 'var(--syn-punct)' },
]);

/** JavaScript token colors (Loki) — every value is a theme token, no hex here. */
const jsHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--syn-key)' },
  { tag: tags.controlKeyword, color: 'var(--syn-key)' },
  { tag: tags.definitionKeyword, color: 'var(--syn-key)' },
  { tag: tags.moduleKeyword, color: 'var(--syn-key)' },
  { tag: tags.operatorKeyword, color: 'var(--syn-key)' },
  { tag: tags.string, color: 'var(--syn-string)' },
  { tag: tags.special(tags.string), color: 'var(--syn-string)' },
  { tag: tags.regexp, color: 'var(--syn-number)' },
  { tag: tags.number, color: 'var(--syn-number)' },
  { tag: tags.bool, color: 'var(--syn-bool)' },
  { tag: tags.null, color: 'var(--syn-null)' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'var(--syn-null)', fontStyle: 'italic' },
  { tag: tags.propertyName, color: 'var(--syn-key)' },
  { tag: tags.function(tags.variableName), color: 'var(--syn-string)' },
  { tag: tags.variableName, color: 'var(--text)' },
  { tag: tags.typeName, color: 'var(--syn-bool)' },
  { tag: [tags.punctuation, tags.bracket, tags.separator, tags.operator], color: 'var(--syn-punct)' },
  { tag: tags.invalid, color: 'var(--danger)' },
]);

/**
 * YAML token colors (Groot) — every value is a theme token, no hex here.
 *
 * The lezer YAML grammar tags every unquoted scalar as `content`, so numbers
 * and booleans are deliberately not tinted apart from strings: the grammar has
 * no idea which is which, and guessing here would paint `no` as a boolean —
 * exactly the confusion this tool exists to warn about.
 */
const yamlHighlight = HighlightStyle.define([
  { tag: tags.definition(tags.propertyName), color: 'var(--syn-key)' },
  { tag: tags.string, color: 'var(--syn-string)' },
  { tag: tags.special(tags.string), color: 'var(--syn-string)' },
  { tag: tags.content, color: 'var(--text)' },
  // Anchors and aliases are the structural feature that surprises readers most,
  // so they get their own colour rather than the punctuation grey.
  { tag: tags.labelName, color: 'var(--syn-bool)' },
  { tag: tags.typeName, color: 'var(--syn-number)' },
  { tag: [tags.comment, tags.lineComment], color: 'var(--syn-null)', fontStyle: 'italic' },
  { tag: tags.keyword, color: 'var(--syn-key)' },
  { tag: tags.attributeValue, color: 'var(--syn-string)' },
  { tag: tags.meta, color: 'var(--syn-punct)' },
  {
    tag: [tags.separator, tags.punctuation, tags.squareBracket, tags.brace],
    color: 'var(--syn-punct)',
  },
  { tag: tags.invalid, color: 'var(--danger)' },
]);

const xmlHighlight = HighlightStyle.define([
  // Tag names carry the structure, so they read as keys do in JSON/YAML;
  // attribute names and their values are deliberately distinct, because in a
  // plist `version="1.0"` is metadata and the element name is the type.
  { tag: [tags.tagName, tags.standard(tags.tagName)], color: 'var(--syn-key)' },
  { tag: tags.attributeName, color: 'var(--syn-number)' },
  { tag: [tags.attributeValue, tags.string], color: 'var(--syn-string)' },
  { tag: tags.content, color: 'var(--text)' },
  { tag: tags.comment, color: 'var(--syn-null)', fontStyle: 'italic' },
  // The XML declaration, DOCTYPE and processing instructions: present, and not
  // the thing being read.
  { tag: [tags.meta, tags.processingInstruction, tags.documentMeta], color: 'var(--syn-punct)' },
  { tag: [tags.angleBracket, tags.punctuation, tags.definitionOperator], color: 'var(--syn-punct)' },
  { tag: tags.invalid, color: 'var(--danger)' },
]);

/** Shared editor chrome — Variant's text-mode merge panes reuse it. */
export const editorChrome = (height: string) =>
  EditorView.theme({
    '&': {
      height,
      backgroundColor: 'transparent',
      color: 'var(--text)',
      fontSize: 'var(--text-sm)',
    },
    '.cm-scroller': {
      fontFamily: 'var(--font-mono)',
      lineHeight: '1.55',
      overflow: 'auto',
    },
    '.cm-content': { caretColor: 'var(--accent)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-cursor': { borderLeftColor: 'var(--accent)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground':
      {
        background: 'var(--accent-soft)',
      },
    '.cm-activeLine': { backgroundColor: 'transparent' },
    '&.cm-focused .cm-activeLine': { backgroundColor: 'var(--accent-soft)' },
    '.cm-gutters': {
      backgroundColor: 'transparent',
      color: 'var(--text-muted)',
      border: 'none',
      borderRight: '1px solid var(--border)',
    },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text)' },
    '.cm-foldGutter .cm-gutterElement': { cursor: 'pointer' },
    '.cm-foldPlaceholder': {
      background: 'var(--accent-soft)',
      border: '1px solid var(--border)',
      color: 'var(--text-muted)',
    },
    '.cm-matchingBracket': { outline: '1px solid var(--accent)', background: 'transparent' },
    '.cm-lintRange-error': { textDecorationColor: 'var(--danger)' },
    '.cm-lint-marker-error': { color: 'var(--danger)' },
    // Diff decorations (Variant) + @codemirror/merge chunk classes — theme
    // tokens only, so a theme switch recolors an open compare instantly.
    '.cm-diffline-add': { backgroundColor: 'var(--diff-add-soft)' },
    '.cm-diffline-remove': { backgroundColor: 'var(--diff-remove-soft)' },
    '.cm-diffline-change': { backgroundColor: 'var(--diff-change-soft)' },
    '.cm-diffchar-add': {
      backgroundColor: 'var(--diff-add-soft)',
      boxShadow: 'inset 0 -2px 0 var(--diff-add)',
    },
    '.cm-diffchar-remove': {
      backgroundColor: 'var(--diff-remove-soft)',
      boxShadow: 'inset 0 -2px 0 var(--diff-remove)',
    },
    '.cm-diffchar-change': {
      backgroundColor: 'var(--diff-change-soft)',
      boxShadow: 'inset 0 -2px 0 var(--diff-change)',
    },
    '.cm-changedLine': { backgroundColor: 'var(--diff-change-soft)' },
    '.cm-changedText': {
      background: 'var(--diff-add-soft)',
      boxShadow: 'inset 0 -2px 0 var(--diff-add)',
    },
    '.cm-deletedChunk': { backgroundColor: 'var(--diff-remove-soft)' },
    '.cm-deletedChunk .cm-deletedText, .cm-deletedText': {
      background: 'transparent',
      textDecoration: 'line-through',
      textDecorationColor: 'var(--diff-remove)',
    },
    '.cm-insertedLine': { backgroundColor: 'var(--diff-add-soft)' },
    '.cm-tooltip': {
      background: 'var(--surface-2)',
      color: 'var(--text)',
      border: '1px solid var(--border)',
      borderRadius: 'var(--radius-sm)',
    },
    '.cm-panels': { background: 'var(--surface-2)', color: 'var(--text)' },
    // In-editor find widget — theme tokens so a theme switch recolors it live.
    // CM's inputs carry class .cm-textfield (no type=text attr), so target that.
    '.cm-panel.cm-search': {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '6px 8px',
      padding: '8px 10px',
      fontFamily: 'var(--font-mono)',
    },
    '.cm-panel.cm-search .cm-textfield': {
      background: 'var(--surface)',
      color: 'var(--text)',
      border: '1px solid var(--border)',
      borderRadius: 'var(--radius-sm)',
      padding: '4px 8px',
      fontFamily: 'var(--font-mono)',
      fontSize: 'var(--text-sm)',
    },
    '.cm-panel.cm-search .cm-textfield:focus': {
      outline: 'none',
      borderColor: 'var(--accent)',
      boxShadow: '0 0 0 2px var(--accent-soft)',
    },
    '.cm-panel.cm-search .cm-textfield::placeholder': { color: 'var(--text-muted)' },
    // "N of M" match counter injected by searchMatchCount.
    '.cm-panel.cm-search .cm-search-count': {
      color: 'var(--text-muted)',
      fontFamily: 'var(--font-mono)',
      fontSize: 'var(--text-xs)',
      alignSelf: 'center',
      whiteSpace: 'nowrap',
      marginRight: '2px',
    },
    '.cm-panel.cm-search .cm-button': {
      background: 'var(--surface)',
      backgroundImage: 'none',
      color: 'var(--text)',
      border: '1px solid var(--border)',
      borderRadius: 'var(--radius-sm)',
      padding: '3px 10px',
      fontSize: 'var(--text-sm)',
      cursor: 'pointer',
    },
    '.cm-panel.cm-search .cm-button:hover': {
      background: 'var(--surface-2)',
      borderColor: 'var(--accent)',
    },
    '.cm-panel.cm-search label': {
      color: 'var(--text-muted)',
      fontSize: 'var(--text-sm)',
      display: 'inline-flex',
      alignItems: 'center',
      gap: '4px',
    },
    '.cm-panel.cm-search input[type=checkbox]': { accentColor: 'var(--accent)' },
    '.cm-panel.cm-search [name=close]': {
      color: 'var(--text-muted)',
      background: 'transparent',
      border: 'none',
      cursor: 'pointer',
      fontSize: '18px',
      lineHeight: '1',
    },
    '.cm-panel.cm-search [name=close]:hover': { color: 'var(--text)' },
    '.cm-searchMatch': {
      backgroundColor: 'var(--accent-soft)',
      outline: '1px solid var(--accent)',
      borderRadius: '2px',
    },
    '.cm-searchMatch-selected': { backgroundColor: 'var(--accent)', color: 'var(--bg)' },
  });

/**
 * A "current of total" counter for the find panel (every consumer inherits it:
 * Runestone / Variant JSON+text / Loki / Edda). CM6's default search panel has
 * no match count, so this plugin injects a small label into the panel DOM and
 * keeps it in sync as the query, selection, or document changes.
 */
const MATCH_COUNT_CAP = 1000;

const searchMatchCount = ViewPlugin.fromClass(
  class {
    constructor(view: EditorView) {
      this.render(view);
    }

    update(update: ViewUpdate): void {
      // The query lives in editor state (setSearchQuery is a transaction), so a
      // doc edit, selection move, or any transaction can change the count.
      if (update.docChanged || update.selectionSet || update.transactions.length > 0) {
        this.render(update.view);
      }
    }

    render(view: EditorView): void {
      const panel = view.dom.querySelector('.cm-panel.cm-search');
      if (!panel) return;
      let label = panel.querySelector<HTMLElement>('.cm-search-count');
      if (!searchPanelOpen(view.state)) {
        label?.remove();
        return;
      }
      if (!label) {
        label = document.createElement('span');
        label.className = 'cm-search-count';
        const field = panel.querySelector('.cm-textfield');
        if (field) field.insertAdjacentElement('afterend', label);
        else panel.appendChild(label);
      }
      const query = getSearchQuery(view.state);
      if (!query.valid || query.search.length === 0) {
        label.textContent = '';
        return;
      }
      const sel = view.state.selection.main;
      let count = 0;
      let current = 0;
      let capped = false;
      try {
        const cursor = query.getCursor(view.state) as Iterator<{ from: number; to: number }>;
        for (let next = cursor.next(); !next.done; next = cursor.next()) {
          count += 1;
          if (next.value.from === sel.from && next.value.to === sel.to) current = count;
          if (count >= MATCH_COUNT_CAP) {
            capped = true;
            break;
          }
        }
      } catch {
        label.textContent = '';
        return;
      }
      const total = capped ? `${MATCH_COUNT_CAP}+` : String(count);
      label.textContent =
        count === 0 ? 'No results' : current > 0 ? `${current} of ${total}` : `${total} found`;
    }
  },
);

/**
 * Parameter-position nodes lang-javascript's `foldNodeProp` does not cover: it
 * folds `ObjectExpression` (a value) but not `ObjectPattern` (a destructuring
 * target), so the very common
 *
 *     function make({
 *       color, radius, elevation,
 *     }) {
 *
 * offered no fold arrow at all — the signature stayed expanded while the body
 * collapsed. `ParamList` covers the same shape without destructuring.
 *
 * `ArgList` is deliberately **excluded**. Call arguments overlap the callback
 * idiom `app.get('/x', function () {`, where the line already folds the
 * callback's `Block`; folding the argument list instead would silently change
 * long-standing behaviour for a case nobody asked about.
 */
const FOLDABLE_PARAM_NODES = new Set(['ObjectPattern', 'ArrayPattern', 'ParamList']);

/**
 * `foldService` is consulted before the grammar's own `foldNodeProp`, and a
 * `null` falls through to it — so this adds parameter folding without
 * disturbing any existing fold (blocks, objects, arrays, comments).
 */
const paramFolding = foldService.of((state, lineStart, lineEnd) => {
  const tree = syntaxTree(state);
  if (tree.length < lineEnd) return null;
  let found: { from: number; to: number } | null = null;
  tree.iterate({
    from: lineStart,
    to: lineEnd,
    enter(node) {
      // Only a construct that *opens* on this line gets this line's arrow;
      // otherwise the closing `}) {` line would steal the body's fold.
      if (node.from < lineStart || node.from > lineEnd) return;
      if (!FOLDABLE_PARAM_NODES.has(node.name)) return;
      const range = foldInside(node.node);
      if (!range) return;
      // Nothing to gain from folding something that already fits on one line.
      if (state.doc.lineAt(range.from).number === state.doc.lineAt(range.to).number) return;
      // Keep descending: the innermost match wins, so a destructured parameter
      // folds as `({…})` — braces kept as a cue — rather than the whole `(…)`.
      found = range;
    },
  });
  return found;
});

/**
 * JavaScript mode (Loki). Exported so the fold test can assert against the real
 * editor configuration rather than a hand-rolled copy of it.
 *
 * Folding comes from lang-javascript's `foldNodeProp`, which covers `Block`,
 * `ClassBody`, `SwitchBody`, `ObjectExpression`, `ArrayExpression` and
 * `BlockComment` — so one gutter folds function bodies, objects, arrays, nested
 * blocks and IIFEs alike. The ranges come from the syntax tree, not from
 * indentation, so a fold survives reformatting and nesting depth.
 */
export function javascriptModeExtensions(): Extension[] {
  return [
    foldGutter(),
    paramFolding,
    indentOnInput(),
    indentUnit.of('  '),
    bracketMatching(),
    closeBrackets(),
    javascript(),
    syntaxHighlighting(jsHighlight),
  ];
}

/** All strict-JSON errors as CM diagnostics; an empty doc is "empty", not broken. */
function jsonDiagnostics(view: EditorView): Diagnostic[] {
  const text = view.state.doc.toString();
  if (text.trim() === '') return [];
  return validateJson(text).map((issue) => ({
    from: Math.min(issue.offset, text.length),
    to: Math.min(issue.offset + issue.length, text.length),
    severity: 'error',
    message: issue.message,
  }));
}

/**
 * JSON mode (Runestone, Variant's structured panes). Exported alongside the
 * JavaScript one so a test can assert against the real configuration.
 */
export function jsonModeExtensions(): Extension[] {
  return [
    foldGutter(),
    indentOnInput(),
    indentUnit.of('  '),
    bracketMatching(),
    // Typing {[" inserts the closing pair; backspacing an empty pair removes
    // both (closeBracketsKeymap precedes defaultKeymap).
    closeBrackets(),
    json(),
    syntaxHighlighting(jsonHighlight),
    linter(jsonDiagnostics, { delay: 300 }),
    lintGutter(),
  ];
}

/** Every JSONC error as a CM diagnostic — comments and trailing commas are fine here. */
function jsoncDiagnostics(view: EditorView): Diagnostic[] {
  const text = view.state.doc.toString();
  if (text.trim() === '') return [];
  return validateJson(text, 'jsonc').map((issue) => ({
    from: Math.min(issue.offset, text.length),
    to: Math.min(issue.offset + issue.length, text.length),
    severity: 'error',
    message: issue.message,
  }));
}

/**
 * JSONC mode (PLAN-42). `@codemirror/lang-json`'s grammar marks every comment
 * and trailing comma as a syntax error (a `jsonc` dialect changes nothing), so
 * this mode uses `@shopify/lang-jsonc`, the same Lezer JSON grammar with both
 * as skipped/allowed syntax and the same Object/Array folding. The lint is
 * still `core/json` in JSONC mode, so the gutter and the page agree. Comment
 * tokens are declared so ⌘/Ctrl-/ toggles a line comment.
 */
export function jsoncModeExtensions(): Extension[] {
  return [
    foldGutter(),
    indentOnInput(),
    indentUnit.of('  '),
    bracketMatching(),
    closeBrackets(),
    jsoncLang(),
    jsoncLanguage.data.of({ commentTokens: { line: '//', block: { open: '/*', close: '*/' } } }),
    syntaxHighlighting(jsoncHighlight),
    linter(jsoncDiagnostics, { delay: 300 }),
    lintGutter(),
  ];
}

// A literal ends where JSON could end it: `truex` or `12abc` is not one.
const JSONL_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?![^\s,:\]}])/;
const JSONL_BOOL = /^(?:true|false)(?![^\s,:\]}])/;
const JSONL_NULL = /^null(?![^\s,:\]}])/;

/**
 * One JSON Lines token (PLAN-44). Stateless: every line starts from nothing,
 * which is the point — a record that never closes its `{` cannot reach into
 * the lines after it, as it does under a one-root JSON grammar. A string
 * followed by `:` is a key; whatever is not JSON is `invalid`, and the lint
 * says why. Correctness is the lint's job (`core/json`): this only paints.
 */
function jsonlToken(stream: StringStream): string | null {
  if (stream.eatSpace()) return null;
  const ch = stream.peek();
  if (ch === '"') {
    stream.next();
    let escaped = false;
    // An unterminated string runs to the end of its line, never past it.
    for (let next = stream.next(); next !== undefined; next = stream.next()) {
      if (escaped) escaped = false;
      else if (next === '\\') escaped = true;
      else if (next === '"') break;
    }
    return stream.match(/^\s*:/, false) ? 'propertyName' : 'string';
  }
  // Every bracket is the same token type: bracket matching compares token
  // types, so one type is what lets `{` see that a `[` inside it never closed.
  if (ch === '{' || ch === '}' || ch === '[' || ch === ']') {
    stream.next();
    return 'bracket';
  }
  if (ch === ',' || ch === ':') {
    stream.next();
    return 'separator';
  }
  if (stream.match(JSONL_NUMBER)) return 'number';
  if (stream.match(JSONL_BOOL)) return 'bool';
  if (stream.match(JSONL_NULL)) return 'null';
  if (!stream.match(/^[^\s"{}[\],:]+/)) stream.next();
  return 'invalid';
}

/**
 * The JSON Lines language. Not `@codemirror/lang-json` or `@shopify/lang-jsonc`:
 * both grammars have one root, so they parse every record after the first
 * through error recovery, fold an unclosed record's following lines into it,
 * and (JSONC) accept comments and trailing commas a record may not have — the
 * spike that chose this is pinned in `jsonl-mode.test.ts`. A line tokenizer
 * needs no second JSON parser. Past 10,000 characters on one line CodeMirror's
 * stream parser stops tinting the rest of that line; the lint still checks it.
 */
const jsonlLanguage = StreamLanguage.define<Record<string, never>>({
  name: 'jsonl',
  startState: () => ({}),
  token: jsonlToken,
  languageData: { closeBrackets: { brackets: ['[', '{', '"'] } },
});

/** Every invalid JSONL line as a CM diagnostic, the first problem on it. */
function jsonlDiagnostics(view: EditorView): Diagnostic[] {
  const text = view.state.doc.toString();
  if (text.trim() === '') return [];
  return validateJson(text, 'jsonl').map((issue) => ({
    from: Math.min(issue.offset, text.length),
    to: Math.min(issue.offset + issue.length, text.length),
    severity: 'error',
    message: issue.message,
  }));
}

const matchingBracket = Decoration.mark({ class: 'cm-matchingBracket' });
const nonmatchingBracket = Decoration.mark({ class: 'cm-nonmatchingBracket' });

/**
 * A bracket's match must be on its own line: a record never continues on the
 * next, so a "match" found there is a bracket this line never closed.
 */
function renderLineMatch(match: MatchResult, state: EditorState) {
  const sameLine =
    match.end !== undefined &&
    state.doc.lineAt(match.end.from).number === state.doc.lineAt(match.start.from).number;
  const mark = match.matched && sameLine ? matchingBracket : nonmatchingBracket;
  return [
    mark.range(match.start.from, match.start.to),
    ...(match.end && sameLine ? [mark.range(match.end.from, match.end.to)] : []),
  ];
}

/**
 * JSONL mode (PLAN-44). Exported alongside the others so a test can assert
 * against the real configuration. No fold gutter: a record is one line, so
 * there is nothing to fold.
 */
export function jsonlModeExtensions(): Extension[] {
  return [
    bracketMatching({ renderMatch: renderLineMatch }),
    closeBrackets(),
    jsonlLanguage,
    syntaxHighlighting(jsonHighlight),
    linter(jsonlDiagnostics, { delay: 300 }),
    lintGutter(),
  ];
}

/** Markdown mode (Edda) — syntax tinting only, no lint/fold/bracket pairing. */
function markdownModeExtensions(): Extension[] {
  return [markdownLang(), syntaxHighlighting(markdownHighlight)];
}

/** Every blocking YAML problem as a CM diagnostic; an empty doc is not broken. */
function yamlDiagnostics(view: EditorView): Diagnostic[] {
  const text = view.state.doc.toString();
  if (text.trim() === '') return [];
  return validateYaml(text).map((issue) => ({
    from: Math.min(issue.offset, text.length),
    to: Math.min(issue.offset + issue.length, text.length),
    severity: 'error',
    message: issue.message,
  }));
}

/**
 * YAML mode (Groot). Exported so the fold test can assert against the real
 * editor configuration rather than a hand-rolled copy of it.
 *
 * Folding needs **no custom `foldService`**: lang-yaml's own `foldNodeProp`
 * covers `Pair` and `Item` (block mappings and sequence entries, folded from the
 * end of their first line), `BlockLiteral` (`|` and `>` blocks) and
 * `FlowMapping`/`FlowSequence`. This is written down because Loki needed one —
 * lang-javascript has a real `ObjectPattern` gap — and the next person should
 * not build a speculative YAML equivalent for a gap that is not there.
 *
 * A tab character in YAML indentation is a **hard syntax error**, which makes
 * the editor's own Tab key the easiest way to write a file that cannot be
 * parsed. Two extensions close that, and both are needed:
 *
 * - `indentUnit.of('  ')` is what every indent command inserts.
 * - the `Tab` binding, at high precedence, because `defaultKeymap` binds Tab to
 *   CM's `insertTab`, and on an empty selection that inserts a literal `\t`
 *   regardless of `indentUnit` — the trailing `indentWithTab` never gets a look
 *   in. (A test drives the real keymap and asserts the document stays tab-free;
 *   without this binding it inserted one.) JSON and JavaScript keep the stock
 *   behaviour, where a tab is legal whitespace.
 */
export function yamlModeExtensions(): Extension[] {
  return [
    Prec.high(keymap.of([{ key: 'Tab', run: indentMore, shift: indentLess }])),
    foldGutter(),
    indentOnInput(),
    indentUnit.of('  '),
    bracketMatching(),
    // Flow style (`{a: 1}`, `[1, 2]`) is real YAML, so pairing helps there and
    // costs nothing in block style, which has no brackets to pair.
    closeBrackets(),
    yamlLang(),
    syntaxHighlighting(yamlHighlight),
    linter(yamlDiagnostics, { delay: 300 }),
    lintGutter(),
  ];
}

/** Well-formedness as a CM diagnostic; an empty doc is "empty", not broken. */
function xmlDiagnostics(view: EditorView): Diagnostic[] {
  const text = view.state.doc.toString();
  if (text.trim() === '') return [];
  return validateXml(text).map((issue) => ({
    from: Math.min(issue.offset, text.length),
    to: Math.min(issue.offset + issue.length, text.length),
    severity: 'error',
    message: issue.message,
  }));
}

/**
 * The plist vocabulary, as an XML schema for completion.
 *
 * Deliberately **flat**, though `ElementSpec` offers a `children` field and
 * Apple's DTD would fill it in exactly. Measured against the real extension
 * list: at the moment you are actually typing, the tag is incomplete, which
 * breaks `completeFromSchema`'s walk up to the parent element — so the scoping
 * never applied, and listing `dict` and `array` both as top-level elements and
 * as children of `<plist>` put each of them in the menu **twice**. A flat list
 * offers every element once, which is what the menu should show.
 */
const PLIST_SCHEMA: readonly ElementSpec[] = [
  { name: 'plist', top: true, attributes: [{ name: 'version', values: ['1.0'] }] },
  { name: 'dict' },
  { name: 'array' },
  { name: 'key' },
  { name: 'string' },
  { name: 'integer' },
  { name: 'real' },
  { name: 'date' },
  { name: 'data' },
  { name: 'true' },
  { name: 'false' },
];

const completePlist = completeFromSchema(PLIST_SCHEMA, []);

/** Enough of the head to see the root element without reading a 2 MB buffer. */
const PLIST_SNIFF_CHARS = 4096;

/**
 * Completion is offered **only for property lists**, which is the same line the
 * rest of Atlas draws: this editor knows Apple's vocabulary and knows nothing
 * about anyone's own schema, so proposing `<dict>` inside someone's
 * `<config>` would be inventing a document shape for them. Non-plist XML keeps
 * auto-close and folding and gets no menu.
 */
const plistCompletion = xmlLanguage.data.of({
  autocomplete: (context: CompletionContext) => {
    const head = context.state.doc.sliceString(
      0,
      Math.min(PLIST_SNIFF_CHARS, context.state.doc.length),
    );
    return /<plist[\s>]/.test(head) ? completePlist(context) : null;
  },
});

/**
 * XML mode (Atlas). Exported alongside the other four so a test can assert
 * against the real configuration rather than a hand-rolled copy.
 *
 * Folding needs **no custom `foldService`**: lang-xml's own `foldNodeProp`
 * folds an `Element` from the end of its start tag, which is exactly the
 * behaviour a nested `<dict>` wants. Written down for the same reason the YAML
 * one is — Loki needed a custom one for a real lang-javascript gap, and the
 * next reader should not build a speculative XML equivalent for a gap that is
 * not there.
 *
 * `@codemirror/lang-xml`'s upstream repository was archived in April 2026. It
 * is still published and functionally complete — XML's grammar does not move —
 * but there is nowhere to file a bug, which is worth knowing before leaning on
 * it for anything beyond highlighting and folding.
 */
export function xmlModeExtensions(): Extension[] {
  return [
    foldGutter(),
    indentOnInput(),
    // Apple writes plists with tabs, but a fresh document has to pick
    // something; `detectIndentUnit` is what follows the document for the
    // table's own edits, and this only affects what the Tab key inserts.
    indentUnit.of('  '),
    bracketMatching(),
    closeBrackets(),
    // `xml()` brings `autoCloseTags` with it by default: typing the `>` of
    // `<dict>` inserts `</dict>` and leaves the cursor between the two.
    xmlLang(),
    plistCompletion,
    autocompletion(),
    syntaxHighlighting(xmlHighlight),
    linter(xmlDiagnostics, { delay: 300 }),
    lintGutter(),
  ];
}

function modeExtensionsFor(mode: EditorMode): Extension[] {
  switch (mode) {
    case 'markdown':
      return markdownModeExtensions();
    case 'javascript':
      return javascriptModeExtensions();
    case 'yaml':
      return yamlModeExtensions();
    case 'xml':
      return xmlModeExtensions();
    // Variant's text panes: no language, no analysis — typing costs nothing.
    case 'plain':
      return [];
    case 'json':
      return jsonModeExtensions();
    case 'jsonc':
      return jsoncModeExtensions();
    case 'jsonl':
      return jsonlModeExtensions();
  }
}

/**
 * Everything that depends on the mode: the language, and the bracket and fold
 * keys, which bind ahead of the default keymap (closeBrackets' Backspace must
 * win over the plain delete). Bracket auto-close and folding apply to JSON,
 * JSONC, JS, YAML and XML, auto-close to JSONL (one line, nothing to fold);
 * markdown and plain get neither.
 */
function modeConfigFor(mode: EditorMode): Extension[] {
  const structured =
    mode === 'json' ||
    mode === 'jsonc' ||
    mode === 'jsonl' ||
    mode === 'javascript' ||
    mode === 'yaml' ||
    mode === 'xml';
  return [
    ...modeExtensionsFor(mode),
    ...(structured ? [keymap.of([...closeBracketsKeymap, ...foldKeymap])] : []),
  ];
}

export const JsonEditor = forwardRef<JsonEditorHandle, JsonEditorProps>(function JsonEditor(
  {
    value,
    onChange,
    onCursor,
    readOnly = false,
    height = '60vh',
    placeholder,
    highlights,
    mode = 'json',
    onSearchMatch,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  // Callbacks live in refs so the view survives parent re-renders untouched.
  const onChangeRef = useRef(onChange);
  const onCursorRef = useRef(onCursor);
  const onSearchMatchRef = useRef(onSearchMatch);
  const highlightsRef = useRef(highlights);
  onChangeRef.current = onChange;
  onCursorRef.current = onCursor;
  onSearchMatchRef.current = onSearchMatch;

  // The language lives in a compartment (PLAN-42): Runestone switches a
  // document between JSON, JSONC and JSONL, and that must reconfigure the open editor
  // in place — keeping its text, undo history, selection and scroll — rather
  // than rebuild it the way a structural prop change does.
  const modeCompartment = useRef(new Compartment());
  const appliedMode = useRef(mode);

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    appliedMode.current = mode;
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        history(),
        drawSelection(),
        highlightActiveLine(),
        EditorView.lineWrapping,
        modeCompartment.current.of(modeConfigFor(mode)),
        diffHighlightField,
        // In-editor find for every consumer (Runestone / Variant / Edda). The
        // browser's own find can't reach text in a large scrolled buffer; this
        // can. Works in every mode alike. The count plugin adds "N of M".
        search({ top: true }),
        searchMatchCount,
        keymap.of([...searchKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
        ...(placeholder ? [cmPlaceholder(placeholder)] : []),
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        editorChrome(height),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current?.(update.state.doc.toString());
          }
          const head = update.state.selection.main.head;
          if (update.docChanged || head !== update.startState.selection.main.head) {
            onCursorRef.current?.(head);
          }
          // A find navigation moves the selection onto the match. When the
          // panel is open and the selection equals the query, report the
          // matched text (Variant reveals it in the opposite pane).
          if (onSearchMatchRef.current && (update.selectionSet || update.docChanged)) {
            const sel = update.state.selection.main;
            if (!sel.empty && searchPanelOpen(update.state)) {
              const query = getSearchQuery(update.state);
              if (query.valid) {
                const selected = update.state.sliceDoc(sel.from, sel.to);
                const isMatch = query.regexp
                  ? true
                  : query.caseSensitive
                    ? selected === query.search
                    : selected.toLowerCase() === query.search.toLowerCase();
                if (isMatch) onSearchMatchRef.current(selected);
              }
            }
          }
        }),
      ],
    });
    const view = new EditorView({ state, parent });
    viewRef.current = view;
    // A page keeps the cursor it was last told about. A remount (Tree → Code,
    // a reload after a save or rename) starts this editor at offset 0, so say
    // so, or the page goes on navigating and copying from the old position.
    onCursorRef.current?.(view.state.selection.main.head);
    if (highlightsRef.current && highlightsRef.current.length > 0) {
      view.dispatch({ effects: setDiffHighlights.of(highlightsRef.current) });
    }
    return () => {
      viewRef.current = null;
      view.destroy();
    };
    // The view is created once per structural prop change; `value` flows
    // through the sync effect below instead of re-creating the editor, and
    // `mode` through the compartment effect below.
  }, [readOnly, height, placeholder]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || appliedMode.current === mode) return;
    appliedMode.current = mode;
    view.dispatch({ effects: modeCompartment.current.reconfigure(modeConfigFor(mode)) });
  }, [mode]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    highlightsRef.current = highlights;
    viewRef.current?.dispatch({ effects: setDiffHighlights.of(highlights ?? []) });
  }, [highlights]);

  useImperativeHandle(ref, () => ({
    foldAll() {
      const view = viewRef.current;
      if (view) foldAll(view);
    },
    unfoldAll() {
      const view = viewRef.current;
      if (view) unfoldAll(view);
    },
    openSearch() {
      const view = viewRef.current;
      if (!view) return;
      openSearchPanel(view);
      view.focus();
    },
    undo() {
      const view = viewRef.current;
      if (!view) return;
      undo(view);
      view.focus();
    },
    redo() {
      const view = viewRef.current;
      if (!view) return;
      redo(view);
      view.focus();
    },
    applyEdit(next) {
      const view = viewRef.current;
      if (!view) return;
      const doc = view.state.doc.toString();
      const sel = view.state.selection.main;
      const result = next({ doc, from: sel.from, to: sel.to });
      // Minimal change: shrink to the differing middle so undo is one step and
      // a huge document isn't wholesale-replaced on a single toolbar click.
      let start = 0;
      const maxStart = Math.min(doc.length, result.doc.length);
      while (start < maxStart && doc[start] === result.doc[start]) start += 1;
      let endOld = doc.length;
      let endNew = result.doc.length;
      while (endOld > start && endNew > start && doc[endOld - 1] === result.doc[endNew - 1]) {
        endOld -= 1;
        endNew -= 1;
      }
      view.dispatch({
        changes: { from: start, to: endOld, insert: result.doc.slice(start, endNew) },
        selection: { anchor: result.from, head: result.to },
        scrollIntoView: true,
        // Isolate each programmatic edit as its own undo group, so a transform
        // never merges with the typing before it — one transform, one ⌘Z.
        annotations: isolateHistory.of('full'),
      });
      view.focus();
    },
    replaceRange(from: number, to: number, insert: string) {
      const view = viewRef.current;
      if (!view) return;
      const length = view.state.doc.length;
      // Clamped because the offsets come from an analysis of a *previous*
      // buffer: a keystroke landing between the parse and the click would
      // otherwise throw out of CodeMirror rather than simply miss.
      const start = Math.max(0, Math.min(from, length));
      const end = Math.max(start, Math.min(to, length));
      view.dispatch({
        changes: { from: start, to: end, insert },
        // Isolated so a table edit never merges into the typing before it —
        // one edit, one undo.
        annotations: isolateHistory.of('full'),
      });
    },
    gotoOffset(offset: number) {
      const view = viewRef.current;
      if (!view) return;
      const at = Math.min(offset, view.state.doc.length);
      view.dispatch({
        selection: { anchor: at },
        scrollIntoView: true,
      });
      view.focus();
    },
    placeCursor(offset: number) {
      const view = viewRef.current;
      if (!view) return;
      const at = Math.min(offset, view.state.doc.length);
      view.dispatch({ selection: { anchor: at }, scrollIntoView: true });
    },
    revealOffset(offset: number) {
      const view = viewRef.current;
      if (!view) return;
      const at = Math.min(offset, view.state.doc.length);
      view.dispatch({ effects: EditorView.scrollIntoView(at, { y: 'center' }) });
    },
    scrollerElement() {
      return viewRef.current?.scrollDOM ?? null;
    },
    focus() {
      viewRef.current?.focus();
    },
  }));

  return <div className="json-editor" ref={containerRef} />;
});
