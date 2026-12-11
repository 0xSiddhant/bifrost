import { describe, expect, it, vi } from 'vitest';
import { declaredFormat, isCleanAs, resolveImportFormat } from './importFormat';

/**
 * PLAN-45's one rule for which format an imported file opens as in Runestone,
 * whether it came from the picker, a drop or a URL.
 */

const COMMENTED = '{\n  // the compiler\n  "strict": true\n}';
const TRAILING = '{"a": [1, 2,],}';
const BROKEN = '{"a": 1 "b": 2} // and a comment';

describe('resolveImportFormat', () => {
  it.each([
    ['settings.jsonc', '', '{"strict": true}', { format: 'jsonc', promoted: false }],
    ['settings.jsonc', '', COMMENTED, { format: 'jsonc', promoted: false }],
    ['plain.json', '', '{"a": 1}', { format: 'json', promoted: false }],
    ['tsconfig.json', '', COMMENTED, { format: 'jsonc', promoted: true }],
    ['tsconfig.json', '', TRAILING, { format: 'jsonc', promoted: true }],
    ['broken.json', '', BROKEN, { format: 'json', promoted: false }],
    ['empty.json', '', '', { format: 'json', promoted: false }],
    ['events.jsonl', '', '{"a":1}\n{"a":2}', { format: 'jsonl', promoted: false }],
    ['EVENTS.JSONL', '', '1', { format: 'jsonl', promoted: false }],
    ['stream', 'application/jsonl', '1\n2', { format: 'jsonl', promoted: false }],
    ['data', 'application/json', COMMENTED, { format: 'jsonc', promoted: true }],
    ['notes.txt', '', '{"a":1}', null],
    ['', '', '{"a":1}', null],
  ] as const)('%s (%s) opens as %j', (name, type, text, expected) => {
    expect(resolveImportFormat(name, type, text)).toEqual(expected);
  });

  it('never promotes valid strict JSON, whatever it looks like', () => {
    const looksCommented = '{"url": "http://bifrost.local/*path*/", "note": "// not a comment"}';
    expect(resolveImportFormat('a.json', '', looksCommented)).toEqual({
      format: 'json',
      promoted: false,
    });
  });

  it('runs the JSONC parse only when the strict parse fails', () => {
    const clean = vi.fn((text: string, format: 'json' | 'jsonc' | 'jsonl') =>
      isCleanAs(text, format),
    );
    const large = JSON.stringify(
      Array.from({ length: 20_000 }, (_, i) => ({ id: i, name: `row ${i}`, tags: ['a', 'b'] })),
    );
    expect(resolveImportFormat('big.json', '', large, clean)).toEqual({
      format: 'json',
      promoted: false,
    });
    expect(clean.mock.calls.map(([, format]) => format)).toEqual(['json']);

    clean.mockClear();
    resolveImportFormat('tsconfig.json', '', COMMENTED, clean);
    expect(clean.mock.calls.map(([, format]) => format)).toEqual(['json', 'jsonc']);

    // .jsonc and .jsonl are decided by name: no parse at all.
    clean.mockClear();
    resolveImportFormat('a.jsonc', '', COMMENTED, clean);
    resolveImportFormat('a.jsonl', '', '1', clean);
    expect(clean).not.toHaveBeenCalled();
  });
});

describe('declaredFormat', () => {
  it('reads the most specific extension first, and the media type', () => {
    expect(declaredFormat('a.jsonc', 'application/json')).toBe('jsonc');
    expect(declaredFormat('a.jsonl', '')).toBe('jsonl');
    expect(declaredFormat('a.json', '')).toBe('json');
    expect(declaredFormat('a', 'application/jsonc')).toBe('jsonc');
    expect(declaredFormat('a.json5', '')).toBeNull();
    expect(declaredFormat('a.yaml', 'text/yaml')).toBeNull();
  });
});
