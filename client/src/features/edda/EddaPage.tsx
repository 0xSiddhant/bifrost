import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import { hubNavigate, showBridgeClosed } from '../../core/bridge';
import { useNavigate, useParams } from 'react-router-dom';
import { copyText } from '../../core/copy';
import { formatBytes } from '../../core/format';
import { log } from '../../core/log';
import { relicTitle } from '../../core/relicNames';
import { ApiError, HubUnavailableError, isHubClosed } from '../../core/api';
import { fileNameFor, saveText } from '../../core/saveBlob';
import { Button } from '../../core/ui/Button';
import { ImportFromUrl } from '../../core/ui/ImportFromUrl';
import { useImportFromUrl } from '../../core/ui/useImportFromUrl';
import { EDITOR_FILES, editorAccepts } from '../../core/github/editors';
import { importRulesFor } from '../../core/github/import';
import { Card } from '../../core/ui/Card';
import { JsonEditor, type JsonEditorHandle } from '../../core/ui/JsonEditor';
import { useSplitPanel } from '../../core/ui/useSplitPanel';
import { Toast } from '../../core/ui/Toast';
import {
  renderMarkdown,
  outline,
  stats,
  runCommand,
  type MarkdownCommand,
} from '../../core/markdown';
import { putBrotliSeed } from '../../core/brotliSeed';
import { takeEddaSeed } from '../../core/eddaSeed';
import { fetchEdda, EDDA_CONFIG, saveEdda, updateEdda } from '../../core/edda';
import { exportHtmlDocument } from './exportHtml';
import { printDocument } from './print';
import { useDocumentDrafts } from '../../core/documentDrafts';
import { legacyTextParse, type TextDraft } from '../../core/drafts/documents';
import { DraftNotices } from '../../core/ui/DraftNotices';
import { MarkdownPreview } from '../../core/ui/MarkdownPreview';
import { ChunkBoundary } from '../../core/ui/ChunkBoundary';
import { withChunkTimeout } from '../../core/chunkError';
import { outlineTarget } from './githubAnchors';
import { useGithubRender } from './useGithubRender';
import './edda.css';

/**
 * The GitHub surface's chunk (PLAN-46): GitHub's stylesheet and the surface
 * load only when a visitor switches to it. An object, so a test can make the
 * import fail.
 */
export const githubPreviewChunk = {
  load: () => import('./GithubPreview'),
};

/**
 * A fresh lazy surface. React caches a rejected `lazy()` for good, so after a
 * failed chunk the next switch builds a new one and is a real second attempt.
 */
function lazyGithubPreview() {
  return lazy(() =>
    withChunkTimeout(githubPreviewChunk.load()).then((module) => ({
      default: module.GithubPreview,
    })),
  );
}

type Surface = 'bifrost' | 'github';

const EDITOR_PLACEHOLDER = 'Write Markdown here — headings, lists, code, tables…';
const RATIO_KEY = 'bifrost.edda.split';
/** What is still parked, in the on-page coming-soon section. Diagrams and PDF
 *  export shipped in PLAN-20 and came off this list in the same change. */
const COMING_SOON = ['Image paste'];

/** Formatting toolbar buttons, in groups. */
const COMMANDS: Array<{ command: MarkdownCommand; label: string; title: string }> = [
  { command: 'bold', label: 'B', title: 'Bold (⌘B)' },
  { command: 'italic', label: 'I', title: 'Italic (⌘I)' },
  { command: 'strikethrough', label: 'S', title: 'Strikethrough' },
  { command: 'code', label: '</>', title: 'Inline code' },
  { command: 'h1', label: 'H1', title: 'Heading 1' },
  { command: 'h2', label: 'H2', title: 'Heading 2' },
  { command: 'h3', label: 'H3', title: 'Heading 3' },
  { command: 'link', label: 'Link', title: 'Link (⌘K)' },
  { command: 'quote', label: 'Quote', title: 'Blockquote' },
  { command: 'bulletList', label: '• List', title: 'Bullet list' },
  { command: 'numberList', label: '1. List', title: 'Numbered list' },
  { command: 'taskList', label: '☑ Task', title: 'Task list' },
  { command: 'codeFence', label: 'Code', title: 'Code block' },
  { command: 'table', label: 'Table', title: 'Table' },
  // Saga reads these and shows them beside the slide; every other surface sees
  // an ordinary HTML comment and renders nothing (PLAN-28).
  { command: 'presenterNote', label: 'Note', title: 'Presenter note — shown in Saga only' },
];

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

