import { useCallback, useEffect, useRef, useState } from 'react';
import { formatBytes } from '../../core/format';
import {
  decodeUtf8,
  GITHUB_MESSAGES,
  GithubError,
  githubRequest,
  type RateInfo,
} from '../../core/github/request';
import { log } from '../../core/log';
import { prepareGithubHtml } from '../../core/markdown';

/**
 * Edda's GitHub render (PLAN-46): the document's text sent to GitHub's
 * Markdown API on a press, never otherwise, and the answer kept in this
 * page's memory only. No draft, no save and no log ever holds the text or
 * GitHub's HTML.
 *
 * The request is `POST /markdown` with `{ text, mode: "gfm" }`, GitHub's
 * comment style. The PLAN-46 spike found that README style (`markdown`, the
 * plan's first choice, and the raw endpoint, which renders the same) leaves
 * task lists and callouts unrendered, the very things a visitor checks here;
 * the owner chose comment style, which renders them but breaks lines at every
 * newline in a paragraph (the surface says so). JSON is not a CORS-safelisted
 * type, so the browser preflights it once.
 */

/** GitHub renders at most 400 KB (the spike: 409,600 bytes passed, one more did not). */
export const GITHUB_RENDER_MAX_BYTES = 400 * 1024;

/** A render this large would freeze the pane: refused as too large to show. */
export const GITHUB_RENDER_MAX_RESPONSE_BYTES = 6 * 1024 * 1024;

export type GithubRenderStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface GithubRenderState {
  status: GithubRenderStatus;
  /** The last successful render, kept through a failed re-render. */
  html: string | null;
  /** The text `html` was rendered from: the live buffer at the press. */
  renderedText: string | null;
  /** When `html` arrived. */
  renderedAt: Date | null;
  /** GitHub's budget from its last answer; null until one has arrived. */
  rate: RateInfo | null;
  /** Why the last press rendered nothing, in the visitor's words. */
  error: string | null;
}

export interface GithubRender extends GithubRenderState {
  /** Render this text. Give it the live buffer, never a debounced copy. */
  render: (text: string) => Promise<void>;
  /** Forget the render (a new document); stops one in flight. */
  reset: () => void;
}

const INITIAL: GithubRenderState = {
  status: 'idle',
  html: null,
  renderedText: null,
  renderedAt: null,
  rate: null,
  error: null,
};

/** The request body: what GitHub's limit is measured against here. */
export function githubRenderBody(text: string): string {
  return JSON.stringify({ text, mode: 'gfm' });
}

export const GITHUB_RENDER_MESSAGES = {
  // The overage too: just past the limit, both sizes round to "400 KB".
  tooBig: (bytes: number) =>
    `GitHub renders at most ${formatBytes(GITHUB_RENDER_MAX_BYTES)}, and this document comes to ${formatBytes(bytes)} in the request, ${formatBytes(bytes - GITHUB_RENDER_MAX_BYTES)} over. Nothing was sent.`,
  tooLarge: `GitHub's render is over ${formatBytes(GITHUB_RENDER_MAX_RESPONSE_BYTES)}, too large to show here.`,
  unreadable: "Something went wrong reading GitHub's answer.",
} as const;

/** The visitor's words for a failed render. */
function messageFor(error: GithubError): string {
  switch (error.kind) {
    case 'too-large':
      return GITHUB_RENDER_MESSAGES.tooLarge;
    case 'not-found':
      // A file's words ("check the link") do not fit a render.
      return GITHUB_MESSAGES.http(error.status ?? 404);
    default:
      return error.message;
  }
}

export function useGithubRender(fetchImpl?: typeof fetch): GithubRender {
  const [state, setState] = useState<GithubRenderState>(INITIAL);
  const inFlight = useRef<AbortController | null>(null);

  // Leaving the page stops a render nobody will see.
  useEffect(() => () => inFlight.current?.abort(), []);

  const render = useCallback(
    async (text: string) => {
      inFlight.current?.abort();
      inFlight.current = null;
      const body = githubRenderBody(text);
      const bytes = new TextEncoder().encode(body).byteLength;
      if (bytes > GITHUB_RENDER_MAX_BYTES) {
        // Edda's own rule doing its job, not a failure: nothing to log.
        setState((current) => ({
          ...current,
          status: 'error',
          error: GITHUB_RENDER_MESSAGES.tooBig(bytes),
        }));
        return;
      }

      const controller = new AbortController();
      inFlight.current = controller;
      setState((current) => ({ ...current, status: 'loading', error: null }));
      try {
        const response = await githubRequest(
          {
            path: '/markdown',
            method: 'POST',
            body: { contentType: 'application/json', text: body },
            maxBytes: GITHUB_RENDER_MAX_RESPONSE_BYTES,
            signal: controller.signal,
          },
          fetchImpl,
        );
        const html = prepareGithubHtml(decodeUtf8(response.bytes));
        if (controller.signal.aborted) return;
        setState({
          status: 'ready',
          html,
          renderedText: text,
          renderedAt: new Date(),
          rate: response.rate,
          error: null,
        });
      } catch (error) {
        // A second press or leaving the page: nobody is waiting for this one.
        if (controller.signal.aborted) return;
        if (error instanceof GithubError) {
          // Kind and status only: never the document's text or GitHub's HTML.
          log.warn(
            `github render failed: ${error.kind}${error.status ? ` (${error.status})` : ''}`,
            { module: 'edda' },
          );
          setState((current) => ({
            ...current,
            status: 'error',
            rate: error.rate ?? current.rate,
            error: messageFor(error),
          }));
          return;
        }
        log.error(
          `github render: unexpected ${error instanceof Error ? error.name : typeof error}`,
          { module: 'edda' },
        );
        setState((current) => ({
          ...current,
          status: 'error',
          error: GITHUB_RENDER_MESSAGES.unreadable,
        }));
      } finally {
        if (inFlight.current === controller) inFlight.current = null;
      }
    },
    [fetchImpl],
  );

  const reset = useCallback(() => {
    inFlight.current?.abort();
    inFlight.current = null;
    setState(INITIAL);
  }, []);

  return { ...state, render, reset };
}
