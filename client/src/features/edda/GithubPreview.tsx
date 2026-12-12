import { useCallback, type MouseEvent, type Ref } from 'react';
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
 * Nothing here sends anything by itself. The one request is the visitor's
 * press of Render; switching to this surface, typing and opening a document
 * never make one. The disclosure is always on the surface, so there is no
 * consent to remember. The render state lives in `useGithubRender`, which
 * Edda's page owns, so it survives this component unmounting (a phone's
 * Edit/Preview toggle) and goes when the page does.
 */

export const GITHUB_DISCLOSURE =
  "Render with GitHub sends this document's text to GitHub's Markdown API. GitHub sees your IP address and the text, and images in the render load through GitHub. Bifrost stores none of it.";

export const GITHUB_ABOUT =
  "Rendered by GitHub's Markdown API in comment style: a single line break shows as a break here, where a .md file on github.com joins the lines. github.com adds math, diagrams and mentions with scripts of its own, so a page there can differ. Relative links and images are not resolved.";

export interface GithubPreviewProps {
  github: GithubRender;
  /** The live buffer, to tell a render that is out of date. */
  text: string;
  /** Render the live buffer now. */
  onRender: () => void;
  /** The scrolling box, for the outline's jump and scroll sync. */
  scrollRef?: Ref<HTMLDivElement>;
}

export function GithubPreview({ github, text, onRender, scrollRef }: GithubPreviewProps) {
  const { status, html, renderedText, rate, error } = github;
  const loading = status === 'loading';
  const stale = html !== null && renderedText !== text;
  // Re-rendering an unchanged document would spend the budget for nothing.
  const canRender = !loading && (html === null || stale || status === 'error');

  const state = loading
    ? 'Asking GitHub…'
    : html === null
      ? 'Nothing is sent until you press Render with GitHub.'
      : stale
        ? 'Edited since this render.'
        : 'Rendered by GitHub.';
  const budget = rate ? budgetLine(rate) : null;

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
      <div className="edda-preview-notice gh-preview__bar">
        <div className="gh-preview__status" aria-live="polite">
          <span className="caption">{state}</span>
          {budget && <span className="caption">{budget}</span>}
        </div>
        <Button size="sm" onClick={onRender} disabled={!canRender}>
          {loading ? 'Rendering…' : html === null ? 'Render with GitHub' : 'Render again'}
        </Button>
      </div>
      {status === 'error' && error && (
        <p className="gh-preview__error" role="alert">
          {error}
        </p>
      )}
      <div ref={scrollRef} className="gh-preview__scroll" onClick={onClick}>
        <div className="gh-preview__notes">
          {html === null && (
            <p className="gh-preview__lead">See this document as GitHub renders it.</p>
          )}
          <p className="caption">{GITHUB_DISCLOSURE}</p>
          {html !== null && <p className="caption">{GITHUB_ABOUT}</p>}
        </div>
        {html !== null && (
          <MarkdownPreview surface="github" html={html} className="gh-preview__body" />
        )}
      </div>
    </div>
  );
}
