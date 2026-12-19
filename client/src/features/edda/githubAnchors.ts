/**
 * In-page links and the outline's jump on Edda's GitHub surface (PLAN-46).
 *
 * GitHub's comment style gives headings no ids at all (the spike), and its
 * other ids carry a `user-content-` prefix, so neither a `[link](#table)` nor
 * Bifrost's own heading ids find anything in GitHub's HTML. A fragment is
 * looked up as an id, as the prefixed id GitHub writes, then as a heading
 * whose GitHub slug it is. The outline goes by position, then by text.
 */

/** The headings a reader sees; GitHub's screen-reader-only "Footnotes" is not one. */
export function visibleHeadings(root: ParentNode): Element[] {
  return [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(
    (heading) => !heading.classList.contains('sr-only'),
  );
}

/**
 * GitHub's heading slug (github-slugger's rule): lower case, everything but
 * letters, marks, digits, `_`, `-` and spaces dropped, spaces to hyphens.
 * "Héading with Ünïcode & symbols!" → "héading-with-ünïcode--symbols", as
 * GitHub answered in the spike.
 */
export function githubSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
}

/** The element a `#fragment` link means, or null when there is none. */
export function findFragmentTarget(root: ParentNode, fragment: string): Element | null {
  if (fragment === '') return null;
  const ids = new Set([fragment, `user-content-${fragment}`]);
  for (const element of root.querySelectorAll('[id]')) {
    if (ids.has(element.id)) return element;
  }
  const wanted = fragment.toLowerCase();
  const seen = new Map<string, number>();
  for (const heading of visibleHeadings(root)) {
    const base = githubSlug(heading.textContent ?? '');
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    if ((count === 0 ? base : `${base}-${count}`) === wanted) return heading;
  }
  return null;
}

const squash = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

/**
 * The heading an outline entry means: the n-th heading when GitHub's render
 * has as many as the outline, else the first with the same text, else null.
 * GitHub is another engine, and a heading inside a quote or a list is one the
 * outline does not list, so the counts can differ.
 */
export function outlineTarget(
  root: ParentNode,
  index: number,
  items: readonly { text: string }[],
): Element | null {
  const headings = visibleHeadings(root);
  if (headings.length === items.length) return headings[index] ?? null;
  const text = squash(items[index]?.text);
  if (text === '') return null;
  return headings.find((heading) => squash(heading.textContent) === text) ?? null;
}
