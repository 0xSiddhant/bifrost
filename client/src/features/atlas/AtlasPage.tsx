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
import { log } from '../../core/log';
import {
  analyzeXml,
  detectIndentUnit,
  formatXml,
  looksBinaryPlist,
  minifyXml,
  plistSkeleton,
  type XmlAdvisory,
} from '../../core/xml';
import { nodeAtPath } from '../../core/xml/plist';
import { relicTitle } from '../../core/relicNames';
import { ApiError, HubUnavailableError, isHubClosed } from '../../core/api';
import { usePanelFont } from '../../core/panelFont';
import { fileNameFor, saveText } from '../../core/saveBlob';
import { Button } from '../../core/ui/Button';
import { ImportFromUrl } from '../../core/ui/ImportFromUrl';
import { useImportFromUrl } from '../../core/ui/useImportFromUrl';
import { EDITOR_FILES, editorAccepts } from '../../core/github/editors';
import { importRulesFor } from '../../core/github/import';
import { Card } from '../../core/ui/Card';
import { PanelFontControl, UndoRedoControl } from '../../core/ui/PanelControls';
import { JsonEditor, type JsonEditorHandle } from '../../core/ui/JsonEditor';
import { PlistTable, type PlistEdit } from '../../core/ui/PlistTable';
import { useSplitPanel } from '../../core/ui/useSplitPanel';
import { Toast } from '../../core/ui/Toast';
import { AlertIcon, CheckIcon } from '../../core/ui/icons';
import { takeAtlasSeed } from '../../core/atlasSeed';
import { putBrotliSeed } from '../../core/brotliSeed';
import { fetchAtlas, ATLAS_CONFIG, saveAtlas, updateAtlas } from '../../core/atlas';
import { useDocumentDrafts } from '../../core/documentDrafts';
import { legacyTextParse, type TextDraft } from '../../core/drafts/documents';
import { DraftNotices } from '../../core/ui/DraftNotices';
import './atlas.css';

const EDITOR_PLACEHOLDER = 'Paste, type, or drop an .xml or .plist file…';
const RATIO_KEY = 'bifrost.atlas.split';

/** What the rail calls each advisory, so a person can tell them apart at a glance. */
const ADVISORY_LABEL: Record<XmlAdvisory['kind'], string> = {
  'duplicate-key': 'duplicate key',
  'malformed-date': 'date format',
  'invalid-base64': 'not base64',
};

/** Debounce heavy derived work (parse/advise on up-to-2MB docs) off the keystroke path. */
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

/** "bundle-info-abc123" → "Bundle Info" (drops an id-shaped tail). */
function titleFromSlug(slug: string): string {
  const parts = slug.split('-').filter(Boolean);
  if (parts.length > 1 && /^[a-z0-9]{6}$/.test(parts[parts.length - 1] ?? '')) parts.pop();
  return parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
}

type Phase = 'new' | 'loading' | 'saved' | 'notfound';

/** The skeleton this editor opens with counts as blank: nothing to keep or offer. */
const blankChart = (text: string) => text.trim() === '' || text === plistSkeleton();
/** The pre-PLAN-43 single-slot draft, offered once if it holds anything. */
const LEGACY_DRAFT = legacyTextParse(blankChart);
const worthOffering = (draft: TextDraft) => !blankChart(draft.text);

