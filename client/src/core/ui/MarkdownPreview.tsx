import { forwardRef, useCallback, useMemo, useRef } from 'react';
import { useCodeCopy, useMermaidDiagrams } from '../markdown';
import { useThemeMode } from '../theme/useThemeMode';

/**
 * Whose look the HTML is shown in. `bifrost` is the themed `.md-preview`
 * surface every local render uses. `github` is Edda's GitHub surface
 * (PLAN-46): GitHub's own stylesheet (`.markdown-body`, loaded by that
 * surface) in its light or dark palette by the theme's mode.
 */
export type MarkdownSurface = 'bifrost' | 'github';

/**
 * Renders already-sanitized HTML from `renderMarkdown` into the themed preview
 * surface. The caller owns the render (debounce/rAF/manual-mode budget lives in
 * EddaPage); this is purely the presentation shell, shared by the live preview
 * and the public preview page so they look identical.
 *
 * It also owns the two imperative passes over the committed HTML — the mermaid
 * one (PLAN-20) and the code-block copy buttons (PLAN-30). Doing them here is
 * what keeps every surface that mounts this from drifting apart the way they
 * never have on anything else.
 *
 * It lives in `core/ui/` since PLAN-30 rather than in `features/edda/`, where
 * it started: the guide panel is a third consumer, and `core/` reaching into a
 * feature to render its own drawer would have the dependency backwards.
 *
 * On the GitHub surface the diagram pass still runs (GitHub's HTML is given
 * Edda's placeholders, PLAN-46), but the copy buttons do not: GitHub's code
 * blocks are not all `pre > code`, and the surface shows GitHub's output as
 * GitHub sent it.
 */
export const MarkdownPreview = forwardRef<
  HTMLDivElement,
  { html: string; className?: string; module?: string; surface?: MarkdownSurface }
>(function MarkdownPreview({ html, className, module = 'edda', surface = 'bifrost' }, ref) {
  const innerRef = useRef<HTMLDivElement>(null);
  // The pass needs the node; the parent needs it too (scroll sync, anchors).
  const setRefs = useCallback(
    (node: HTMLDivElement | null) => {
      innerRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  const mode = useThemeMode();
  useMermaidDiagrams(innerRef, html, module);
  useCodeCopy(innerRef, html, surface === 'bifrost');

  // Memoized, and it is load-bearing rather than a micro-optimisation: React
  // compares this prop **by object identity**, so an inline `{ __html }`
  // literal makes it re-set innerHTML on every re-render of EddaPage — which
  // is once per keystroke, via the stats/outline/byte-count state. That
  // silently threw away the rendered diagrams a moment after the pass swapped
  // them in, and it was re-parsing the whole document each time anyway.
  const markup = useMemo(() => ({ __html: html }), [html]);

  const base = surface === 'github' ? `markdown-body gh-scheme-${mode}` : 'md-preview';
  return (
    <div
      ref={setRefs}
      className={`${base}${className ? ` ${className}` : ''}`}
      dangerouslySetInnerHTML={markup}
    />
  );
});
