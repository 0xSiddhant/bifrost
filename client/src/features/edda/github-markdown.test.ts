import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The vendored `github-markdown-css` (PLAN-46) keeps its shape: its source,
 * version and licence in the header, its two palettes keyed to the theme's
 * mode, and not one rule that could reach outside Edda's GitHub surface.
 */

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'github-markdown.css');
const source = readFileSync(FILE, 'utf8');
const css = source.replace(/\/\*[\s\S]*?\*\//g, '');

/** Every rule's prelude (its selector list, or an at-rule), in order. */
function preludes(text: string): string[] {
  const found: string[] = [];
  let start = 0;
  let quote: string | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === '{') {
      found.push(text.slice(start, index).trim());
      start = index + 1;
    } else if (char === '}' || char === ';') start = index + 1;
  }
  return found;
}

/** A selector list split at its top-level commas, not those inside `:is(…)`. */
function selectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < list.length; index += 1) {
    const char = list[index];
    if (char === '(' || char === '[') depth += 1;
    else if (char === ')' || char === ']') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(list.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(list.slice(start).trim());
  return parts;
}

describe('github-markdown.css', () => {
  it('records its source, version and MIT licence', () => {
    const header = source.slice(0, source.indexOf('*/'));
    expect(header).toContain('github-markdown-css 5.9.0');
    expect(header).toContain('https://github.com/sindresorhus/github-markdown-css');
    expect(header).toContain('MIT License');
    expect(header).toContain('Copyright (c) Sindre Sorhus');
    expect(header).toContain(
      'The above copyright notice and this permission notice shall be included',
    );
  });

  it('follows the theme, never the operating system', () => {
    expect(css).not.toMatch(/prefers-color-scheme/);
    expect(css).not.toMatch(/data-theme/);
  });

  it('keys its two palettes to the scheme classes', () => {
    const all = preludes(css);
    for (const mode of ['dark', 'light']) {
      expect(all.filter((prelude) => prelude === `.markdown-body.gh-scheme-${mode}`)).toHaveLength(
        1,
      );
      const block = css.slice(css.indexOf(`.markdown-body.gh-scheme-${mode} {`));
      expect(block.slice(0, block.indexOf('}'))).toContain(`color-scheme: ${mode};`);
    }
  });

  it('has no rule outside .markdown-body', () => {
    const all = preludes(css);
    expect(all.length).toBeGreaterThan(100);
    const atRules = all.filter((prelude) => prelude.startsWith('@'));
    expect(atRules).toEqual([]);
    const outside = all
      .flatMap(selectors)
      .filter((selector) => !/^\.markdown-body(?=$|[\s.:>[+~])/.test(selector));
    expect(outside).toEqual([]);
  });
});
