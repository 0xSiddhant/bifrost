import { useCallback, type MouseEvent, type ReactNode, type Ref } from 'react';
import type { RateInfo } from '../../core/github/request';
import { Button } from '../../core/ui/Button';
import { budgetLine } from '../../core/ui/ImportFromUrl';
import { MarkdownPreview } from '../../core/ui/MarkdownPreview';
import { findFragmentTarget } from './githubAnchors';
import type { GithubRender } from './useGithubRender';
// GitHub's own look, and this surface's frame: both load with this chunk only.
import './github-markdown.css';
import './github-preview.css';

/**
 * Edda's GitHub surface (PLAN-46): the document as GitHub's Markdown API
 * renders it, in GitHub's own look. Lazy, so neither Edda's chunk nor the
 * first load carries GitHub's stylesheet.
 *
 * It fills the preview pane's frame: a header (the page's Bifrost | GitHub
 * switch, then this surface's state, budget and action), GitHub's render, and
 * a footer that always says what a render sends. Before the first render the
 * pane holds one call to action instead.
 *
 * Nothing here sends anything by itself. The one request is the visitor's
 * press of Render; switching to this surface, typing and opening a document
 * never make one. The disclosure is always on the surface, so there is no
 * consent to remember. The render state lives in `useGithubRender`, which
 * Edda's page owns, so it survives this component unmounting (a phone's
 * Edit/Preview toggle) and goes when the page does.
 */

export const GITHUB_DISCLOSURE =
  "Render sends this document's text to GitHub's Markdown API: GitHub sees it and your IP address, and images load through GitHub. Bifrost stores none of it.";

export const GITHUB_ABOUT =
  "This is GitHub's Markdown API, in comment style: a single line break shows as a break here, where a .md file on github.com joins the lines. github.com adds math, diagrams and mentions with scripts of its own, so a page there can differ. Relative links and images are not resolved, as there is no repository to resolve them against.";

export interface GithubPreviewProps {
  github: GithubRender;
  /** The live buffer, to tell a render that is out of date. */
  text: string;
  /** Render the live buffer now. */
  onRender: () => void;
  /** The page's Bifrost | GitHub switch, which leads the pane's header. */
  switcher: ReactNode;
  /** The scrolling box, for the outline's jump and scroll sync. */
  scrollRef?: Ref<HTMLDivElement>;
}

const clock = (at: Date) =>
  `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;

/**
 * The budget in the header's few words: what is counted, what is left, and
 * when GitHub refills it ("59 of 60 GitHub requests left · resets 17:05").
 * The reset is left off when GitHub sent none; the full sentence is the
 * tooltip.
 */
export function shortBudget(rate: RateInfo | null): string | null {
  if (!rate || rate.remaining === null) return null;
  const reset =
    rate.resetAt && !Number.isNaN(rate.resetAt.getTime()) ? `resets ${clock(rate.resetAt)}` : null;
  if (rate.remaining === 0) return `No GitHub requests left · ${reset ?? 'resets within the hour'}`;
  const left =
    rate.limit === null
      ? `${rate.remaining} GitHub ${rate.remaining === 1 ? 'request' : 'requests'} left`
      : `${rate.remaining} of ${rate.limit} GitHub requests left`;
  return reset ? `${left} · ${reset}` : left;
}

export function GithubPreview({ github, text, onRender, switcher, scrollRef }: GithubPreviewProps) {
  const { status, html, renderedText, renderedAt, rate, error } = github;
  const loading = status === 'loading';
  const stale = html !== null && renderedText !== text;
  const failed = status === 'error';
  // Re-rendering an unchanged document would spend the budget for nothing, so
  // the header offers Render again only when there is something new to send.
  const offerAgain = html !== null && !loading && (stale || failed);

  const budget = shortBudget(rate);
  const at = renderedAt ? clock(renderedAt) : null;
  const state: { tone: 'busy' | 'ok' | 'stale' | 'fail'; label: string } | null = loading
    ? { tone: 'busy', label: 'Rendering…' }
    : html === null
      ? null
      : failed
        ? { tone: 'fail', label: 'Render failed' }
        : stale
          ? { tone: 'stale', label: 'Edited since this render' }
          : { tone: 'ok', label: 'Up to date' };

  // GitHub's in-page links do not use the ids its HTML carries; find their
  // target here and scroll to it, and never move the page's own URL.
  const onClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    const link = target?.closest('a[href^="#"]');
    if (!link || !event.currentTarget.contains(link)) return;
    event.preventDefault();
    const raw = (link.getAttribute('href') ?? '').slice(1);
    let fragment = raw;
    try {
      fragment = decodeURIComponent(raw);
    } catch {
      // Ordinary input: a malformed escape is looked up as written.
    }
    findFragmentTarget(event.currentTarget, fragment)?.scrollIntoView({ block: 'start' });
  }, []);

  return (
    <div className="gh-preview">
      {/* The state sits beside the switch it belongs to; the budget and the
          action take the rest of the row, or a row of their own on a phone. */}
      <div className="edda-pane-head">
        {switcher}
        <span className="gh-head-state" aria-live="polite">
          {state && (
            <span
              className={`gh-state gh-state--${state.tone}`}
              title={at ? `Rendered by GitHub at ${at}` : undefined}
            >
              {state.label}
            </span>
          )}
        </span>
        <div className="gh-head-meta" aria-live="polite">
          {budget && rate && (
            <span className="caption gh-budget" title={budgetLine(rate) ?? undefined}>
              {budget}
            </span>
          )}
          {offerAgain && (
            <Button size="sm" onClick={onRender}>
              Render again
            </Button>
          )}
        </div>
      </div>

      {failed && error && (
        <p className="gh-preview__error" role="alert">
          {error}
        </p>
      )}

      <div ref={scrollRef} className="gh-preview__scroll" onClick={onClick}>
        {html !== null ? (
          <MarkdownPreview surface="github" html={html} className="gh-preview__body" />
        ) : (
          <div className="gh-empty">
            <p className="gh-empty__title">See it the way GitHub renders it</p>
            <p className="gh-empty__text">
              GitHub&rsquo;s own Markdown engine renders this document in GitHub&rsquo;s look, so
              tables, task lists and callouts can be checked against the real thing.
            </p>
            <Button onClick={onRender} disabled={loading}>
              {loading ? 'Rendering…' : 'Render with GitHub'}
            </Button>
            <p className="caption">Nothing is sent until you press it.</p>
          </div>
        )}
      </div>

      <div className="gh-preview__foot">
        <p className="caption">{GITHUB_DISCLOSURE}</p>
        <details className="gh-preview__about">
          <summary>How it differs from github.com</summary>
          <p className="caption">{GITHUB_ABOUT}</p>
        </details>
      </div>
    </div>
  );
}
