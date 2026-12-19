// @vitest-environment jsdom
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { describe, expect, it, vi } from 'vitest';
import { ALERT_TYPES, alertTypeOf } from './alerts';
import { hasMermaid, renderMarkdown } from './render';
import { outline } from './outline';
import { stats } from './stats';
import calloutsMd from './__fixtures__/github/callouts.md?raw';
import calloutsHtml from './__fixtures__/github/callouts.html?raw';

/**
 * GitHub's callouts in Bifrost's own renderer (PLAN-46). The rule is GitHub's,
 * as its API answered for each case in `__fixtures__/github/callouts.md`; the
 * last block below holds the local renderer to that recorded answer.
 */

const alertOf = (html: string) =>
  /<div class="markdown-alert (markdown-alert-[a-z]+)"><p class="markdown-alert-title">([A-Za-z]+)<\/p>/.exec(
    html,
  );

describe('callouts: the rule', () => {
  it.each(ALERT_TYPES)('renders > [!$marker] as GitHub does', (type) => {
    const html = renderMarkdown(`> [!${type.marker}]\n> Body text.`);
    expect(html).toBe(
      `<div class="markdown-alert ${type.className}"><p class="markdown-alert-title">${type.title}</p><p>Body text.</p>\n</div>\n`,
    );
  });

  it.each(['note', 'Note', 'nOtE'])('takes the marker in any case: [!%s]', (marker) => {
    expect(alertOf(renderMarkdown(`> [!${marker}]\n> Body.`))?.[1]).toBe('markdown-alert-note');
  });

  it.each([
    ['trailing spaces', '> [!TIP]   \n> Body.'],
    ['a trailing tab', '> [!TIP]\t\n> Body.'],
    ['a space before the marker', '>  [!TIP]\n> Body.'],
    ['a lazy continuation line', '> [!TIP]\nBody.'],
  ])('allows %s', (_label, source) => {
    const html = renderMarkdown(source);
    expect(alertOf(html)?.[1]).toBe('markdown-alert-tip');
    expect(html).toContain('<p>Body.</p>');
    expect(html).not.toContain('[!TIP]');
  });

  it('keeps a blank line after the marker as a separate paragraph', () => {
    expect(renderMarkdown('> [!NOTE]\n>\n> Later.')).toBe(
      '<div class="markdown-alert markdown-alert-note"><p class="markdown-alert-title">Note</p><p>Later.</p>\n</div>\n',
    );
  });

  it.each([
    ['an unknown type', '> [!FOO]\n> Body.'],
    ['text after the marker', '> [!NOTE] Body.\n> More.'],
    ['a marker that is not first', '> Body.\n> [!NOTE]\n> More.'],
    ['a marker with nothing after it', '> [!NOTE]'],
    ['a marker followed only by a blank quote line', '> [!NOTE]\n>'],
    ['an escaped marker', '> \\[!NOTE]\n> Body.'],
    ['a callout inside a list', '- item\n  > [!NOTE]\n  > Body.'],
    ['a callout inside another blockquote', '> outer\n>\n> > [!NOTE]\n> > Body.'],
  ])('leaves %s a plain blockquote', (_label, source) => {
    const html = renderMarkdown(source);
    expect(html).not.toContain('markdown-alert');
    expect(html).toContain('<blockquote>');
  });

  it('keeps a second marker inside the first callout as text', () => {
    const html = renderMarkdown('> [!NOTE]\n> first\n> [!TIP]\n> second');
    expect(alertOf(html)?.[1]).toBe('markdown-alert-note');
    expect(html).toContain('<p>first\n[!TIP]\nsecond</p>');
  });

  it('renders a body holding a list, a code fence and a table', () => {
    const html = renderMarkdown(
      '> [!IMPORTANT]\n> - one\n> - two\n>\n> ```js\n> let a = 1;\n> ```\n>\n> | h1 | h2 |\n> | -- | -- |\n> | c1 | c2 |',
    );
    expect(alertOf(html)?.[2]).toBe('Important');
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('<pre class="hljs"><code class="language-js">');
    expect(html).toContain('<td>c2</td>');
  });

  it('keeps inline markup and resolved reference links in the first paragraph', () => {
    const html = renderMarkdown(
      '> [!NOTE]\n> See [the docs][d] *now*.\n\n[d]: https://example.com/',
    );
    expect(html).toContain('<p>See <a href="https://example.com/">the docs</a> <em>now</em>.</p>');
  });

  it('escapes and sanitizes the body like any other Markdown', () => {
    const html = renderMarkdown(
      '> [!CAUTION]\n> 1 < 2 & <b>bold</b> <img src=x onerror="alert(1)"> <script>alert(1)</script>',
    );
    expect(html).toContain('1 &lt; 2 &amp; <b>bold</b>');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('<script');
  });

  it('carries a diagram, which hasMermaid still finds', () => {
    const source = '> [!NOTE]\n> ```mermaid\n> graph TD; A-->B\n> ```';
    expect(hasMermaid(source)).toBe(true);
    expect(renderMarkdown(source)).toContain('<pre class="mermaid-src">graph TD; A--&gt;B</pre>');
  });

  it('leaves the outline and the stats as they were', () => {
    const source = '# Top\n\n> [!NOTE]\n> Two words.\n\n## Next';
    expect(outline(source).map((item) => item.id)).toEqual(['top', 'next']);
    // Stats read the source, not the render: a callout counts like any quote.
    expect(stats(source)).toEqual(stats(source.replace('[!NOTE]', '[!NOPE]')));
    expect(renderMarkdown(source)).toContain('<h2 id="next">Next</h2>');
  });

  it('reads only the first line for the type', () => {
    expect(alertTypeOf('[!WARNING]')?.title).toBe('Warning');
    expect(alertTypeOf('    [!WARNING]')).toBeNull(); // four spaces: an indented code line
    expect(alertTypeOf('[!WARNING] x')).toBeNull();
    expect(alertTypeOf('[!]')).toBeNull();
  });
});