export function AtlasPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const font = usePanelFont();
  // The same split Edda has — code and table are read together, not one or the
  // other, so this is a resizable two-panel layout rather than a view toggle.
  const { layout, ratio, panesRef, dividerProps } = useSplitPanel(RATIO_KEY);

  const [phase, setPhase] = useState<Phase>(slug ? 'loading' : 'new');
  const [docId, setDocId] = useState<string | null>(null);
  const [title, setTitle] = useState(() => relicTitle());
  const [text, setText] = useState(() => plistSkeleton());
  const [snapshot, setSnapshot] = useState<{ title: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  // Baked in at build time (PLAN-35): known before the first render.
  const config = ATLAS_CONFIG;
  const [notice, setNotice] = useState<{ kind: 'ok' | 'danger'; message: string } | null>(null);
  const [cursor, setCursor] = useState(0);
  // Single-pane (phone) toggle, Edda's pattern.
  const [pane, setPane] = useState<'code' | 'table'>('code');

  const editorRef = useRef<JsonEditorHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // From URL (PLAN-45); `?from=` only on the unsaved editor.
  const fromUrl = useImportFromUrl(!slug);
  // The live buffer, for handlers that must not read a stale render's copy.
  const textRef = useRef(text);
  textRef.current = text;

  const isScratch = phase === 'new' && docId === null;
  // The skeleton this editor opens with counts as blank: caching it would
  // stand in for nothing, and offering it would offer nothing.
  const blank = blankChart(text);
  const dirty =
    snapshot === null ? text.trim() !== '' : snapshot.title !== title || snapshot.text !== text;
  // Unsaved work kept per tab and workspace (PLAN-43): the scratch editor
  // while it holds anything, a saved document while it has unsaved changes.
  const drafts = useDocumentDrafts({
    feature: 'atlas',
    isScratch,
    phase,
    docId,
    title,
    text,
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
        setText(plistSkeleton());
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
    fetchAtlas(slug)
      .then((doc) => {
        if (cancelled) return;
        if (!doc) {
          setPhase('notfound');
          return;
        }
        // This tab's unsaved edits to it come back as unsaved edits, never saved.
        const own = drafts.loaded(doc);
        setDocId(doc.id);
        setTitle(own ? own.title : doc.name);
        setText(own ? own.text : doc.content);
        setSnapshot({ title: doc.name, text: doc.content });
        setPhase('saved');
        // The API 301s stale slugs; fix the address bar to the canonical one.
        if (doc.slug !== slug) navigate(`/atlas/${doc.slug}`, { replace: true });
      })
      .catch(() => {
        if (!cancelled) {
          setPhase('new');
          setNotice({ kind: 'danger', message: 'Could not load that document.' });
        }
      });
    return () => {
      cancelled = true;
    };
    // navigate identity churns; slug (and the drafts being ready) are the real dependencies
  }, [slug, ready]);

  // On arriving at the scratch editor: a hand-off first (the user just chose
  // this document, PLAN-25; read once, so a refresh does not re-apply it),
  // then this tab's own draft, which simply comes back, and otherwise another
  // tab's draft may only be offered.
  useEffect(() => {
    if (!isScratch || !ready) return;
    const arrival = drafts.enterScratch();
    if (!arrival.first) return;
    const seed = takeAtlasSeed();
    if (seed) {
      setText(seed.text);
      if (seed.title) setTitle(seed.title);
      drafts.offerScratch(false);
      return;
    }
    const own = arrival.own;
    if (own && !blankChart(own.text)) {
      setTitle((current) => own.title || current);
      setText(own.text);
      drafts.offerScratch(false);
      return;
    }
    drafts.offerScratch(true);
  }, [isScratch, ready]);

  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(null), 2600);
    return () => window.clearTimeout(id);
  }, [notice]);

  const debouncedText = useDebounced(text, 300);
  // One parse per tick feeds the issue list, the rail, the table and the stats.
  const analysis = useMemo(() => analyzeXml(debouncedText), [debouncedText]);
  const issues = analysis.issues;
  const stats = analysis.stats;
  const empty = debouncedText.trim() === '';
  const valid = !empty && issues.length === 0;

  const maxBytes = config.maxDocKb * 1024;
  const overCap = maxBytes !== null && stats.bytes > maxBytes;

  // While local edits and a newer server copy disagree, nothing is saved
  // until the person picks one: Save would overwrite the server's.
  const canSave = valid && !overCap && !saving && (snapshot === null || dirty) && !drafts.conflict;
  const canTransform = valid && !overCap;

  const ok = (message: string) => setNotice({ kind: 'ok', message });
  const fail = (message: string) => setNotice({ kind: 'danger', message });

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      if (docId === null) {
        const doc = await saveAtlas({ name: title, content: text });
        // Saved: this tab's scratch draft has done its job.
        drafts.saved(doc, 'scratch');
        setDocId(doc.id);
        setTitle(doc.name);
        setSnapshot({ title: doc.name, text: doc.content });
        setPhase('saved');
        navigate(`/atlas/${doc.slug}`, { replace: true });
        ok('Charted into the Pensieve');
      } else {
        const doc = await updateAtlas(docId, { name: title, content: text });
        drafts.saved(doc, 'doc');
        setTitle(doc.name);
        setSnapshot({ title: doc.name, text: doc.content });
        if (slug && doc.slug !== slug) navigate(`/atlas/${doc.slug}`, { replace: true });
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

  const applyFormat = () => setText((current) => formatXml(current));
  const applyMinify = () => setText((current) => minifyXml(current));

  const copyDocument = async () => {
    if (await copyText(text)) ok('Document copied');
    else fail('Copy was blocked by the browser.');
  };

  // Hand-off, not an import (PLAN-25): the Brotli page reads this seed once on
  // mount and compresses it straight away, so no feature imports another. The
  // live buffer is sent, never the debounced copy the toolbar's disabled state
  // is derived from — a snapshot 300ms old is not what the user is looking at.
  const compressWithBrotli = () => {
    putBrotliSeed({ text, sourceLabel: 'Atlas' });
    hubNavigate(navigate, '/brotli');
  };

  const clearDocument = () => {
    if (!window.confirm('Clear the document? The cached draft is removed too.')) return;
    setText(plistSkeleton());
    drafts.clear();
  };

  const gotoOffset = (offset: number) => {
    if (layout === 'single') setPane('code');
    editorRef.current?.gotoOffset(offset);
  };

  /** Reveal without stealing focus — a click on a row must not start typing. */
  const revealOffset = (offset: number) => {
    if (layout === 'single') setPane('code');
    editorRef.current?.revealOffset(offset);
  };

  /**
   * Commit one table edit as a real editor transaction.
   *
   * The table renders from the *debounced* analysis, so its spans may describe
   * a buffer a few hundred milliseconds old. Re-parsing the live text here and
   * re-finding the node by path is what keeps a click that lands just after a
   * keystroke from writing at the wrong offsets — the edit arrives as an
   * intent, and the offsets are computed at the last possible moment.
   */
  const applyTableEdit = (edit: PlistEdit) => {
    const live = textRef.current;
    const fresh = live === debouncedText ? analysis : analyzeXml(live);
    const root = fresh.plist;
    const node = root ? nodeAtPath(root, edit.path) : null;
    if (!node) {
      // The document moved under the table — a code-pane edit broke the plist,
      // or removed the row. Refusing is correct; doing it silently is not.
      log.warn('atlas: table edit dropped, the document no longer holds that node', {
        module: 'atlas',
      });
      fail('The document changed under the table — that edit was not applied.');
      return;
    }
    const change = edit.apply(node, live, detectIndentUnit(live));
    if (!change) return;
    const editor = editorRef.current;
    if (editor) {
      editor.replaceRange(change.from, change.to, change.insert);
      return;
    }
    // On a phone the table pane *replaces* the code pane, so there is no
    // editor to hand the transaction to — and the edit used to vanish
    // silently (found by PLAN-32a's e2e net). Apply it to the buffer itself;
    // the editor re-reads it when the Code pane comes back. The one cost:
    // a table edit made without the editor is not in its undo history.
    const next = live.slice(0, change.from) + change.insert + live.slice(change.to);
    textRef.current = next;
    setText(next);
  };

  const importText = async (name: string, content: string, sizeBytes: number) => {
    const maxBytes = config.maxDocKb * 1024;
    if (looksBinaryPlist(content)) {
      // The common case on a Mac, and a wall of XML parse errors would describe
      // it terribly. Name the format and the one command that fixes it.
      fail(`${name} is a binary plist — convert it first with: plutil -convert xml1 "${name}"`);
      return;
    }
    if (maxBytes !== null && sizeBytes > maxBytes) {
      fail(`That file is over the ${formatBytes(maxBytes)} limit.`);
      return;
    }
    setText(content);
    const base = name.replace(/\.(xml|plist)$/i, '').trim();
    if (base) setTitle(base);
    ok(`Imported ${name}`);
  };

  const onPickFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) await importText(file.name, await file.text(), file.size);
  };

  // From URL hands over a File built from GitHub's bytes: the picker's path.
  const importFile = async (file: File) => importText(file.name, await file.text(), file.size);
  const importRules = importRulesFor('atlas', config.maxDocKb * 1024);

  const onDrop = async (event: DragEvent) => {
    event.preventDefault();
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    if (!editorAccepts('atlas', file.name)) {
      fail('Only .xml or .plist files can be dropped here.');
      return;
    }
    await importText(file.name, await file.text(), file.size);
  };

  const fileName = fileNameFor(title, 'atlas', '.xml');
  const downloadDocument = () => saveText(text, fileName, 'application/xml');

  // Another tab's draft, or the pre-update one, taken into this tab (once).
  const restoreDraft = async () => {
    const restored = await drafts.restore();
    if (!restored) return;
    setTitle((current) => restored.title || current);
    setText(restored.text);
  };

  // The server copy changed after this tab's edits and the person took it.
  const takeServerVersion = () => {
    const server = drafts.takeServer();
    if (!server) return;
    setTitle(server.name);
    setText(server.content);
  };

  const chartFromSlug = () => {
    drafts.reset();
    setPhase('new');
    setDocId(null);
    setSnapshot(null);
    setText(plistSkeleton());
    setTitle(slug ? titleFromSlug(slug) || relicTitle() : relicTitle());
    navigate('/atlas', { replace: true });
  };

  // A blank buffer without leaving the page. Once a document is saved the
  // editor is bound to its slug, and reloading /atlas/<slug> correctly re-opens
  // that same document — so the only way to start another one was to leave
  // Ollivanders and come back in. This is the same reset the 404 does, with a
  // generated title instead of a slug-derived one, and it *pushes* the scratch
  // URL rather than replacing it, so Back returns to the document.
  const startNew = () => {
    // The skeleton this editor opens with counts as untouched — the draft
    // prompt above makes the same call — so a fresh page does not ask before
    // replacing it with another one.
    const untouched = snapshot === null && blank;
    const warning = 'Start a new chart? Unsaved changes to this one are lost.';
    if (dirty && !untouched && !window.confirm(warning)) return;
    // New discards this workspace's unsaved buffer, so its draft goes with it:
    // only this tab's, and only this workspace's. Leaving a saved document
    // for the scratch editor brings back this tab's scratch draft, if any.
    drafts.clear();
    drafts.reset();
    setPhase('new');
    setDocId(null);
    setSnapshot(null);
    setText(plistSkeleton());
    setTitle(relicTitle());
    setNotice(null);
    if (slug) navigate('/atlas');
  };

  if (phase === 'loading' || !ready) {
    return <div className="page-loading caption">Unrolling the chart…</div>;
  }

  if (phase === 'notfound') {
    return (
      <>
        <div className="page-head">
          <div>
            <span className="eyebrow eyebrow--teal">atlas · every structure, held up</span>
            <h2>No chart by that name</h2>
            <p>…or it was rolled away. The Pensieve holds no “{slug}”.</p>
          </div>
        </div>
        <Card>
          <div className="rune-404">
            <p className="rune-404__glyph" aria-hidden="true">
              &lt;/&gt;
            </p>
            <div className="row">
              <Button onClick={chartFromSlug}>Chart it now</Button>
              <Button variant="ghost" onClick={() => hubNavigate(navigate, '/pensieve?type=atlas')}>
                Back to the Pensieve
              </Button>
            </div>
          </div>
        </Card>
      </>
    );
  }

  // The table is the plist special case, never a mode a person picks: every
  // document gets the code pane, and this appears when there is a tree to show.
  const showTable = analysis.isPlist;
  const codeVisible = layout === 'single' ? pane === 'code' || !showTable : true;
  const tableVisible = showTable && (layout === 'single' ? pane === 'table' : true);

  const codePane = (
    <div className="atlas-code">
      <JsonEditor
        ref={editorRef}
        mode="xml"
        value={text}
        onChange={setText}
        onCursor={setCursor}
        height="var(--rune-editor-h, 60vh)"
        placeholder={EDITOR_PLACEHOLDER}
      />
    </div>
  );

  const tablePane = (
    <div className="atlas-tablewrap">
      {analysis.plist ? (
        <PlistTable
          root={analysis.plist}
          title={title}
          onEdit={applyTableEdit}
          onReveal={revealOffset}
        />
      ) : (
        <p className="rune-tree-empty caption">
          {analysis.plistError
            ? `The table appears once the plist reads cleanly — ${analysis.plistError}.`
            : `The table appears once the document parses — ${issues.length} ${
                issues.length === 1 ? 'error remains' : 'errors remain'
              }.`}
        </p>
      )}
    </div>
  );

  return (
    <>
      <div className="page-head rune-head">
        <div>
          <span className="eyebrow eyebrow--teal">atlas · every structure, held up</span>
          <h2>
            <input
              className="rune-title"
              value={title}
              maxLength={80}
              aria-label="Document title"
              onChange={(event) => setTitle(event.target.value)}
            />
          </h2>
          <p>
            Read and shape XML. An Apple property list also opens as an editable Key/Type/Value
            table, beside the markup.
          </p>
        </div>
        <div className="rune-head-actions">
          <Button variant="ghost" onClick={startNew} disabled={saving} title="Start a new chart">
            New
          </Button>
          <Button onClick={() => void save()} disabled={!canSave}>
            {saving ? 'Charting…' : docId === null ? 'Save to Pensieve' : dirty ? 'Save' : 'Saved'}
          </Button>
          <Button
            variant="ghost"
            onClick={downloadDocument}
            disabled={blank}
            title={`Download ${fileName}`}
          >
            Download
          </Button>
          <Button variant="ghost" onClick={() => hubNavigate(navigate, '/pensieve?type=atlas')}>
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
            Editing still works, but it cannot be saved and may feel slow.
          </Toast>
        )}

        <Card>
          <div className="rune-toolbar" role="toolbar" aria-label="Document actions">
            <div className="rune-toolbar__group">
              <Button size="sm" variant="ghost" disabled={!canTransform} onClick={applyFormat}>
                Format
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!canTransform}
                title="Collapse the whitespace between tags"
                onClick={applyMinify}
              >
                Minify
              </Button>
            </div>
            <div className="rune-toolbar__group">
              <Button
                size="sm"
                variant="ghost"
                disabled={!codeVisible}
                onClick={() => editorRef.current?.openSearch()}
              >
                Find
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!codeVisible}
                onClick={() => editorRef.current?.foldAll()}
              >
                Fold all
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={!codeVisible}
                onClick={() => editorRef.current?.unfoldAll()}
              >
                Unfold
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={issues.length === 0}
                aria-label="Go to the error"
                onClick={() => {
                  const target = issues.find((issue) => issue.offset > cursor) ?? issues[0] ?? null;
                  if (target) gotoOffset(target.offset);
                }}
              >
                Error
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
              <UndoRedoControl editor={editorRef} />
              <PanelFontControl font={font} />
              {layout === 'single' && showTable && (
                <div className="rune-viewtoggle" role="group" aria-label="View mode">
                  <button
                    type="button"
                    className={`rune-viewtoggle__btn${pane === 'code' ? ' is-active' : ''}`}
                    onClick={() => setPane('code')}
                  >
                    Code
                  </button>
                  <button
                    type="button"
                    className={`rune-viewtoggle__btn${pane === 'table' ? ' is-active' : ''}`}
                    onClick={() => setPane('table')}
                  >
                    Table
                  </button>
                </div>
              )}
            </div>
          </div>

          <div
            className={`atlas-workspace atlas-workspace--${layout}${
              showTable ? '' : ' atlas-workspace--codeonly'
            }`}
            style={
              layout === 'split' && showTable
                ? ({ '--atlas-ratio': ratio } as CSSProperties)
                : undefined
            }
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => void onDrop(event)}
          >
            <div className="atlas-panes" ref={panesRef}>
              {codeVisible && codePane}
              {/* No empty second panel for non-plist XML: the code pane simply
                  takes the full width. */}
              {showTable && layout === 'split' && (
                <div
                  className="atlas-divider"
                  role="separator"
                  aria-label="Resize panes"
                  aria-orientation="vertical"
                  {...dividerProps}
                />
              )}
              {tableVisible && tablePane}
            </div>
          </div>

          <div className="rune-status" aria-live="polite">
            {empty ? (
              <span className="rune-status__state caption">Empty — paste or import XML</span>
            ) : valid ? (
              <span className="rune-status__state rune-status__state--ok">
                <CheckIcon size={14} /> Well-formed XML
                {analysis.isPlist && ' · property list'}
              </span>
            ) : (
              <span className="rune-status__state rune-status__state--bad">
                <AlertIcon size={14} /> {issues.length} {issues.length === 1 ? 'error' : 'errors'}
              </span>
            )}
            {docId !== null && (
              <span className="caption">{dirty ? 'Unsaved changes' : 'Kept in the Pensieve'}</span>
            )}
            <span className="rune-stats caption">
              {formatBytes(stats.bytes)} · {stats.lines} {stats.lines === 1 ? 'line' : 'lines'}
              {stats.elements > 0 && (
                <>
                  {' '}
                  · {stats.elements} {stats.elements === 1 ? 'element' : 'elements'}
                </>
              )}
            </span>
          </div>

          {!empty && issues.length > 0 && (
            <ul className="rune-issues">
              {issues.map((issue, index) => {
                const { line, col } = lineColAt(debouncedText, issue.offset);
                return (
                  <li key={`${issue.offset}-${index}`}>
                    <button type="button" onClick={() => gotoOffset(issue.offset)}>
                      <span className="mono">
                        {line}:{col}
                      </span>{' '}
                      {issue.message}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {analysis.advisories.length > 0 && (
            <section className="groot-rail" aria-label="Advisories">
              <p className="groot-rail__head caption">
                {analysis.advisories.length}{' '}
                {analysis.advisories.length === 1 ? 'advisory' : 'advisories'} — nothing here blocks
                a save, and nothing is changed for you.
              </p>
              <ul className="groot-rail__list">
                {analysis.advisories.slice(0, 30).map((advisory, index) => (
                  <li key={`${advisory.offset}-${advisory.kind}-${index}`}>
                    <button type="button" onClick={() => gotoOffset(advisory.offset)}>
                      <span className="mono groot-rail__line">line {advisory.line}</span>
                      <span className="groot-rail__kind">{ADVISORY_LABEL[advisory.kind]}</span>
                      <span className="groot-rail__message">{advisory.message}</span>
                    </button>
                  </li>
                ))}
                {analysis.advisories.length > 30 && (
                  <li className="caption">…and {analysis.advisories.length - 30} more</li>
                )}
              </ul>
            </section>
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
        accept=".xml,.plist,application/xml,text/xml"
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
        linkPath={EDITOR_FILES.atlas.path}
      />
    </>
  );
}
