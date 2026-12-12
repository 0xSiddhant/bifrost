// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { isSafeGithubUrl, prepareGithubHtml } from './githubHtml';
import corpusHtml from './__fixtures__/github/corpus.html?raw';
import calloutsHtml from './__fixtures__/github/callouts.html?raw';

/**
 * GitHub's HTML gets a stricter profile than the visitor's own Markdown
 * (PLAN-46). The hostile cases are hand-written; the rest is GitHub's real
 * output, recorded in `__fixtures__/github/`.
 */

const parse = (html: string) => {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
};

describe('prepareGithubHtml: hostile markup', () => {
  const HOSTILE = [
    '<script>window.pwned = 1</script>',
    '<p onclick="alert(1)">click</p>',
    '<img src="https://example.com/a.png" onerror="alert(1)">',
    '<a href="javascript:alert(1)">js</a>',
    '<a href=" JAVASCRIPT:alert(1)">js, upper case with a space</a>',
    '<a href="java&#x09;script:alert(1)">js, with a tab</a>',
    '<a href="data:text/html,<script>alert(1)</script>">data link</a>',
    '<img src="data:image/png;base64,AAAA">',
    '<a href="vbscript:msgbox(1)">vb</a>',
    '<style>body { display: none }</style>',
    '<svg><style>p { color: red }</style><circle r="1"/></svg>',
    '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>',
    '<math><mi xlink:href="javascript:alert(1)">x</mi></math>',
    '<form action="https://example.com/steal"><input name="pin" type="password"><button>go</button></form>',
    '<iframe src="https://example.com"></iframe>',
    '<object data="https://example.com/x.swf"></object>',
    '<embed src="https://example.com/x.swf">',
    '<input type="text" value="typed">',
    '<span style="background: url(https://example.com/track)">styled</span>',
    '<img srcset="https://example.com/a.png 1x, evil.png 2x" src="https://example.com/a.png">',
    '<a href="docs/guide.md">relative link</a>',
    '<a href="//evil.example/x">protocol-relative link</a>',
    '<img src="img/logo.png" alt="relative image">',
    '<video poster="poster.png" src="clip.mp4"></video>',
    '<blockquote cite="notes.html">q</blockquote>',
  ].join('\n');

  const out = prepareGithubHtml(HOSTILE);
  const root = parse(out);

  it('removes every script, handler and executing URL', () => {
    expect(out).not.toMatch(/<script|onclick|onerror|javascript:|vbscript:|data:/i);
    expect(out).not.toContain('pwned');
  });

  it('keeps no <style>, <svg>, <math>, form, iframe, object or embed, nor their contents', () => {
    expect(out).not.toMatch(/<(style|svg|math|form|iframe|object|embed)\b/i);
    expect(out).not.toContain('color: red');
    expect(out).not.toContain('display: none');
  });

  it('keeps no style or srcset attribute', () => {
    expect(root.querySelector('[style], [srcset]')).toBeNull();
    expect(root.textContent).toContain('styled');
  });

  it('removes inputs that are not checkboxes', () => {
    expect(root.querySelector('input')).toBeNull();
  });

  it('makes relative and protocol-relative links and images inert', () => {
    const relative = [...root.querySelectorAll('a')].find((a) => a.textContent === 'relative link');
    expect(relative?.hasAttribute('href')).toBe(false);
    const protocolRelative = [...root.querySelectorAll('a')].find(
      (a) => a.textContent === 'protocol-relative link',
    );
    expect(protocolRelative?.hasAttribute('href')).toBe(false);
    const image = root.querySelector('img[alt="relative image"]');
    expect(image?.hasAttribute('src')).toBe(false);
    expect(root.querySelector('video')?.hasAttribute('poster')).toBe(false);
    expect(root.querySelector('video')?.hasAttribute('src')).toBe(false);
    expect(root.querySelector('blockquote')?.hasAttribute('cite')).toBe(false);
  });
});