describe('callouts: nothing else changes', () => {
  it("falls back to marked's own blockquote, byte for byte", () => {
    // No heading or code here: those are the renderer's own overrides.
    const source = '> A quote\n> over two lines.\n\n> - a list\n>\n> > nested\n\nAfter.';
    const plain = DOMPurify.sanitize(
      new Marked({ gfm: true, breaks: false }).parse(source) as string,
      {
        ADD_ATTR: ['target', 'id'],
      },
    );
    expect(renderMarkdown(source)).toBe(plain);
  });

  it('renders every Markdown document in the repository exactly as before', async () => {
    // "Before" is the same renderer with the callout pass taken out.
    vi.resetModules();
    vi.doMock('./alerts', async (load) => ({
      ...(await load<typeof import('./alerts')>()),
      markAlerts: <T>(tokens: T) => tokens,
    }));
    const before = (await import('./render')).renderMarkdown;
    vi.doUnmock('./alerts');

    const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
    const inFolder = (folder: string) =>
      readdirSync(path.join(repo, folder)).map((name) => path.join(repo, folder, name));
    const sources = [
      path.join(repo, 'README.md'),
      ...inFolder('client/src/assets/guides'),
      ...inFolder('docs'),
    ]
      .filter((file) => file.endsWith('.md'))
      .map((file) => ({ file, text: readFileSync(file, 'utf8') }))
      // A document that now holds a callout is meant to change.
      .filter(({ text }) => !/^ {0,3}> {0,4}\[![a-z]+\]/im.test(text));

    expect(sources.length).toBeGreaterThan(10);
    for (const { file, text } of sources) {
      expect(renderMarkdown(text), file).toBe(before(text));
    }
  });
});

describe('callouts: the same as GitHub, case by case', () => {
  /** What is deliberately different: GitHub's icon, comment mode's `<br>` for a soft break. */
  const normalize = (html: string) =>
    html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<br>\n/g, '\n');

  const squash = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim();

  /**
   * An element's shape: tags, the callout classes, and the text, with what
   * each engine does its own way (code highlighting, a table's role) reduced
   * to its text.
   */
  const shape = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return squash(node.textContent);
    if (!(node instanceof Element)) return '';
    if (node.matches('div.highlight, pre')) return `code(${squash(node.textContent)})`;
    if (node.matches('table')) return `table(${squash(node.textContent)})`;
    const classes = [...node.classList].filter((name) => name.startsWith('markdown-alert'));
    const tag = `${node.tagName.toLowerCase()}${classes.map((name) => `.${name}`).join('')}`;
    const children = [...node.childNodes].map(shape).filter(Boolean);
    return `${tag}[${children.join(' ')}]`;
  };

  /** The rendered blocks grouped by the "Case N" paragraphs between them. */
  const cases = (html: string) => {
    const root = document.createElement('div');
    root.innerHTML = normalize(html);
    const groups = new Map<string, string[]>();
    let current = '';
    for (const element of [...root.children]) {
      const heading = /^Case (\d+):/.exec(element.textContent ?? '');
      if (element.tagName === 'P' && heading) {
        current = heading[1] ?? '';
        groups.set(current, []);
        continue;
      }
      groups.get(current)?.push(shape(element));
    }
    return groups;
  };

  const github = cases(calloutsHtml);
  const local = cases(renderMarkdown(calloutsMd));

  it('reads all eighteen recorded cases', () => {
    expect([...github.keys()]).toHaveLength(18);
    expect([...local.keys()]).toEqual([...github.keys()]);
  });

  it.each([...github.keys()])('case %s matches GitHub', (id) => {
    expect(local.get(id)).toEqual(github.get(id));
  });

  it("writes the callout's wrapper and title exactly as GitHub does", () => {
    const local = renderMarkdown(calloutsMd);
    const recorded = normalize(calloutsHtml);
    for (const type of ALERT_TYPES) {
      const opening = `<div class="markdown-alert ${type.className}"><p class="markdown-alert-title">${type.title}</p>`;
      expect(recorded).toContain(opening);
      expect(local).toContain(opening);
    }
  });
});
