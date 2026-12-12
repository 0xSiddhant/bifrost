import DOMPurify from 'dompurify';
import { MERMAID_PLACEHOLDER_CLASS } from './render';

/**
 * GitHub's rendered Markdown, made safe to show on Bifrost's own origin
 * (PLAN-46).
 *
 * `renderMarkdown` sanitizes text the visitor wrote. This is markup that came
 * over the network, shown on an origin that holds saved documents, so it gets
 * a stricter profile:
 *
 * - DOMPurify's default HTML profile with `<style>`, `<svg>`, `<math>`,
 *   forms, iframes, objects and embeds forbidden outright (and their contents
 *   dropped), and no `style` or `srcset` attribute. With no SVG at all,
 *   PLAN-20's finding (DOMPurify keeps a `<style>` inside an `<svg>`) cannot
 *   apply.
 * - A URL attribute survives only as `http:`, `https:`, `mailto:` or a
 *   `#fragment`. This is also what makes a **relative** link or image inert:
 *   with no repository context GitHub leaves them relative, and resolved
 *   against Bifrost's origin they would ask Bifrost's server for a file that
 *   was never there. (It is a pass over the URL attributes, not DOMPurify's
 *   `ALLOWED_URI_REGEXP`: DOMPurify tests that pattern against every attribute
 *   it does not know to be URL-free, so a strict one would also strip a table
 *   cell's `align`, a link's `rel` and a task's `type="checkbox"`.)
 *
 * Then the few changes GitHub's markup needs here:
 *
 * - an `<input>` is kept only as a checkbox, always disabled (task lists);
 * - an external link opens in a new tab with `noopener noreferrer`, and an
 *   image loads lazily and sends no referrer (GitHub serves images through
 *   its `camo.githubusercontent.com` proxy; the visitor's browser loads them);
 * - a Mermaid block, which GitHub returns highlighted and github.com draws
 *   with its own script, becomes Edda's diagram placeholder, so Edda's own
 *   pass draws it.
 *
 * Custom elements GitHub adds (`<markdown-accessiblity-table>`,
 * `<math-renderer>`) are unwrapped by DOMPurify's default, which keeps their
 * contents. All of it happens in an inert `<template>`, so nothing in the
 * markup loads or runs before it is clean.
 */

const FORBID_TAGS = ['style', 'svg', 'math', 'form', 'iframe', 'object', 'embed'];
const FORBID_ATTR = ['style', 'srcset'];

/** The attributes DOMPurify may keep that hold a URL. */
const URL_ATTRIBUTES = [
  'href',
  'src',
  'action',
  'formaction',
  'poster',
  'cite',
  'background',
  'longdesc',
  'usemap',
  'xlink:href',
];

const SAFE_URL = /^(?:https?:|mailto:|#)/i;
const EXTERNAL = /^https?:/i;

/** True when a URL attribute's value may stay: http(s), mailto or a fragment. */
export function isSafeGithubUrl(value: string): boolean {
  // Browsers ignore ASCII whitespace and control characters inside a URL.
  // eslint-disable-next-line no-control-regex
  return SAFE_URL.test(value.replace(/[\u0000- ]/g, ''));
}

export function prepareGithubHtml(html: string): string {
  const clean = DOMPurify.sanitize(html, { FORBID_TAGS, FORBID_ATTR });
  const template = document.createElement('template');
  template.innerHTML = clean;
  const root = template.content;

  for (const element of root.querySelectorAll('*')) {
    for (const name of URL_ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (value !== null && !isSafeGithubUrl(value)) element.removeAttribute(name);
    }
  }

  for (const input of root.querySelectorAll('input')) {
    if (input.getAttribute('type')?.toLowerCase() !== 'checkbox') {
      input.remove();
      continue;
    }
    input.setAttribute('disabled', '');
    input.removeAttribute('name');
  }

  for (const link of root.querySelectorAll('a')) {
    const href = link.getAttribute('href');
    if (href !== null && EXTERNAL.test(href.trim())) {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    } else {
      link.removeAttribute('target');
      link.removeAttribute('rel');
    }
  }

  for (const image of root.querySelectorAll('img')) {
    image.setAttribute('loading', 'lazy');
    image.setAttribute('referrerpolicy', 'no-referrer');
  }

  // GitHub's comment mode gives `<div class="highlight highlight-source-mermaid"><pre>…`;
  // `<pre lang="mermaid">` is the shape GitHub documents for its other modes.
  for (const block of root.querySelectorAll('div.highlight-source-mermaid, pre[lang="mermaid"]')) {
    const placeholder = root.ownerDocument.createElement('pre');
    placeholder.className = MERMAID_PLACEHOLDER_CLASS;
    placeholder.textContent = (block.textContent ?? '').replace(/\n$/, '');
    block.replaceWith(placeholder);
  }

  return template.innerHTML;
}