/** "the-prose-edda-abc123" → "The Prose Edda" (drops an id-shaped tail). */
function titleFromSlug(slug: string): string {
  const parts = slug.split('-').filter(Boolean);
  if (parts.length > 1 && /^[a-z0-9]{6}$/.test(parts[parts.length - 1] ?? '')) parts.pop();
  return parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
}

type Phase = 'new' | 'loading' | 'saved' | 'notfound';

/** The pre-PLAN-43 single-slot draft, offered once if it holds anything. */
const LEGACY_DRAFT = legacyTextParse((text) => text.trim() === '');
const worthOffering = (draft: TextDraft) => draft.text.trim() !== '';

export function EddaPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { layout, ratio, panesRef, dividerProps } = useSplitPanel(RATIO_KEY);

  const [phase, setPhase] = useState<Phase>(slug ? 'loading' : 'new');
  const [docId, setDocId] = useState<string | null>(null);
  const [title, setTitle] = useState(() => relicTitle());
  const [text, setText] = useState('');
  const [snapshot, setSnapshot] = useState<{ title: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  // Baked in at build time (PLAN-35): known before the first render.
  const config = EDDA_CONFIG;
  const [notice, setNotice] = useState<{ kind: 'ok' | 'danger'; message: string } | null>(null);
  /** Which export is building — both buttons disable while either runs. */
  const [exporting, setExporting] = useState<'html' | 'pdf' | null>(null);
  // Single-pane (mobile) toggle. `/edda/:slug` opens in Preview on a phone.
  const [pane, setPane] = useState<'edit' | 'preview'>(() =>
    slug && typeof window !== 'undefined' && window.innerWidth < 768 ? 'preview' : 'edit',
  );
  const [pinnedManual, setPinnedManual] = useState(false);
  const [syncScroll, setSyncScroll] = useState(true);
  const [showOutline, setShowOutline] = useState(false);
  // Which preview the pane shows (PLAN-46). Kept across a phone's Edit /
  // Preview toggle; GitHub's render lives as long as the page does.
  const [surface, setSurface] = useState<Surface>('bifrost');
  const github = useGithubRender();
  const [GithubSurface, setGithubSurface] = useState(() => lazyGithubPreview());
  // A node in state, not a ref: the surface arrives with its chunk, after the
  // effects that need its scroller (scroll sync) have already run.
  const [githubScroller, setGithubScroller] = useState<HTMLDivElement | null>(null);

  const editorRef = useRef<JsonEditorHandle>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // From URL (PLAN-45); `?from=` only on the unsaved editor.
  const fromUrl = useImportFromUrl(!slug);
  const textRef = useRef(text);
  textRef.current = text;

  // Preview render state (the perf budget lives here).
  const [html, setHtml] = useState('');
  const renderedRef = useRef('');
  const renderNow = useCallback((src: string) => {
    renderedRef.current = src;
    setHtml(renderMarkdown(src));
  }, []);

  const isScratch = phase === 'new' && docId === null;
  const blank = text.trim() === '';
  const dirty =
    snapshot === null ? text.trim() !== '' : snapshot.title !== title || snapshot.text !== text;
  // Unsaved work kept per tab and workspace (PLAN-43): the scratch editor
  // while it holds anything, a saved document while it has unsaved changes.
  const drafts = useDocumentDrafts({
    feature: 'edda',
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
        setText('');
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
    fetchEdda(slug)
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
        if (doc.slug !== slug) navigate(`/edda/${doc.slug}`, { replace: true });
      })
      .catch(() => {
        if (!cancelled) {
          setPhase('new');
          setNotice({ kind: 'danger', message: 'Could not load that edda.' });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [slug, ready]);

  // On arriving at the scratch editor: a hand-off first (the user just chose
  // this document, PLAN-25; read once, so a refresh does not re-apply it),
  // then this tab's own draft, which simply comes back, and otherwise another
  // tab's draft may only be offered.
  useEffect(() => {
    if (!isScratch || !ready) return;
    const arrival = drafts.enterScratch();
    if (!arrival.first) return;
    const seed = takeEddaSeed();
    if (seed) {
      setText(seed.text);
      if (seed.title) setTitle(seed.title);
      drafts.offerScratch(false);
      return;
    }
    const own = arrival.own;
    if (own && own.text.trim() !== '') {
      setTitle((current) => own.title || current);
      setText(own.text);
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
  const docStats = useMemo(() => stats(debouncedText), [debouncedText]);
  const headings = useMemo(() => outline(debouncedText), [debouncedText]);
  const bytes = useMemo(() => new TextEncoder().encode(debouncedText).length, [debouncedText]);

  const liveThreshold = config.livePreviewMaxKb * 1024;
  const overLiveThreshold = bytes > liveThreshold;
  const manualMode = pinnedManual || overLiveThreshold;
  const maxBytes = config.maxDocKb * 1024;
  const overCap = maxBytes !== null && bytes > maxBytes;

  // Preview is mounted whenever it can be seen. On a phone (single layout) it is
  // truly unmounted while editing — zero render/memory cost per owner spec.
  const previewVisible = layout === 'single' ? pane === 'preview' : true;
  const editorVisible = layout === 'single' ? pane === 'edit' : true;
  // Bifrost's own render runs only while its surface shows: with GitHub's
  // surface up it pauses, and renders once when the visitor switches back.
  const localVisible = previewVisible && surface === 'bifrost';

  // One-shot render when the preview appears or the mode flips (pin/threshold).
  useEffect(() => {
    if (localVisible) renderNow(textRef.current);
  }, [localVisible, manualMode, renderNow]);

  // Live incremental updates: ~200ms idle debounce inside rAF, so typing never
  // does synchronous render work. Skipped entirely in manual mode.
  useEffect(() => {
    if (!localVisible || manualMode) return;
    let raf = 0;
    const timer = window.setTimeout(() => {
      raf = requestAnimationFrame(() => renderNow(text));
    }, 200);
    return () => {
      window.clearTimeout(timer);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [text, localVisible, manualMode, renderNow]);

  const previewStale = manualMode && localVisible && text !== renderedRef.current;

  // GitHub's render belongs to the document it was made from: any change of
  // document forgets it, and stops one in flight. The one exception is saving
  // this unsaved document, which gives it an id but leaves it the same text;
  // `save` names that id here. Back from the unsaved editor to a saved
  // document is also "no id → an id", and must forget it (Codex on #140).
  const { reset: resetGithub } = github;
  const renderedDocId = useRef(docId);
  const savedFromScratch = useRef<string | null>(null);
  useEffect(() => {
    const previous = renderedDocId.current;
    renderedDocId.current = docId;
    if (previous === docId) return;
    const justSaved = previous === null && docId !== null && savedFromScratch.current === docId;
    savedFromScratch.current = null;
    if (!justSaved) resetGithub();
  }, [docId, resetGithub]);

  // Approximate scroll sync (editor → preview), percentage-based, toggleable,
  // onto whichever surface shows.
  useEffect(() => {
    if (!syncScroll || layout === 'single' || !previewVisible || !editorVisible) return;
    const scroller = editorRef.current?.scrollerElement();
    const preview = surface === 'github' ? githubScroller : previewRef.current;
    if (!scroller || !preview) return;
    const onScroll = () => {
      const max = scroller.scrollHeight - scroller.clientHeight;
      const pct = max > 0 ? scroller.scrollTop / max : 0;
      preview.scrollTop = pct * (preview.scrollHeight - preview.clientHeight);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [syncScroll, layout, previewVisible, editorVisible, phase, html, surface, githubScroller]);

  // GitHub's surface could not be fetched: back to Bifrost's, and the next
  // switch tries again with a fresh chunk.
  const githubChunkFailed = useCallback((error: Error) => {
    log.warn(`edda: the github preview's chunk could not be loaded: ${error.message}`, {
      module: 'edda',
    });
    setSurface('bifrost');
    setGithubSurface(() => lazyGithubPreview());
    setNotice({
      kind: 'danger',
      message: "The GitHub preview couldn't load. Check the connection and try again.",
    });
  }, []);

  // The one request: a press, with the live buffer, never a debounced copy.
  const renderWithGithub = () => void github.render(textRef.current);

  // While local edits and a newer server copy disagree, nothing is saved
  // until the person picks one: Save would overwrite the server's.
  const canSave = !overCap && !saving && (snapshot === null || dirty) && !drafts.conflict;

  const ok = (message: string) => setNotice({ kind: 'ok', message });
  const fail = (message: string) => setNotice({ kind: 'danger', message });

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      if (docId === null) {
        const doc = await saveEdda({ name: title, content: text });
        // Saved: this tab's scratch draft has done its job.
        drafts.saved(doc, 'scratch');
        // The same document with an id now: GitHub's render of it stays.
        savedFromScratch.current = doc.id;
        setDocId(doc.id);
        setTitle(doc.name);
        setSnapshot({ title: doc.name, text: doc.content });
        setPhase('saved');
        navigate(`/edda/${doc.slug}`, { replace: true });
        ok('Edda saved');
      } else {
        const doc = await updateEdda(docId, { name: title, content: text });
        drafts.saved(doc, 'doc');
        setTitle(doc.name);
        setSnapshot({ title: doc.name, text: doc.content });
        if (slug && doc.slug !== slug) navigate(`/edda/${doc.slug}`, { replace: true });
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

  const cmd = (command: MarkdownCommand) =>
    editorRef.current?.applyEdit((current) => runCommand(command, current));

  const onEditorKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const map: Record<string, MarkdownCommand> = { b: 'bold', i: 'italic', k: 'link' };
    const command = map[event.key.toLowerCase()];
    if (command) {
      event.preventDefault();
      cmd(command);
    }
  };

  const importText = async (name: string, content: string, sizeBytes: number) => {
    const maxBytes = config.maxDocKb * 1024;
    if (maxBytes !== null && sizeBytes > maxBytes) {
      fail(`That file is over the ${formatBytes(maxBytes)} limit.`);
      return;
    }
    setText(content);
    const base = name.replace(/\.(md|markdown|txt)$/i, '').trim();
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
  const importRules = importRulesFor('edda', config.maxDocKb * 1024, { readme: true });

  const onDrop = async (event: DragEvent) => {
    event.preventDefault();
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    if (!editorAccepts('edda', file.name)) {
      fail('Only .md / .markdown / .txt files can be dropped here.');
      return;
    }
    await importText(file.name, await file.text(), file.size);
  };

  // Hand-off, not an import (PLAN-25): the Brotli page reads this seed once on
  // mount and compresses it straight away, so no feature imports another. The
  // live buffer is sent, never the debounced copy the toolbar's disabled state
  // is derived from — a snapshot 300ms old is not what the user is looking at.
  const compressWithBrotli = () => {
    putBrotliSeed({ text, sourceLabel: 'Edda' });
    hubNavigate(navigate, '/brotli');
  };

  const fileName = fileNameFor(title, 'edda', '.md');
  const downloadDocument = () => saveText(text, fileName, 'text/markdown');

  const copyDocument = async () => {
    if (await copyText(text)) ok('Markdown copied');
    else fail('Copy was blocked by the browser.');
  };

  // Both exports go through the same document builder, which is async since
  // PLAN-20 — it draws the diagrams before inlining them.
  const exportHtml = async () => {
    setExporting('html');
    try {
      saveText(
        await exportHtmlDocument(title, text),
        fileNameFor(title, 'edda', '.html'),
        'text/html',
      );
    } catch (error) {
      log.reportError('exporting an edda to html failed', error, { module: 'edda' });
      fail('Export failed — the document could not be built.');
    } finally {
      setExporting(null);
    }
  };

  const exportPdf = async () => {
    setExporting('pdf');
    try {
      const html = await exportHtmlDocument(title, text);
      if (!(await printDocument(html))) fail('Printing was blocked by the browser.');
    } catch (error) {
      log.reportError('exporting an edda to pdf failed', error, { module: 'edda' });
      fail('Export failed — the document could not be built.');
    } finally {
      setExporting(null);
    }
  };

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

  const writeFromSlug = () => {
    drafts.reset();
    setPhase('new');
    setDocId(null);
    setSnapshot(null);
    setText('');
    setTitle(slug ? titleFromSlug(slug) || relicTitle() : relicTitle());
    navigate('/edda', { replace: true });
  };

  // A blank buffer without leaving the page. Once a document is saved the
  // editor is bound to its slug, and reloading /edda/<slug> correctly re-opens
  // that same document — so the only way to start another one was to leave
  // Ollivanders and come back in. This is the same reset the 404 does, with a
  // generated title instead of a slug-derived one, and it *pushes* the scratch
  // URL rather than replacing it, so Back returns to the document.
  const startNew = () => {
    if (dirty && !window.confirm('Start a new edda? Unsaved changes to this one are lost.')) return;
    // New discards this workspace's unsaved buffer, so its draft goes with it:
    // only this tab's, and only this workspace's. Leaving a saved document
    // for the scratch editor brings back this tab's scratch draft, if any.
    drafts.clear();
    drafts.reset();
    github.reset();
    setPhase('new');
    setDocId(null);
    setSnapshot(null);
    setText('');
    setTitle(relicTitle());
    setNotice(null);
    // A phone opens `/edda/:slug` in Preview; a new document is there to be
    // written, so it lands on the editor the way a fresh visit does.
    setPane('edit');
    if (slug) navigate('/edda');
  };

  const jumpToHeading = (offset: number, id: string, index: number) => {
    if (layout === 'single') {
      setPane('edit');
      window.setTimeout(() => editorRef.current?.gotoOffset(offset), 0);
    } else {
      editorRef.current?.gotoOffset(offset);
      // GitHub's headings carry none of Bifrost's ids: by position, then text.
      const target =
        surface === 'github'
          ? githubScroller && outlineTarget(githubScroller, index, headings)
          : previewRef.current?.querySelector(`#${CSS.escape(id)}`);
      target?.scrollIntoView({ block: 'start' });
    }
  };

  if (phase === 'loading' || !ready) {
    return <div className="page-loading caption">Opening the manuscript…</div>;
  }

  if (phase === 'notfound') {
    return (
      <>
        <div className="page-head">
          <div>
            <span className="eyebrow eyebrow--amber">the eddas · written to be read later</span>
            <h2>This edda was never written</h2>
            <p>…or its pages have scattered. No manuscript answers to “{slug}”.</p>
          </div>
        </div>
        <Card>
          <div className="rune-404">
            <p className="rune-404__glyph" aria-hidden="true">
              ᛖᛞᛞᚨ᛫ᛚᛟᛊᛏ
            </p>
            <div className="row">
              <Button onClick={writeFromSlug}>Write it now</Button>
              <Button variant="ghost" onClick={() => hubNavigate(navigate, '/pensieve?type=edda')}>
                Back to the Pensieve
              </Button>
            </div>
          </div>
        </Card>
      </>
    );
  }

  // The pane's header leads with this on either surface (PLAN-46).
  const surfaceSwitch = (
    <div className="rune-viewtoggle edda-surfacetoggle" role="group" aria-label="Preview surface">
      {(['bifrost', 'github'] as const).map((each) => (
        <button
          key={each}
          type="button"
          aria-pressed={surface === each}
          className={`rune-viewtoggle__btn${surface === each ? ' is-active' : ''}`}
          title={
            each === 'github'
              ? 'Show the document as GitHub renders it (sends nothing until you press Render)'
              : "Bifrost's live preview"
          }
          onClick={() => setSurface(each)}
        >
          {each === 'github' ? 'GitHub' : 'Bifrost'}
        </button>
      ))}
    </div>
  );
  const preview = (
    <MarkdownPreview
      ref={previewRef}
      html={html}
      className={layout === 'split' ? 'md-preview--pane' : undefined}
    />
  );
  const editor = (
    <div
      className="edda-editor"
      onKeyDownCapture={onEditorKeyDown}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => void onDrop(event)}
    >
      <JsonEditor
        ref={editorRef}
        value={text}
        onChange={setText}
        mode="markdown"
        height="100%"
        placeholder={EDITOR_PLACEHOLDER}
      />
    </div>
  );

  return (
    <>
      <div className="page-head edda-head">
        <div>
          <span className="eyebrow eyebrow--amber">the eddas · written to be read later</span>
          <h2>
            <input
              className="rune-title"
              value={title}
              maxLength={80}
              aria-label="Document title"
              onChange={(event) => setTitle(event.target.value)}
            />
          </h2>
          <p>Write Markdown with a live preview. The title names your download.</p>
        </div>
        <div className="rune-head-actions">
          <Button variant="ghost" onClick={startNew} disabled={saving} title="Start a new edda">
            New
          </Button>
          <Button onClick={() => void save()} disabled={!canSave}>
            {saving ? 'Saving…' : docId === null ? 'Save to Pensieve' : dirty ? 'Save' : 'Saved'}
          </Button>
          <Button
            variant="ghost"
            onClick={downloadDocument}
            disabled={blank}
            title={`Download ${fileName}`}
          >
            Download
          </Button>
          <Button variant="ghost" onClick={() => hubNavigate(navigate, '/pensieve?type=edda')}>
            Pensieve
          </Button>
        </div>
      </div>

      <div className="stack edda-workspace-wrap">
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
            This document is {formatBytes(bytes)} — past the {formatBytes(maxBytes)} limit. Editing
            still works, but it cannot be saved.
          </Toast>
        )}

        <Card>
          <div className="edda-toolbar" role="toolbar" aria-label="Formatting">
            <div className="edda-toolbar__group">
              {COMMANDS.map((item) => (
                <button
                  key={item.command}
                  type="button"
                  className="edda-tool"
                  title={item.title}
                  aria-label={item.title}
                  onClick={() => cmd(item.command)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <div className="edda-toolbar__group edda-toolbar__group--end">
              <Button size="sm" variant="ghost" onClick={() => editorRef.current?.openSearch()}>
                Find
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setShowOutline((v) => !v)}>
                Outline
              </Button>
              <Button size="sm" variant="ghost" onClick={() => fileInputRef.current?.click()}>
                Import
              </Button>
              <Button
                ref={fromUrl.buttonRef}
                size="sm"
                variant="ghost"
                title="Import a Markdown file or a README from a GitHub link"
                onClick={fromUrl.show}
              >
                From URL
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={exporting !== null}
                onClick={() => void exportHtml()}
              >
                {exporting === 'html' ? '…' : '.html'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={exporting !== null}
                title="Print to PDF"
                onClick={() => void exportPdf()}
              >
                {exporting === 'pdf' ? '…' : '.pdf'}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void copyDocument()}>
                Copy
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={text.trim() === ''}
                title="Send this document to the Brotli page and compress it"
                onClick={compressWithBrotli}
              >
                Brotli
              </Button>
            </div>
          </div>

          {layout === 'single' && (
            <div className="rune-viewtoggle edda-panetoggle" role="group" aria-label="Pane">
              <button
                type="button"
                className={`rune-viewtoggle__btn${pane === 'edit' ? ' is-active' : ''}`}
                onClick={() => setPane('edit')}
              >
                Edit
              </button>
              <button
                type="button"
                className={`rune-viewtoggle__btn${pane === 'preview' ? ' is-active' : ''}`}
                onClick={() => setPane('preview')}
              >
                Preview
              </button>
            </div>
          )}

          <div
            className={`edda-workspace edda-workspace--${layout}`}
            style={
              layout === 'split' ? ({ '--edda-ratio': ratio } as React.CSSProperties) : undefined
            }
          >
            {showOutline && headings.length > 0 && (
              <nav className="edda-outline" aria-label="Document outline">
                <p className="edda-outline__title caption">Outline</p>
                <ul>
                  {headings.map((heading, index) => (
                    <li
                      key={`${heading.id}-${index}`}
                      style={{ paddingLeft: `${(heading.depth - 1) * 0.75}rem` }}
                    >
                      <button
                        type="button"
                        onClick={() => jumpToHeading(heading.offset, heading.id, index)}
                      >
                        {heading.text || '(untitled)'}
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            )}

            <div className="edda-panes" ref={panesRef}>
              {editorVisible && editor}
              {layout === 'split' && (
                <div
                  className="edda-divider"
                  role="separator"
                  aria-label="Resize panes"
                  aria-orientation="vertical"
                  {...dividerProps}
                />
              )}
              {previewVisible && (
                <div className="edda-preview-wrap">
                  {surface === 'bifrost' ? (
                    <>
                      <div className="edda-pane-head">
                        {surfaceSwitch}
                        {previewStale && (
                          <div className="edda-pane-head__end">
                            <span className="caption">
                              {overLiveThreshold
                                ? 'Large document — live preview is off.'
                                : 'Preview paused.'}
                            </span>
                            <Button size="sm" onClick={() => renderNow(text)}>
                              Refresh preview
                            </Button>
                          </div>
                        )}
                      </div>
                      {preview}
                    </>
                  ) : (
                    <ChunkBoundary onChunkError={githubChunkFailed}>
                      <Suspense
                        fallback={
                          <div className="edda-pane-head">
                            {surfaceSwitch}
                            <span className="edda-pane-head__end caption">
                              Loading the GitHub preview…
                            </span>
                          </div>
                        }
                      >
                        <GithubSurface
                          github={github}
                          text={text}
                          onRender={renderWithGithub}
                          switcher={surfaceSwitch}
                          scrollRef={setGithubScroller}
                        />
                      </Suspense>
                    </ChunkBoundary>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="edda-status" aria-live="polite">
            <span className="caption">
              {docStats.words} {docStats.words === 1 ? 'word' : 'words'} · {docStats.chars} chars ·{' '}
              {docStats.readingMinutes === 0 ? '—' : `${docStats.readingMinutes} min read`}
            </span>
            <span className="caption">
              {formatBytes(bytes)}
              {maxBytes !== null && ` / ${formatBytes(maxBytes)}`}
            </span>
            {docId !== null && (
              <span className="caption">{dirty ? 'Unsaved changes' : 'Kept in the library'}</span>
            )}
            <label className="edda-status__toggle caption">
              <input
                type="checkbox"
                checked={pinnedManual}
                onChange={(event) => setPinnedManual(event.target.checked)}
              />
              Manual preview
            </label>
            {layout !== 'single' && (
              <label className="edda-status__toggle caption">
                <input
                  type="checkbox"
                  checked={syncScroll}
                  onChange={(event) => setSyncScroll(event.target.checked)}
                />
                Sync scroll
              </label>
            )}
          </div>
        </Card>

        <div className="edda-soon caption">Coming soon: {COMING_SOON.join(' · ')}</div>

        {notice && <Toast kind={notice.kind}>{notice.message}</Toast>}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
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
        linkPath={EDITOR_FILES.edda.path}
      />
    </>
  );
}
