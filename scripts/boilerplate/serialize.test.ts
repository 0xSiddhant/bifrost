import { describe, expect, it } from 'vitest';
import { findHits } from '../check-standalone.js';
import { escapeSlashes, sameSnapshot, scanNeedles, serializeSnapshot } from './serialize.js';

const TEMPLATES = [
  { id: 'Dart', body: 'doc/api/\n' },
  { id: 'Node', body: '# https://nodejs.org/api/addons.html\nnode_modules/\n' },
  { id: 'Weird', body: 'a\\/b and "quoted" /go/ \r here\n' },
];

describe('escapeSlashes', () => {
  it('round-trips through JSON.parse, backslashes included', () => {
    const json = JSON.stringify(TEMPLATES);
    expect(JSON.parse(escapeSlashes(json))).toEqual(TEMPLATES);
  });

  it('leaves no /api/ or /go/ for the standalone guard to find', () => {
    const escaped = escapeSlashes(JSON.stringify(TEMPLATES));
    expect(findHits(escaped, 'data.json', [])).toEqual([]);
    expect(findHits(JSON.stringify(TEMPLATES), 'data.json', []).length).toBeGreaterThan(0);
  });

  it('survives being written into a string literal, as a ?raw import is', () => {
    const literal = `export default ${JSON.stringify(escapeSlashes(JSON.stringify(TEMPLATES)))}`;
    expect(findHits(literal, 'chunk.js', [])).toEqual([]);
  });
});

describe('serializeSnapshot', () => {
  const head = { generatedAt: '2026-12-17', source: { repo: 'github/gitignore' } };

  it('writes one record per line and parses back to the same data', () => {
    const text = serializeSnapshot(head, 'templates', TEMPLATES);
    expect(JSON.parse(text)).toEqual({ ...head, templates: TEMPLATES });
    const lines = text.split('\n');
    expect(lines[0]).toBe(
      '{"generatedAt":"2026-12-17","source":{"repo":"github\\/gitignore"},"templates":[',
    );
    expect(lines.slice(1, 4).map((line) => JSON.parse(line.replace(/,$/, '')) as unknown)).toEqual(
      TEMPLATES,
    );
    expect(lines.slice(4)).toEqual([']}', '']);
  });

  it('is the same text every time for the same data', () => {
    expect(serializeSnapshot(head, 'templates', TEMPLATES)).toBe(
      serializeSnapshot(head, 'templates', TEMPLATES),
    );
  });

  it('writes an empty list and an empty head as valid JSON', () => {
    expect(JSON.parse(serializeSnapshot({}, 'templates', []))).toEqual({ templates: [] });
  });
});

describe('scanNeedles', () => {
  it('finds EventSource, which has no slash to escape, with its line', () => {
    const text = serializeSnapshot({}, 'templates', [
      { id: 'A', body: 'fine\n' },
      { id: 'B', body: '# polyfills/EventSource.js\n' },
    ]);
    expect(scanNeedles(text)).toEqual([
      expect.objectContaining({ needle: 'EventSource', line: 3 }),
    ]);
  });

  it('finds an unescaped path, and nothing in escaped text', () => {
    expect(scanNeedles('ok\nsee /api/x and /go/y\n').map((hit) => [hit.needle, hit.line])).toEqual([
      ['/api/', 2],
      ['/go/', 2],
    ]);
    expect(scanNeedles(serializeSnapshot({}, 'templates', TEMPLATES))).toEqual([]);
  });
});

describe('sameSnapshot', () => {
  const at = (date: string, body = 'x\n') =>
    serializeSnapshot({ generatedAt: date, source: { commit: 'a' } }, 'templates', [
      { id: 'A', body },
    ]);

  it('ignores the date alone, so an unchanged upstream rewrites nothing', () => {
    expect(sameSnapshot(at('2026-12-17'), at('2026-12-18'))).toBe(true);
  });

  it('ignores a new upstream commit that changed none of the data', () => {
    const commit = (c: string, date: string, body = 'x\n') =>
      serializeSnapshot(
        {
          generatedAt: date,
          source: { repo: 'github/choosealicense.com', commit: c.repeat(40), license: 'CC-BY-3.0' },
        },
        'licenses',
        [{ key: 'mit', body }],
      );
    expect(sameSnapshot(commit('a', '2026-12-17'), commit('b', '2026-12-19'))).toBe(true);
    expect(sameSnapshot(commit('a', '2026-12-17'), commit('b', '2026-12-19', 'y\n'))).toBe(false);
    // The repository or its terms changing is a change, whatever the data.
    expect(
      sameSnapshot(
        commit('a', '2026-12-17'),
        commit('a', '2026-12-17').replace('CC-BY-3.0', 'CC-BY-4.0'),
      ),
    ).toBe(false);
  });

  it('sees a change in the data', () => {
    expect(sameSnapshot(at('2026-12-17'), at('2026-12-18', 'y\n'))).toBe(false);
  });

  it('treats a missing file as changed', () => {
    expect(sameSnapshot(null, at('2026-12-18'))).toBe(false);
  });
});
