import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import { copyText } from '../copy';
import { formatBytes } from '../format';
import { log } from '../log';
import {
  ImportRefusal,
  loadGistEntry,
  resolveGithubUrl,
  type GistEntry,
  type ImportOutcome,
  type ImportRules,
} from '../github/import';
import { GithubError, resetPhrase, type RateInfo } from '../github/request';
import { parseGithubUrl } from '../github/url';
import { Button } from './Button';
import { Modal } from './Modal';
import './import-from-url.css';

/**
 * From URL (PLAN-45): one dialog for Runestone, Edda, Groot and Atlas. The
 * visitor pastes a GitHub file, Gist or (Edda) repository link; the browser
 * fetches it from GitHub directly, and the editor's own import funnel gets a
 * `File`, exactly as from the picker. Nothing is requested until Load.
 *
 * `Modal` has no Escape key or focus handling, and the features that use it
 * rely on that, so this dialog adds its own: focus goes to the link on open,
 * Esc closes, and focus returns to the From URL button.
 */

export interface ImportFromUrlProps {
  open: boolean;
  onClose: () => void;
  rules: ImportRules;
  /**
   * The editor's own import path: cap, title, format, toast. Called once, then
   * the dialog closes; if it throws, the dialog stays open and says so.
   */
  onImport: (file: File) => void | Promise<void>;
  /** Prefill from `?from=`; the dialog requests nothing until Load is pressed. */
  initialUrl?: string;
  /** Where focus goes when the dialog closes: the From URL button. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** The editor's unsaved route, for Copy link (`/runestone`). */
  linkPath?: string;
  /** Tests stand in for GitHub here. */
  fetchImpl?: typeof fetch;
}

export const PRIVACY_LINE =
  "Fetched straight from GitHub by your browser. Bifrost's server is not involved; GitHub sees your IP address and which file you asked for.";

type Pick = Extract<ImportOutcome, { kind: 'pick' }>;

/** A Gist entry with neither its text nor a fetchable address is listed, off. */
const importable = (entry: GistEntry) => entry.text !== null || entry.rawUrl !== null;

interface Failure {
  message: string;
  href: string | null;
}

/** "57 of 60 GitHub requests left this hour" — or none left, and when that changes. */
export function budgetLine(rate: RateInfo): string | null {
  if (rate.remaining === null) return null;
  if (rate.remaining === 0) return `No GitHub requests left this hour. ${resetPhrase(rate)}.`;
  const of = rate.limit === null ? '' : ` of ${rate.limit}`;
  const noun = rate.remaining === 1 && rate.limit === null ? 'request' : 'requests';
  return `${rate.remaining}${of} GitHub ${noun} left this hour on this network.`;
}

/** The link that opens this editor with the dialog prefilled. */
export function fromLink(origin: string, path: string, url: string): string {
  const trimmed = url.trim();
  const absolute = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return `${origin}${path}?from=${encodeURIComponent(absolute)}`;
}

