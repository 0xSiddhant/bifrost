import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type DragEvent,
} from 'react';
import { hubNavigate, showBridgeClosed } from '../../core/bridge';
import { useNavigate, useParams } from 'react-router-dom';
import { copyText } from '../../core/copy';
import { formatBytes } from '../../core/format';
import {
  FORMAT_FILE,
  JSONC_PROMOTED_NOTICE,
  JSON_FORMATS,
  asJsonFormat,
  declaredFormat,
  decodeJsonlFile,
  formatJson,
  formatJsonl,
  isValidJsonl,
  jsonStats,
  jsonlLineAt,
  jsonlLineStart,
  jsonlToJsonArray,
  minifyJson,
  minifyJsonl,
  parseJsonValue,
  parseJsonl,
  pathAt,
  recordText,
  resolveImportFormat,
  sortJsonKeys,
  toStrictJson,
  unescapeEmbedded,
  validateJson,
  type JsonFormat,
  type JsonIssue,
} from '../../core/json';
import { log } from '../../core/log';
import { jsonToJs } from '../../core/js';
import { relicTitle } from '../../core/relicNames';
import { useDocumentDrafts } from '../../core/documentDrafts';
import { legacyTextParse, type TextDraft } from '../../core/drafts/documents';
import { takeRunestoneSeed } from '../../core/runestoneSeed';
import { putBrotliSeed } from '../../core/brotliSeed';
import { ApiError, HubUnavailableError, isHubClosed } from '../../core/api';
import { usePanelFont } from '../../core/panelFont';
import { fileNameFor, saveText } from '../../core/saveBlob';
import { Button } from '../../core/ui/Button';
import { Card } from '../../core/ui/Card';
import { PanelFontControl, UndoRedoControl } from '../../core/ui/PanelControls';
import { JsonEditor, type JsonEditorHandle } from '../../core/ui/JsonEditor';
import { Toast } from '../../core/ui/Toast';
import { DraftNotices } from '../../core/ui/DraftNotices';
import { AlertIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon } from '../../core/ui/icons';
import {
  fetchRunestone,
  RUNESTONE_CONFIG,
  saveRunestone,
  updateRunestone,
} from '../../core/runestone';
import { TreeView } from '../../core/ui/TreeView';
import { ImportFromUrl } from '../../core/ui/ImportFromUrl';
import { useImportFromUrl } from '../../core/ui/useImportFromUrl';
import { EDITOR_FILES } from '../../core/github/editors';
import { importRulesFor } from '../../core/github/import';
import { RecordNavigator } from './RecordNavigator';
import './runestone.css';

const EDITOR_PLACEHOLDER = 'Paste, type, or drop a .json, .jsonc or .jsonl file to carve it…';

/**
 * Why Unescape is off outside strict JSON: in JSONC it rebuilds the text and
 * would lose the comments; in JSONL there is no one document to unwrap.
 */
const UNESCAPE_REASON: Partial<Record<JsonFormat, string>> = {
  jsonc: 'Unescape works on strict JSON only: it rebuilds the document and would drop its comments',
  jsonl:
    'Unescape works on one JSON document, and JSONL holds one per line: ' +
    'copy a record and unescape it as JSON',
};

/** Why Copy as JS is off in JSONL: a JS literal is one value, and JSONL has many. */
const COPY_AS_JS_JSONL_REASON =
  'Copy as JS makes one object literal, and JSONL holds one value per line: ' +
  'use Copy as JSON array, or copy a record';

/** Why the fold buttons are off in JSONL. */
const FOLD_JSONL_REASON = 'Each JSONL record is one line: there is nothing to fold';

/** The picker offers what a drop and a URL import accept: one list (`FORMAT_FILE`). */
const PICKER_ACCEPT = [
  ...JSON_FORMATS.map((option) => FORMAT_FILE[option].extension),
  ...JSON_FORMATS.map((option) => FORMAT_FILE[option].mimeType),
].join(',');

/** The pre-PLAN-43 single-slot draft, offered once if it holds anything. */
const LEGACY_DRAFT = legacyTextParse((text) => text.trim() === '');
const worthOffering = (draft: TextDraft) => draft.text.trim() !== '';

/** Debounce heavy derived work (validate/stats on up-to-2MB docs) off the keystroke path. */
function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

function lineColAt(text: string, offset: number): { line: number; col: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === '\n') {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, col: offset - lineStart + 1 };
}

/** "gleaming-gungnir-abc123" → "Gleaming Gungnir" (drops an id-shaped tail). */
function titleFromSlug(slug: string): string {
  const parts = slug.split('-').filter(Boolean);
  if (parts.length > 1 && /^[a-z0-9]{6}$/.test(parts[parts.length - 1] ?? '')) parts.pop();
  return parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
}

type Phase = 'new' | 'loading' | 'saved' | 'notfound';