describe('prepareGithubHtml: what is kept and changed', () => {
  it('keeps https, mailto and fragment URLs; external links open in a new tab', () => {
    const root = parse(
      prepareGithubHtml(
        '<a href="https://example.com/">web</a> <a href="mailto:a@example.com">mail</a> <a href="#table">jump</a>',
      ),
    );
    const [web, mail, jump] = [...root.querySelectorAll('a')];
    expect(web?.getAttribute('href')).toBe('https://example.com/');
    expect(web?.getAttribute('target')).toBe('_blank');
    expect(web?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(mail?.getAttribute('href')).toBe('mailto:a@example.com');
    expect(mail?.hasAttribute('target')).toBe(false);
    expect(jump?.getAttribute('href')).toBe('#table');
    expect(jump?.hasAttribute('target')).toBe(false);
  });

  it('drops a target that GitHub put on a link whose URL was removed', () => {
    const root = parse(
      prepareGithubHtml('<a target="_blank" rel="noopener noreferrer" href="img/x.png">x</a>'),
    );
    const link = root.querySelector('a');
    expect(link?.hasAttribute('href')).toBe(false);
    expect(link?.hasAttribute('target')).toBe(false);
    expect(link?.hasAttribute('rel')).toBe(false);
  });

  it('forces task checkboxes disabled and keeps their state', () => {
    const root = parse(
      prepareGithubHtml(
        '<input type="checkbox" class="task-list-item-checkbox" checked=""><input type="CHECKBOX" name="x">',
      ),
    );
    const boxes = [...root.querySelectorAll('input')];
    expect(boxes).toHaveLength(2);
    expect(boxes.every((box) => box.disabled)).toBe(true);
    expect(boxes[0]?.checked).toBe(true);
    expect(boxes[1]?.hasAttribute('name')).toBe(false);
  });

  it('loads images lazily and without a referrer', () => {
    const image = parse(
      prepareGithubHtml('<img src="https://camo.githubusercontent.com/x">'),
    ).querySelector('img');
    expect(image?.getAttribute('loading')).toBe('lazy');
    expect(image?.getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it("turns both of GitHub's Mermaid shapes into Edda's diagram placeholder", () => {
    const root = parse(
      prepareGithubHtml(
        '<div class="highlight highlight-source-mermaid"><pre class="notranslate"><span class="pl-k">graph</span> TD\n  A<span class="pl-k">--&gt;</span>B</pre></div>' +
          '<pre lang="mermaid"><code>graph LR\n  C--&gt;D\n</code></pre>',
      ),
    );
    const placeholders = [...root.querySelectorAll('pre.mermaid-src')];
    expect(placeholders.map((pre) => pre.textContent)).toEqual([
      'graph TD\n  A-->B',
      'graph LR\n  C-->D',
    ]);
    expect(root.querySelector('.highlight-source-mermaid, pre[lang]')).toBeNull();
  });

  it.each([
    ['https://example.com', true],
    ['HTTP://example.com', true],
    ['mailto:a@example.com', true],
    ['#user-content-fn-1', true],
    [' https://example.com', true],
    ['javascript:alert(1)', false],
    ['data:text/html,x', false],
    ['docs/guide.md', false],
    ['/absolute/path', false],
    ['//evil.example', false],
    ['ftp://example.com', false],
  ])('isSafeGithubUrl(%j) is %s', (value, safe) => {
    expect(isSafeGithubUrl(value)).toBe(safe);
  });
});

describe("prepareGithubHtml: GitHub's recorded output", () => {
  const out = prepareGithubHtml(corpusHtml);
  const root = parse(out);

  it('keeps no <svg> or <style> anywhere, callout icons included', () => {
    const both = `${out}${prepareGithubHtml(calloutsHtml)}`;
    expect(both).not.toMatch(/<(svg|style)\b/i);
  });

  it("keeps the table with its alignment, unwrapping GitHub's accessibility element", () => {
    const table = root.querySelector('table');
    expect(table?.getAttribute('role')).toBe('table');
    expect(
      [...(table?.querySelectorAll('th') ?? [])].map((th) => th.getAttribute('align')),
    ).toEqual(['left', 'center', 'right']);
    expect(out).not.toContain('markdown-accessiblity-table');
  });

  it('keeps the task list, its boxes disabled and their state', () => {
    const boxes = [...root.querySelectorAll('ul.contains-task-list input')] as HTMLInputElement[];
    expect(boxes.map((box) => [box.type, box.disabled, box.checked])).toEqual([
      ['checkbox', true, false],
      ['checkbox', true, true],
    ]);
  });

  it('keeps details, highlighted code, emoji, footnotes and the callout', () => {
    expect(root.querySelector('details > summary')?.textContent).toBe('Click to expand');
    expect(root.querySelector('div.highlight-source-js pre span.pl-k')?.textContent).toBe('const');
    expect(root.textContent).toContain('🎉 👍 🚀');
    const ref = root.querySelector('a[data-footnote-ref]');
    const target = ref?.getAttribute('href')?.slice(1) ?? '';
    expect(root.querySelector(`[id="${target}"]`)?.textContent).toContain('The footnote text.');
    expect(root.querySelector('.markdown-alert-note .markdown-alert-title')?.textContent).toBe(
      'Note',
    );
  });

  it('keeps the math as text, for no renderer draws it here', () => {
    expect(out).not.toContain('math-renderer');
    expect(root.textContent).toContain('$x^2 + y^2 = z^2$');
  });

  it("hands the Mermaid fence to Edda's pass", () => {
    expect(root.querySelector('pre.mermaid-src')?.textContent).toBe('graph TD\n  A-->B');
  });

  it('keeps the in-page, absolute and mail links; drops the relative ones', () => {
    const hrefs = [...root.querySelectorAll('a')]
      .filter((a) => /Jump to table|relative file|absolute|mail$/.test(a.textContent ?? ''))
      .map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('target')]);
    expect(hrefs).toEqual([
      ['Jump to table', '#table', null],
      ['relative file', null, null],
      ['absolute', 'https://example.com/', '_blank'],
      ['mail', 'mailto:a@example.com', null],
    ]);
  });

  it("keeps the remote image through GitHub's proxy and drops the relative one", () => {
    const remote = root.querySelector('img[alt="remote image"]');
    expect(remote?.getAttribute('src')).toMatch(/^https:\/\/camo\.githubusercontent\.com\//);
    expect(remote?.hasAttribute('style')).toBe(false);
    expect(root.querySelector('img[alt="relative image"]')?.hasAttribute('src')).toBe(false);
  });

  it('drops exactly what this list says from the real corpus', () => {
    // Recorded so that a change to the profile is a deliberate one (PLAN-46
    // spike, item 7). Everything else GitHub sent is kept as it was.
    const inventory = (html: string) => {
      const tags = new Set<string>();
      const attributes = new Set<string>();
      for (const element of parse(html).querySelectorAll('*')) {
        const tag = element.tagName.toLowerCase();
        tags.add(tag);
        for (const attribute of element.attributes) attributes.add(`${tag}[${attribute.name}]`);
      }
      return { tags, attributes };
    };
    const before = inventory(`${corpusHtml}${calloutsHtml}`);
    const after = inventory(`${out}${prepareGithubHtml(calloutsHtml)}`);
    const lost = (from: Set<string>, to: Set<string>) => [...from].filter((x) => !to.has(x)).sort();
    expect(lost(before.tags, after.tags)).toEqual([
      'markdown-accessiblity-table',
      'math-renderer',
      'path',
      'svg',
    ]);
    expect(lost(before.attributes, after.attributes)).toEqual([
      'img[style]',
      'math-renderer[class]',
      'math-renderer[data-run-id]',
      'math-renderer[style]',
      'path[d]',
      'svg[aria-hidden]',
      'svg[class]',
      'svg[data-component]',
      'svg[height]',
      'svg[version]',
      'svg[viewBox]',
      'svg[width]',
    ]);
  });
});
