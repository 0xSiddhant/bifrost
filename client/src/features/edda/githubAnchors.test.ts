// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { findFragmentTarget, githubSlug, outlineTarget, visibleHeadings } from './githubAnchors';

const parse = (html: string) => {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
};

describe('githubSlug', () => {
  // The anchors GitHub's README style wrote for these headings in the spike.
  it.each([
    ['Spike Corpus', 'spike-corpus'],
    ['Task list', 'task-list'],
    ['Raw HTML', 'raw-html'],
    ['Héading with Ünïcode & symbols!', 'héading-with-ünïcode--symbols'],
    ['snake_case and kebab-case', 'snake_case-and-kebab-case'],
    ['  Padded  ', 'padded'],
    ['v1.2: What’s new?', 'v12-whats-new'],
  ])('%j → %j', (text, slug) => {
    expect(githubSlug(text)).toBe(slug);
  });
});

describe('findFragmentTarget', () => {
  const root = parse(
    [
      '<h2>Table</h2>',
      '<h2>Duplicate</h2>',
      '<h2>Duplicate</h2>',
      '<h3>Héading with Ünïcode &amp; symbols!</h3>',
      '<p id="user-content-fnref-1">ref</p>',
      '<li id="user-content-fn-1-abc">note</li>',
      '<h2 id="footnote-label" class="sr-only">Footnotes</h2>',
    ].join(''),
  );

  it('finds an element by its id, as GitHub links a footnote', () => {
    expect(findFragmentTarget(root, 'user-content-fn-1-abc')?.textContent).toBe('note');
  });

  it('finds an id GitHub prefixed with user-content-', () => {
    expect(findFragmentTarget(root, 'fnref-1')?.textContent).toBe('ref');
  });

  it("finds a heading by GitHub's slug of its text, duplicates numbered", () => {
    const headings = visibleHeadings(root);
    expect(findFragmentTarget(root, 'table')).toBe(headings[0]);
    expect(findFragmentTarget(root, 'duplicate')).toBe(headings[1]);
    expect(findFragmentTarget(root, 'duplicate-1')).toBe(headings[2]);
    expect(findFragmentTarget(root, 'héading-with-ünïcode--symbols')).toBe(headings[3]);
    expect(findFragmentTarget(root, 'Table')).toBe(headings[0]);
  });

  it('finds nothing for an unknown or empty fragment', () => {
    expect(findFragmentTarget(root, 'nowhere')).toBeNull();
    expect(findFragmentTarget(root, '')).toBeNull();
  });
});

describe('outlineTarget', () => {
  const items = [{ text: 'Intro' }, { text: 'Usage' }, { text: 'Licence' }];

  it('goes by position when the counts agree, ignoring the hidden Footnotes heading', () => {
    const root = parse(
      '<h1>Intro</h1><h2>How to use it</h2><h2>Licence</h2><h2 class="sr-only">Footnotes</h2>',
    );
    expect(outlineTarget(root, 1, items)?.textContent).toBe('How to use it');
  });

  it('goes by text when the counts differ', () => {
    const root = parse(
      '<h1>Intro</h1><blockquote><h3>Aside</h3></blockquote><h2>Usage</h2><h2>Licence</h2>',
    );
    expect(outlineTarget(root, 1, items)?.textContent).toBe('Usage');
  });

  it('does not jump when neither finds it', () => {
    const root = parse('<h1>Intro</h1><h2>Something else</h2>');
    expect(outlineTarget(root, 2, items)).toBeNull();
    expect(outlineTarget(root, 7, items)).toBeNull();
  });
});