export function ImportFromUrl({
  open,
  onClose,
  rules,
  onImport,
  initialUrl,
  returnFocusRef,
  linkPath,
  fetchImpl,
}: ImportFromUrlProps) {
  const inputId = useId();
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef<AbortController | null>(null);
  const [url, setUrl] = useState(initialUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [rate, setRate] = useState<RateInfo | null>(null);
  const [copied, setCopied] = useState(false);

  // A fresh dialog each time it opens: the link it was given, nothing else.
  // Focus moves into it, and back to the button that opened it on close.
  useEffect(() => {
    if (!open) return;
    setUrl(initialUrl ?? '');
    // A Load cut short by a close never reached its own reset.
    setBusy(false);
    setFailure(null);
    setPick(null);
    setSelected(null);
    setCopied(false);
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
      const target = returnFocusRef?.current ?? before;
      if (target?.isConnected) target.focus();
    };
  }, [open]);

  const close = () => {
    inFlight.current?.abort();
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(id);
  }, [copied]);

  const parses = parseGithubUrl(url).ok;

  /**
   * The editor takes the file; the dialog's work is done. If the editor itself
   * throws, GitHub did its part: the dialog stays open and says so.
   */
  const finish = async (file: File, signal: AbortSignal) => {
    try {
      await onImport(file);
    } catch (error) {
      log.error(
        `github import: the editor could not open the file (${error instanceof Error ? error.name : typeof error})`,
        { module: 'github' },
      );
      if (!signal.aborted) {
        setFailure({ message: "The editor couldn't open that file.", href: null });
      }
      return;
    }
    onClose();
  };

  const fail = (error: unknown, signal: AbortSignal) => {
    // The dialog closed (or a newer Load started): nobody is waiting for this.
    if (signal.aborted) return;
    if (error instanceof GithubError) {
      // Kind and status only: never the link, owner, repository or path, so a
      // private repository's name cannot reach the hub's log archive.
      log.warn(`github import failed: ${error.kind}${error.status ? ` (${error.status})` : ''}`, {
        module: 'github',
      });
      if (error.rate) setRate(error.rate);
      setFailure({ message: error.message, href: null });
      return;
    }
    if (error instanceof ImportRefusal) {
      // A refusal is the editor's rule doing its job (a wrong type, a folder
      // link): the visitor is told, and there is nothing to report. One that
      // follows an answer (a Gist with nothing to open) still spent a request.
      if (error.rate) setRate(error.rate);
      setFailure({ message: error.message, href: error.href });
      return;
    }
    log.error(`github import: unexpected ${error instanceof Error ? error.name : typeof error}`, {
      module: 'github',
    });
    setFailure({ message: "Something went wrong reading GitHub's answer.", href: null });
  };

  const run = async (work: (signal: AbortSignal) => Promise<void>) => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setBusy(true);
    setFailure(null);
    try {
      await work(controller.signal);
    } catch (error) {
      fail(error, controller.signal);
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setBusy(false);
      }
    }
  };

  const load = () =>
    run(async (signal) => {
      const outcome = await resolveGithubUrl(url, rules, fetchImpl, signal);
      if (signal.aborted) return;
      if (outcome.rate) setRate(outcome.rate);
      if (outcome.kind === 'file') {
        await finish(outcome.file, signal);
        return;
      }
      setPick(outcome);
      // The linked file if it can be imported here, else the first that can.
      const hinted = outcome.entries.find(
        (entry) => entry.name === outcome.preselect && importable(entry),
      );
      setSelected((hinted ?? outcome.entries.find(importable))?.name ?? null);
    });

  const importChosen = () =>
    run(async (signal) => {
      const entry = pick?.entries.find((candidate) => candidate.name === selected);
      if (!pick || !entry) return;
      const file = await loadGistEntry(entry, rules, fetchImpl, signal, pick.gistUrl);
      if (signal.aborted) return;
      await finish(file, signal);
    });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (pick) void importChosen();
    else if (url.trim() !== '') void load();
  };

  const copyLink = async () => {
    if (!parses) return;
    const link = fromLink(window.location.origin, linkPath ?? window.location.pathname, url);
    if (await copyText(link)) {
      setCopied(true);
    } else {
      setFailure({ message: 'Copy was blocked by the browser.', href: null });
    }
  };

  const budget = rate ? budgetLine(rate) : null;
  const linkKinds = rules.readme
    ? 'A file on GitHub, a Gist, or a repository or folder for its README'
    : 'A file on GitHub (its page or its raw link), or a Gist';

  return (
    <Modal open={open} title="Import from a GitHub link" onClose={close}>
      <form className="ifu" onSubmit={submit} noValidate>
        <div className="field">
          <label className="field__label" htmlFor={inputId}>
            GitHub link
          </label>
          <input
            ref={inputRef}
            id={inputId}
            className="field__input ifu__input"
            type="url"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="https://github.com/owner/repo/blob/main/file"
            aria-describedby={hintId}
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
              // A Load still running was for the old link: its answer must
              // not open a file or a Gist list under the new one.
              if (inFlight.current) {
                inFlight.current.abort();
                inFlight.current = null;
                setBusy(false);
              }
              // What was said, and the Gist's list, described the old link.
              setFailure(null);
              setPick(null);
              setSelected(null);
            }}
          />
          <p id={hintId} className="caption ifu__hint">
            {linkKinds}. {rules.editor} opens {rules.acceptsLabel}.
          </p>
        </div>

        {pick && (
          <fieldset className="ifu__gist">
            <legend className="ifu__legend">Choose a file from this Gist</legend>
            {pick.entries.map((entry) => {
              const on = importable(entry);
              return (
                <label key={entry.name} className={`ifu__entry${on ? '' : ' ifu__entry--off'}`}>
                  <input
                    type="radio"
                    name="ifu-gist-file"
                    value={entry.name}
                    checked={selected === entry.name}
                    disabled={!on}
                    onChange={() => setSelected(entry.name)}
                  />
                  <span className="ifu__entry-name mono">{entry.name}</span>
                  <span className="caption">
                    {formatBytes(entry.sizeBytes)}
                    {entry.language ? ` · ${entry.language}` : ''}
                    {on ? '' : ' · too large to import here'}
                  </span>
                </label>
              );
            })}
            {pick.entries.some((entry) => !importable(entry)) && (
              <a className="caption ifu__link" href={pick.gistUrl} target="_blank" rel="noreferrer">
                Open the Gist on GitHub
              </a>
            )}
          </fieldset>
        )}

        {failure && (
          <p className="ifu__failure" role="alert">
            {failure.message}
            {failure.href && (
              <>
                {' '}
                <a className="ifu__link" href={failure.href} target="_blank" rel="noreferrer">
                  Open it on GitHub
                </a>
              </>
            )}
          </p>
        )}

        <div className="row ifu__actions">
          <Button
            type="submit"
            disabled={busy || url.trim() === '' || (pick !== null && selected === null)}
          >
            {busy ? 'Loading…' : pick ? 'Import file' : 'Load'}
          </Button>
          <Button
            variant="ghost"
            disabled={!parses}
            title="Copy a link that opens this editor with this GitHub link filled in"
            onClick={() => void copyLink()}
          >
            {copied ? 'Link copied' : 'Copy link'}
          </Button>
        </div>

        {budget && (
          <p className="caption ifu__budget" aria-live="polite">
            {budget}
          </p>
        )}
        <p className="caption ifu__privacy">{PRIVACY_LINE}</p>
      </form>
    </Modal>
  );
}