export function RunestonePage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const font = usePanelFont();

  const [phase, setPhase] = useState<Phase>(slug ? 'loading' : 'new');
  const [docId, setDocId] = useState<string | null>(null);
  const [title, setTitle] = useState(() => relicTitle());
  const [text, setText] = useState('');
  // Strict JSON or JSONC (PLAN-42). A mode, never a transform: switching it
  // changes how the buffer is read and checked, and never the buffer itself.
  const [format, setFormat] = useState<JsonFormat>('json');
  const [snapshot, setSnapshot] = useState<{
    title: string;
    text: string;
    format: JsonFormat;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<'code' | 'tree'>(() =>
    window.innerWidth < 768 ? 'tree' : 'code',
  );
  // Baked in at build time (PLAN-35): known before the first render.
  const config = RUNESTONE_CONFIG;
  const [notice, setNotice] = useState<{ kind: 'ok' | 'danger'; message: string } | null>(null);
  const [cursor, setCursor] = useState(0);
  const editorRef = useRef<JsonEditorHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // From URL (PLAN-45); `?from=` only on the unsaved editor.
  const fromUrl = useImportFromUrl(!slug);

  const isScratch = phase === 'new' && docId === null;
  const blank = text.trim() === '';
  const dirty =
    snapshot === null
      ? text.trim() !== ''
      : snapshot.title !== title || snapshot.text !== text || snapshot.format !== format;
  // Unsaved work kept per tab and workspace (PLAN-43): the scratch editor
  // while it holds anything, a saved document while it has unsaved changes.
  const drafts = useDocumentDrafts({
    feature: 'runestone',
    isScratch,
    phase,
    docId,
    title,
    text,
    format,
    blank,
    dirty,
    worth: worthOffering,
    legacy: LEGACY_DRAFT,
  });
  const ready = drafts.ready;

  // Load (or fail to find) the document a slug URL names, once this tab's
  // draft identity is settled, so its own working copy can come back with it.
  useEffect(() => {
    if (!slug) {
      // Leaving a saved document for the scratch editor (a nav link, Back):
      // its text is not scratch work. Start blank; this tab's own scratch
      // draft, a hand-off or an offer fills it next.
      if (docId !== null || phase !== 'new') {
        setTitle(relicTitle());
        setText('');
        setFormat('json');
      }
      setPhase('new');
      setDocId(null);
      setSnapshot(null);
      drafts.reset();
      return;
    }
    if (!ready) return;
    let cancelled = false;
    setPhase('loading');
    fetchRunestone(slug)
      .then((doc) => {
        if (cancelled) return;
        if (!doc) {
          setPhase('notfound');
          return;
        }
        const docFormat = asJsonFormat(doc.format);
        // This tab's unsaved edits to it come back as unsaved edits, never saved.
        const own = drafts.loaded({ ...doc, format: docFormat });
        setDocId(doc.id);
        setSnapshot({ title: doc.name, text: doc.content, format: docFormat });
        setTitle(own ? own.title : doc.name);
        setText(own ? own.text : doc.content);
        setFormat(own ? asJsonFormat(own.format) : docFormat);
        setPhase('saved');
        // The API 301s stale slugs; fix the address bar to the canonical one.
        if (doc.slug !== slug) navigate(`/runestone/${doc.slug}`, { replace: true });
      })
      .catch(() => {
        if (!cancelled) {
          setPhase('new');
          setNotice({ kind: 'danger', message: 'Could not load that runestone.' });
        }
      });
    return () => {
      cancelled = true;
    };
    // navigate identity churns; slug (and the drafts being ready) are the real dependencies
  }, [slug, ready]);

  // On arriving at the scratch editor, in order of how directly the person
  // asked for it:
  //   1. a hand-off from another tool (Groot's "Open in Runestone") — a
  //      document they just asked for, so it opens over anything else;
  //   2. this tab's own scratch draft — a reload, or a return from another
  //      tool, is the same piece of work, so it simply comes back;
  //   3. otherwise another tab's draft, or the one saved before the update,
  //      may be offered (`useDraftOffer`), never filled in unasked.
  useEffect(() => {
    if (!isScratch || !ready) return;
    const arrival = drafts.enterScratch();
    if (!arrival.first) return;
    const seed = takeRunestoneSeed();
    if (seed) {
      setText(seed.text);
      setFormat(seed.format ?? 'json');
      if (seed.title) setTitle(seed.title);
      setView('code');
      drafts.offerScratch(false);
      return;
    }
    const own = arrival.own;
    if (own && own.text.trim() !== '') {
      setTitle((current) => own.title || current);
      setText(own.text);
      setFormat(asJsonFormat(own.format));
      drafts.offerScratch(false);
      return;
    }
    drafts.offerScratch(true);
  }, [isScratch, ready]);

  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(null), 2200);
    return () => window.clearTimeout(id);
  }, [notice]);

  const debouncedText = useDebounced(text, 300);
  // JSON Lines (PLAN-44): every physical line, each checked as one record.
  // The issues are this parse's, so the list, the navigator and the lint agree.
  const jsonl = useMemo(
    () => (format === 'jsonl' && debouncedText.trim() !== '' ? parseJsonl(debouncedText) : null),
    [format, debouncedText],
  );
  const issues: JsonIssue[] = useMemo(
    () =>
      debouncedText.trim() === ''
        ? []
        : jsonl
          ? jsonl.issues
          : validateJson(debouncedText, format),
    [debouncedText, format, jsonl],
  );
  const stats = useMemo(() => jsonStats(debouncedText, format), [debouncedText, format]);
  const empty = debouncedText.trim() === '';
  const valid = !empty && issues.length === 0;
  // Strict JSON that is only broken by comments or trailing commas: say so,
  // and offer the switch, rather than leave a wall of "Comments are not valid".
  const validAsJsonc = useMemo(
    () =>
      format === 'json' &&
      !empty &&
      issues.length > 0 &&
      validateJson(debouncedText, 'jsonc').length === 0,
    [format, empty, issues, debouncedText],
  );
  // Strict JSON that only fails because it holds several values, one a line:
  // the same offer, for JSONL.
  const validAsJsonl = useMemo(
    () =>
      format === 'json' &&
      !empty &&
      issues.length > 0 &&
      !validAsJsonc &&
      debouncedText.trim().includes('\n') &&
      isValidJsonl(debouncedText),
    [format, empty, issues, validAsJsonc, debouncedText],
  );

  // The Record Navigator's line (PLAN-44): in Code view it follows the
  // cursor, in Tree view it is the one picked there. Always a line that exists.
  const [recordLineState, setRecordLine] = useState(1);
  const lineCount = jsonl?.lines.length ?? 0;
  const recordLine = Math.min(Math.max(recordLineState, 1), Math.max(lineCount, 1));
  // Another document (or a new one) starts at its first line.
  useEffect(() => setRecordLine(1), [docId, isScratch]);
  const currentRecord = jsonl?.lines[recordLine - 1] ?? null;

  const parsed: unknown = useMemo(() => {
    if (view !== 'tree') return undefined;
    if (format === 'jsonl') {
      // Only the current line: one record is the value there is to show, and
      // it shows even while another line is broken.
      const record = currentRecord ? recordText(debouncedText, currentRecord) : null;
      return record === null ? undefined : parseJsonValue(record, 'json');
    }
    return valid ? parseJsonValue(debouncedText, format) : undefined;
  }, [view, valid, debouncedText, format, currentRecord]);

  const maxBytes = config.maxDocKb * 1024;
  const overCap = maxBytes !== null && stats.bytes > maxBytes;
  const importRules = useMemo(() => importRulesFor('runestone', maxBytes), [maxBytes]);

  const debouncedCursor = useDebounced(cursor, 150);
  const cursorPath = useMemo(() => {
    if (view !== 'code' || empty) return null;
    return pathAt(debouncedText, Math.min(debouncedCursor, debouncedText.length), format);
  }, [view, empty, debouncedText, debouncedCursor, format]);

  // In Code view the navigator follows the cursor's line. It re-reads it when
  // another document opens too: the reset to line 1 above must not outlive
  // Code view, where the cursor (reported again by a remounted editor) is the
  // truth.
  useEffect(() => {
    if (view !== 'code' || !jsonl) return;
    const line = jsonlLineAt(jsonl, Math.min(debouncedCursor, debouncedText.length));
    if (line) setRecordLine(line.line);
  }, [view, jsonl, debouncedCursor, debouncedText, docId, isScratch]);

  // The size cap is about the text. A saved document whose text has not
  // changed can still be renamed or switched between JSON and JSONC even past
  // a cap lowered since it was saved: the update then carries no content, and
  // the server checks the stored text in the new format, not its size.
  const textChanged = snapshot === null || snapshot.text !== text;
  // While local edits and a newer server copy disagree, nothing is saved
  // until the person picks one: Save would overwrite the server's.
  const canSave =
    valid &&
    (!overCap || !textChanged) &&
    !saving &&
    (snapshot === null || dirty) &&
    !drafts.conflict;

  const ok = (message: string) => setNotice({ kind: 'ok', message });
  const fail = (message: string) => setNotice({ kind: 'danger', message });

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      if (docId === null) {
        const doc = await saveRunestone({ name: title, content: text, format });
        const savedFormat = asJsonFormat(doc.format);
        // Saved: this tab's scratch draft has done its job.
        drafts.saved({ ...doc, format: savedFormat }, 'scratch');
        setDocId(doc.id);
        setTitle(doc.name);
        setFormat(savedFormat);
        setSnapshot({ title: doc.name, text: doc.content, format: savedFormat });
        setPhase('saved');
        navigate(`/runestone/${doc.slug}`, { replace: true });
        ok('Runestone carved');
      } else {
        const doc = await updateRunestone(docId, {
          name: title,
          ...(textChanged ? { content: text } : {}),
          format,
        });
        const savedFormat = asJsonFormat(doc.format);
        drafts.saved({ ...doc, format: savedFormat }, 'doc');
        setTitle(doc.name);
        setFormat(savedFormat);
        setSnapshot({ title: doc.name, text: doc.content, format: savedFormat });
        if (slug && doc.slug !== slug) navigate(`/runestone/${doc.slug}`, { replace: true });
        ok('Saved');
      }
    } catch (error) {
      if (isHubClosed(error)) {
        // The sheet already explains; on the standalone site its "Download
        // instead" is this editor's own Download, the local answer to "save".
        showBridgeClosed({
          reason: error instanceof HubUnavailableError ? 'standalone' : 'unreachable',
          download: downloadDocument,
        });
        return;
      }
      fail(
        error instanceof ApiError && error.status === 413
          ? 'The server refused it — over the size limit.'
          : 'Save failed — is the bridge up?',
      );
    } finally {
      setSaving(false);
    }
  };

  /**
   * A JSONL transform (PLAN-44): every record rewritten on its own line, or
   * nothing at all. Null from valid input means the transform refused its own
   * output — it should not happen, and the document is the clue.
   */
  const applyJsonl = (
    transform: (text: string) => string | null,
    action: string,
    done?: string,
  ): void => {
    const next = transform(text);
    if (next !== null) {
      setText(next);
      if (done) ok(done);
      return;
    }
    if (!isValidJsonl(text)) {
      fail(`Fix the errors first — ${action} needs every line to be a valid record.`);
      return;
    }
    log.warn(`runestone: JSONL ${action} refused its own output (${text.length} chars)`, {
      module: 'runestone',
    });
    fail(`Nothing was changed: a record could not be kept exactly as written.`);
  };

  // Format keeps every comment (the formatter only moves whitespace); Minify
  // keeps them in JSONC, with a line break after a line comment. JSONL formats
  // and minifies each record on its own line.
  const applyFormat = () => {
    if (format === 'jsonl') applyJsonl(formatJsonl, 'formatting');
    else setText((current) => formatJson(current));
  };
  const applyMinify = () => {
    if (format === 'jsonl') applyJsonl(minifyJsonl, 'minifying');
    else setText((current) => minifyJson(current, format));
  };

  const applySortKeys = () => {
    if (format === 'jsonl') {
      applyJsonl((current) => sortJsonKeys(current, 'jsonl'), 'sorting', 'Keys sorted A→Z');
      return;
    }
    const sorted = sortJsonKeys(text, format);
    if (sorted !== null) {
      setText(sorted);
      ok('Keys sorted A→Z');
    } else if (format === 'jsonc' && validateJson(text, 'jsonc').length === 0) {
      // The comment-safe sort refused its own output: nothing is changed. It
      // should not happen, and when it does the document is the clue.
      log.warn(
        `runestone: comment-safe key sort refused a valid JSONC document (${text.length} chars)`,
        { module: 'runestone' },
      );
      fail('Keys were not sorted: not every comment could stay with its key.');
    } else {
      fail(`Fix the errors first — sorting needs valid ${FORMAT_FILE[format].label}.`);
    }
  };

  const applyUnescape = () => {
    // Off in JSONC and JSONL, but still reachable, so a click (or Enter) says why.
    const unavailable = UNESCAPE_REASON[format];
    if (unavailable) {
      fail(`${unavailable}.`);
      return;
    }
    const inner = unescapeEmbedded(text.trim());
    if (inner === null) {
      fail('No embedded JSON found in this document.');
    } else {
      setText(formatJson(inner));
      ok('Embedded JSON unescaped');
    }
  };

  const copyDocument = async () => {
    if (await copyText(text)) ok('Document copied');
    else fail('Copy was blocked by the browser.');
  };

  // Loki's jsonToJs (PLAN-12): valid JSON → a JS object literal (identifier
  // keys unquoted, single-quoted strings), copied to the clipboard. Enabled
  // only on Valid JSON ✓, so it's safe by construction. A JSONC document is
  // read through its strict form; the buffer is never touched.
  const copyAsJs = async () => {
    if (format === 'jsonl') {
      fail(`${COPY_AS_JS_JSONL_REASON}.`);
      return;
    }
    try {
      const strict = format === 'jsonc' ? toStrictJson(text) : text;
      if (strict === null) throw new Error('not valid JSONC');
      const js = jsonToJs(strict);
      if (await copyText(js)) ok('Copied as a JS object literal');
      else fail('Copy was blocked by the browser.');
    } catch {
      fail(`Fix the errors first — Copy as JS needs valid ${FORMAT_FILE[format].label}.`);
    }
  };

  // JSONC → strict JSON for a consumer that rejects comments (PLAN-42): the
  // comments and trailing commas go, every value token stays as written, and
  // it is a copy — the buffer keeps its comments.
  const copyAsStrictJson = async () => {
    const strict = toStrictJson(text);
    if (strict === null) {
      fail('Fix the errors first — this needs valid JSONC.');
      return;
    }
    if (await copyText(strict)) ok('Copied as strict JSON, without the comments');
    else fail('Copy was blocked by the browser.');
  };

  // JSONL → one JSON array (PLAN-44), for a consumer that wants a single
  // document. The records go in as written — raw tokens kept — and the result
  // is checked against them; it is a copy, and the buffer stays JSONL.
  const copyAsJsonArray = async () => {
    const array = jsonlToJsonArray(text);
    if (array === null) {
      if (isValidJsonl(text)) {
        log.warn(`runestone: Copy as JSON array refused its own output (${text.length} chars)`, {
          module: 'runestone',
        });
        fail('Not copied: the array could not be checked against the records.');
      } else {
        fail('Fix the errors first — Copy as JSON array needs every line to be a valid record.');
      }
      return;
    }
    const count = parseJsonl(text).lines.length;
    const noun = count === 1 ? 'record' : 'records';
    if (await copyText(array)) ok(`Copied ${count} ${noun} as a JSON array`);
    else fail('Copy was blocked by the browser.');
  };

  // One record, exactly as written on its line (PLAN-44). Read from the live
  // buffer, so it is the line on screen, not the 300ms-old copy.
  const copyRecord = async () => {
    const line = parseJsonl(text).lines[recordLine - 1];
    const record = line ? recordText(text, line) : null;
    if (record === null) {
      fail(`Line ${recordLine} is not a valid record.`);
      return;
    }
    if (await copyText(record)) ok(`Line ${recordLine} copied`);
    else fail('Copy was blocked by the browser.');
  };

  // The switch (PLAN-42). Only the mode changes: the editor's language and
  // lint, the checks and the save. The buffer is left exactly as it is.
  const changeFormat = (next: JsonFormat) => {
    if (next === format) return;
    setFormat(next);
  };

  // Hand-off, not an import (PLAN-25): the Brotli page reads this seed once on
  // mount and compresses it straight away, so no feature imports another. The
  // live buffer is sent, never the debounced copy the toolbar's disabled state
  // is derived from — a snapshot 300ms old is not what the user is looking at.
  const compressWithBrotli = () => {
    putBrotliSeed({ text, sourceLabel: 'Runestone' });
    hubNavigate(navigate, '/brotli');
  };

  const clearDocument = () => {
    if (!window.confirm('Clear the document? The cached draft is removed too.')) return;
    setText('');
    drafts.clear();
  };

  const copyPath = async (path: string) => {
    if (await copyText(path)) ok(`Path copied — ${path}`);
    else fail('Copy was blocked by the browser.');
  };

  const copyValue = async (value: string) => {
    // The whole value goes to the clipboard; only the toast is trimmed.
    const shown = value.length > 60 ? `${value.slice(0, 60)}…` : value;
    if (await copyText(value)) ok(`Value copied — ${shown}`);
    else fail('Copy was blocked by the browser.');
  };

  // Jump after the editor exists — switching tree→code mounts it on the next
  // render. A jump to an error focuses the editor; restoring where the cursor
  // was does not.
  const [pendingJump, setPendingJump] = useState<{ offset: number; focus: boolean } | null>(
    null,
  );
  useEffect(() => {
    if (view === 'code' && pendingJump !== null) {
      if (pendingJump.focus) editorRef.current?.gotoOffset(pendingJump.offset);
      else editorRef.current?.placeCursor(pendingJump.offset);
      setPendingJump(null);
    }
  }, [view, pendingJump]);

  const gotoIssue = (issue: JsonIssue) => {
    if (jsonl) {
      const line = jsonlLineAt(jsonl, issue.offset);
      if (line) setRecordLine(line.line);
    }
    setView('code');
    setPendingJump({ offset: issue.offset, focus: true });
  };

  // A line picked in the navigator: in Code view the cursor moves to it (and
  // the navigator follows the cursor); in Tree view it is the record shown.
  // The cursor is placed, not focused: focus stays on the navigator, so a
  // second Enter or Space steps again instead of typing into the record, and a
  // phone keeps its keyboard down. The line's offset is read from the live
  // buffer, since an edit in the last 300 ms moved every line after it.
  const goToRecordLine = (target: number) => {
    if (!jsonl?.lines[target - 1]) return;
    setRecordLine(target);
    if (view !== 'code') return;
    const from = jsonlLineStart(text, target);
    if (from !== null) editorRef.current?.placeCursor(from);
  };

  // Back to Code from Tree on JSONL. Tree view unmounted the editor, and the
  // new one opens at offset 0 while `cursor` still holds the old editor's
  // position, so the cursor is always put back on the record Tree view was
  // showing: at its old column when it was on that line, else the line's start.
  // Otherwise the navigator (and Copy record) would name one line while the
  // cursor sat on another (Codex on #127).
  const showCode = () => {
    if (view === 'code') return;
    if (jsonl && currentRecord) {
      const sameLine = jsonlLineAt(jsonl, cursor)?.line === currentRecord.line;
      setPendingJump({ offset: sameLine ? cursor : currentRecord.from, focus: false });
    }
    setView('code');
  };

  const gotoNextIssue = (direction: 1 | -1) => {
    if (issues.length === 0) return;
    const after = issues.filter((issue) => issue.offset > cursor);
    const before = issues.filter((issue) => issue.offset < cursor);
    const target =
      direction === 1
        ? (after[0] ?? issues[0])
        : (before[before.length - 1] ?? issues[issues.length - 1]);
    if (target) gotoIssue(target);
  };

  // The picker, a drop and From URL all end here, so the three agree (PLAN-45).
  // The file says which format it is: `.jsonc` opens as JSONC even when its
  // contents happen to be strict JSON, `.jsonl` as JSONL even when it holds a
  // single record, and `.json` as JSON, unless it fails strict JSON and passes
  // as JSONC (a commented `tsconfig.json`), which opens as JSONC with a notice
  // (`resolveImportFormat`). A file that says neither keeps the current mode.
  const importFile = async (file: File) => {
    const maxBytes = config.maxDocKb * 1024;
    if (maxBytes !== null && file.size > maxBytes) {
      fail(`That file is over the ${formatBytes(maxBytes)} limit.`);
      return;
    }
    const target = declaredFormat(file.name, file.type) ?? format;
    let content: string;
    let bom = false;
    if (target === 'jsonl') {
      // JSONL is read from the bytes: `File.text()` would quietly replace
      // bytes that are not UTF-8 and drop a byte-order mark, and the editor
      // would turn a bare CR into a line break. Each is reported instead.
      const decoded = decodeJsonlFile(await file.arrayBuffer());
      if (!decoded.ok) {
        fail(`${file.name} was not imported: ${decoded.reason}.`);
        return;
      }
      content = decoded.text;
      bom = decoded.bom;
    } else {
      content = await file.text();
    }
    const resolved = resolveImportFormat(file.name, file.type, content);
    setText(content);
    if (resolved) setFormat(resolved.format);
    const base = file.name.replace(/\.json[cl]?$/i, '').trim();
    if (base) setTitle(base);
    const as = resolved ? ` as ${FORMAT_FILE[resolved.format].label}` : '';
    if (bom) {
      fail(
        `Imported ${file.name}${as}, but it starts with a byte-order mark, which JSONL does not allow.`,
      );
    } else if (resolved?.promoted) {
      ok(`Imported ${file.name}. ${JSONC_PROMOTED_NOTICE}.`);
    } else {
      ok(`Imported ${file.name}${as}`);
    }
  };

  const onPickFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) await importFile(file);
  };

  const onDrop = async (event: DragEvent) => {
    event.preventDefault();
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    if (declaredFormat(file.name, file.type) === null) {
      fail(`Only ${EDITOR_FILES.runestone.label} can be dropped here.`);
      return;
    }
    await importFile(file);
  };

  const fileName = fileNameFor(title, 'runestone', FORMAT_FILE[format].extension);
  const downloadDocument = () => saveText(text, fileName, FORMAT_FILE[format].mimeType);

  // Another tab's draft, or the pre-update one, taken into this tab (once).
  // On a saved document it is a working copy like this tab's own: checked
  // against the server copy it was edited from.
  const restoreDraft = async () => {
    const restored = await drafts.restore();
    if (!restored) return;
    setTitle((current) => restored.title || current);
    setText(restored.text);
    setFormat(asJsonFormat(restored.format));
    setView('code');
  };

  // The server copy changed after this tab's edits: keep the edits (they now
  // count as changes to the current server copy), or take the server's.
  const takeServerVersion = () => {
    const server = drafts.takeServer();
    if (!server) return;
    setTitle(server.name);
    setText(server.content);
    setFormat(asJsonFormat(server.format));
  };

  const carveFromSlug = () => {
    drafts.reset();
    setPhase('new');
    setDocId(null);
    setSnapshot(null);
    setText('');
    setFormat('json');
    setTitle(slug ? titleFromSlug(slug) || relicTitle() : relicTitle());
    navigate('/runestone', { replace: true });
  };

  // A blank buffer without leaving the page. Once a document is saved the
  // editor is bound to its slug, and reloading /runestone/<slug> correctly
  // re-opens that same document — so the only way to start another one was to
  // leave Ollivanders and come back in. This is the same reset the 404 does,
  // with a generated title instead of a slug-derived one, and it *pushes* the
  // scratch URL rather than replacing it, so Back returns to the document.
  const startNew = () => {
    if (dirty && !window.confirm('Start a new runestone? Unsaved changes to this one are lost.'))
      return;
    // New discards this workspace's unsaved buffer, so its draft goes with it:
    // only this tab's, and only this workspace's. Leaving a saved document
    // for the scratch editor brings back this tab's scratch draft, if any.
    drafts.clear();
    drafts.reset();
    setPhase('new');
    setDocId(null);
    setSnapshot(null);
    setText('');
    setFormat('json');
    setTitle(relicTitle());
    setNotice(null);
    if (slug) navigate('/runestone');
  };

  const canTransform = valid && !overCap;
  const unescapeReason = UNESCAPE_REASON[format];

  if (phase === 'loading' || !ready) {
    return <div className="page-loading caption">Reading the stone…</div>;
  }

  if (phase === 'notfound') {
    return (
      <>
        <div className="page-head">
          <div>
            <span className="eyebrow eyebrow--violet">the runes · carved to be read later</span>
            <h2>This runestone was never carved</h2>
            <p>…or it has crumbled to dust. The Pensieve keeps no memory of “{slug}”.</p>
          </div>
        </div>
        <Card>
          <div className="rune-404">
            <p className="rune-404__glyph" aria-hidden="true">
              ᚱᚢᚾᛖ᛫ᛚᛟᛊᛏ
            </p>
            <div className="row">
              <Button onClick={carveFromSlug}>Carve it now</Button>
              <Button
                variant="ghost"
                onClick={() => hubNavigate(navigate, '/pensieve?type=runestone')}
              >
                Back to the Pensieve
              </Button>
            </div>
          </div>
        </Card>
      </>
    );
  }

  return (
    <>
      <div className="page-head rune-head">
        <div>
          <span className="eyebrow eyebrow--violet">the runes · carved to be read later</span>
          <h2>
            <input
              className="rune-title"
              value={title}
              maxLength={80}
              aria-label="Document title"
              onChange={(event) => setTitle(event.target.value)}
            />
          </h2>
          <p>Validate, explore, and shape JSON, JSONC or JSONL. The title names your download.</p>
        </div>
        <div className="rune-head-actions">
          <Button
            variant="ghost"
            onClick={startNew}
            disabled={saving}
            title="Start a new runestone"
          >
            New
          </Button>
          <Button onClick={() => void save()} disabled={!canSave}>
            {saving ? 'Carving…' : docId === null ? 'Save to Pensieve' : dirty ? 'Save' : 'Saved'}
          </Button>
          <Button
            variant="ghost"
            onClick={downloadDocument}
            disabled={blank}
            title={`Download ${fileName}`}
          >
            Download
          </Button>
          <Button variant="ghost" onClick={() => hubNavigate(navigate, '/pensieve?type=runestone')}>
            Pensieve
          </Button>
        </div>
      </div>

      <div
        className="stack rune-workspace panel-scope"
        style={{ '--panel-font': `${font.px}px` } as CSSProperties}
      >
        <DraftNotices
          offer={drafts.offer}
          blank={drafts.showOffer}
          busy={drafts.offerBusy}
          onRestore={() => void restoreDraft()}
          onDismiss={drafts.dismissOffer}
          offerError={drafts.offerError}
          conflict={drafts.conflict}
          onKeepLocal={drafts.keepLocal}
          onUseServer={takeServerVersion}
          writeError={drafts.writeError}
        />

        {overCap && maxBytes !== null && (
          <Toast kind="danger">
            This document is {formatBytes(stats.bytes)} — past the {formatBytes(maxBytes)} limit.
            Editing still works, but changes to its text cannot be saved and may feel slow.
          </Toast>
        )}

        <Card>
          <div className="rune-toolbar" role="toolbar" aria-label="Document actions">
            {/* The switch opens the first group rather than being a group of
                its own: on a phone a group is a row, and that extra row pushed
                the Code/Tree toggle under the fixed bottom nav. */}
            <div className="rune-toolbar__group">
              <fieldset className="rune-format">
                <legend className="rune-visually-hidden">Document format</legend>
                {JSON_FORMATS.map((option) => (
                  <label key={option} className="rune-format__option">
                    <input
                      className="rune-format__input"
                      type="radio"
                      name="rune-format"
                      value={option}
                      checked={format === option}
                      onChange={() => changeFormat(option)}
                    />
                    <span className="rune-format__label">{FORMAT_FILE[option].label}</span>
                  </label>
                ))}
              </fieldset>
              <Button size="sm" variant="ghost" disabled={!canTransform} onClick={applyFormat}>
                Format
              </Button>
              <Button size="sm" variant="ghost" disabled={!canTransform} onClick={applyMinify}>
                Minify
              </Button>
              <Button size="sm" variant="ghost" disabled={!canTransform} onClick={applySortKeys}>
                Sort keys
              </Button>
              {/* In JSONC and JSONL it is aria-disabled, not disabled: a
                  disabled button cannot be focused, so its reason would reach
                  no keyboard, screen-reader or touch user. */}
              <Button
                size="sm"
                variant="ghost"
                disabled={format === 'json' && empty}
                aria-disabled={unescapeReason ? true : undefined}
                aria-describedby={unescapeReason ? 'rune-unescape-reason' : undefined}
                title={unescapeReason}
                onClick={applyUnescape}
              >
                Unescape
              </Button>
              {unescapeReason && (
                <span id="rune-unescape-reason" className="rune-visually-hidden">
                  {unescapeReason}
                </span>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={format !== 'jsonl' && !canTransform}
                aria-disabled={format === 'jsonl' || undefined}
                aria-describedby={format === 'jsonl' ? 'rune-copyjs-reason' : undefined}
                title={
                  format === 'jsonl'
                    ? COPY_AS_JS_JSONL_REASON
                    : 'Copy as a JavaScript object literal'
                }
                onClick={() => void copyAsJs()}
              >
                Copy as JS
              </Button>
              {format === 'jsonl' && (
                <span id="rune-copyjs-reason" className="rune-visually-hidden">
                  {COPY_AS_JS_JSONL_REASON}
                </span>
              )}
              {format === 'jsonl' && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!valid}
                  title="Copy every record, as written, as one JSON array; the document stays JSONL"
                  onClick={() => void copyAsJsonArray()}
                >
                  Copy as JSON array
                </Button>
              )}
              {format === 'jsonc' && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!canTransform}
                  title="Copy without the comments and trailing commas; the document keeps them"
                  onClick={() => void copyAsStrictJson()}
                >
                  Copy as strict JSON
                </Button>
              )}
            </div>
            <div className="rune-toolbar__group">
              <Button
                size="sm"
                variant="ghost"
                disabled={view !== 'code'}
                onClick={() => editorRef.current?.openSearch()}
              >
                Find
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={view !== 'code' || format === 'jsonl'}
                title={format === 'jsonl' ? FOLD_JSONL_REASON : undefined}
                onClick={() => editorRef.current?.foldAll()}
              >
                Fold all
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={view !== 'code' || format === 'jsonl'}
                title={format === 'jsonl' ? FOLD_JSONL_REASON : undefined}
                onClick={() => editorRef.current?.unfoldAll()}
              >
                Unfold
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={issues.length === 0}
                aria-label="Previous error"
                onClick={() => gotoNextIssue(-1)}
              >
                <ChevronLeftIcon size={14} />
                Error
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={issues.length === 0}
                aria-label="Next error"
                onClick={() => gotoNextIssue(1)}
              >
                Error
                <ChevronRightIcon size={14} />
              </Button>
            </div>
            <div className="rune-toolbar__group">
              <Button size="sm" variant="ghost" onClick={() => fileInputRef.current?.click()}>
                Import
              </Button>
              <Button
                ref={fromUrl.buttonRef}
                size="sm"
                variant="ghost"
                title="Import a file from a GitHub link"
                onClick={fromUrl.show}
              >
                From URL
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={empty}
                onClick={() => void copyDocument()}
              >
                Copy
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={empty}
                title="Send this document to the Brotli page and compress it"
                onClick={compressWithBrotli}
              >
                Brotli
              </Button>
              <Button size="sm" variant="ghost" disabled={empty} onClick={clearDocument}>
                Clear
              </Button>
            </div>
            <div className="rune-toolbar__group rune-toolbar__group--end">
              <UndoRedoControl editor={editorRef} disabled={view !== 'code'} />
              <PanelFontControl font={font} />
              <div className="rune-viewtoggle" role="group" aria-label="View mode">
                <button
                  type="button"
                  className={`rune-viewtoggle__btn${view === 'code' ? ' is-active' : ''}`}
                  onClick={showCode}
                >
                  Code
                </button>
                <button
                  type="button"
                  className={`rune-viewtoggle__btn${view === 'tree' ? ' is-active' : ''}`}
                  onClick={() => setView('tree')}
                >
                  Tree
                </button>
              </div>
            </div>
          </div>

          {jsonl && !empty && (
            <RecordNavigator
              line={recordLine}
              lineCount={lineCount}
              invalidCount={jsonl.issues.length}
              lineValid={currentRecord?.issue === null}
              onGo={goToRecordLine}
              onCopyRecord={() => void copyRecord()}
            />
          )}

          <div
            className="rune-body"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => void onDrop(event)}
          >
            {view === 'code' ? (
              <JsonEditor
                ref={editorRef}
                value={text}
                mode={format}
                onChange={setText}
                onCursor={setCursor}
                height="var(--rune-editor-h, 60vh)"
                placeholder={EDITOR_PLACEHOLDER}
              />
            ) : empty ? (
              <p className="rune-tree-empty caption">
                Nothing carved yet — switch to Code and paste some {FORMAT_FILE[format].label}.
              </p>
            ) : jsonl ? (
              currentRecord?.issue === null && parsed !== undefined ? (
                <TreeView
                  value={parsed}
                  onCopyPath={(path) => void copyPath(path)}
                  onCopyValue={(value) => void copyValue(value)}
                />
              ) : (
                <p className="rune-tree-empty caption">
                  Line {recordLine} is not a valid record
                  {currentRecord?.issue ? ` — ${currentRecord.issue.message}` : ''}.{' '}
                  {currentRecord?.issue && (
                    <button
                      type="button"
                      className="rune-status__switch"
                      onClick={() => currentRecord.issue && gotoIssue(currentRecord.issue)}
                    >
                      Show it in Code
                    </button>
                  )}
                </p>
              )
            ) : valid && parsed !== undefined ? (
              <TreeView
                value={parsed}
                onCopyPath={(path) => void copyPath(path)}
                onCopyValue={(value) => void copyValue(value)}
              />
            ) : (
              <p className="rune-tree-empty caption">
                The tree appears once the {FORMAT_FILE[format].label} is valid — {issues.length}{' '}
                {issues.length === 1 ? 'error remains' : 'errors remain'}.
              </p>
            )}
          </div>

          <div className="rune-status" aria-live="polite">
            {empty ? (
              <span className="rune-status__state caption">
                Empty — paste or import {FORMAT_FILE[format].label}
              </span>
            ) : valid ? (
              <span className="rune-status__state rune-status__state--ok">
                <CheckIcon size={14} /> Valid {FORMAT_FILE[format].label}
                {jsonl && ` · ${lineCount} ${lineCount === 1 ? 'record' : 'records'}`}
              </span>
            ) : jsonl ? (
              <span className="rune-status__state rune-status__state--bad">
                <AlertIcon size={14} /> {issues.length} invalid{' '}
                {issues.length === 1 ? 'line' : 'lines'} in JSONL
              </span>
            ) : (
              <span className="rune-status__state rune-status__state--bad">
                <AlertIcon size={14} /> {issues.length} {issues.length === 1 ? 'error' : 'errors'}{' '}
                in {FORMAT_FILE[format].label}
              </span>
            )}
            {validAsJsonc && (
              <span className="rune-status__hint caption">
                Valid as JSONC —{' '}
                <button
                  type="button"
                  className="rune-status__switch"
                  onClick={() => changeFormat('jsonc')}
                >
                  switch to JSONC
                </button>{' '}
                to keep its comments
              </span>
            )}
            {validAsJsonl && (
              <span className="rune-status__hint caption">
                Valid as JSONL —{' '}
                <button
                  type="button"
                  className="rune-status__switch"
                  onClick={() => changeFormat('jsonl')}
                >
                  switch to JSONL
                </button>{' '}
                to read it one record per line
              </span>
            )}
            {docId !== null && (
              <span className="caption">{dirty ? 'Unsaved changes' : 'Kept in the Pensieve'}</span>
            )}
            {cursorPath && (
              <button
                type="button"
                className="rune-status__path mono"
                title="Copy JSON path at cursor"
                onClick={() => void copyPath(cursorPath)}
              >
                {cursorPath}
              </button>
            )}
            <span className="rune-stats caption">
              {formatBytes(stats.bytes)} · {stats.lines} {stats.lines === 1 ? 'line' : 'lines'}
              {stats.nodes > 0 && (
                <>
                  {' '}
                  · {stats.nodes} {stats.nodes === 1 ? 'node' : 'nodes'} · depth {stats.depth}
                </>
              )}
            </span>
          </div>

          {!empty && issues.length > 0 && (
            <ul className="rune-issues">
              {issues.slice(0, 20).map((issue, index) => {
                const { line, col } = lineColAt(debouncedText, issue.offset);
                return (
                  <li key={`${issue.offset}-${index}`}>
                    <button type="button" onClick={() => gotoIssue(issue)}>
                      <span className="mono">
                        {line}:{col}
                      </span>{' '}
                      {issue.message}
                    </button>
                  </li>
                );
              })}
              {issues.length > 20 && <li className="caption">…and {issues.length - 20} more</li>}
            </ul>
          )}
        </Card>

        {notice && (
          <Toast kind={notice.kind} floating>
            {notice.message}
          </Toast>
        )}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept={PICKER_ACCEPT}
        hidden
        onChange={(event) => void onPickFile(event)}
      />
      <ImportFromUrl
        open={fromUrl.open}
        onClose={fromUrl.close}
        rules={importRules}
        onImport={importFile}
        initialUrl={fromUrl.initialUrl}
        returnFocusRef={fromUrl.buttonRef}
        linkPath={EDITOR_FILES.runestone.path}
      />
    </>
  );
}
