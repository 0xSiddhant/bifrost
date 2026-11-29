import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RAW_MEDIA_TYPE, isValidDocument, rawMediaType } from './format.js';

/**
 * The server half of PLAN-44's shared JSONL table: the editor checks a
 * document with `client/src/core/json/jsonl.ts`, the hub with `format.ts`, and
 * both run this one table, so the editor never offers a save the hub refuses
 * or refuses one it would take.
 */
const CASES_FILE = fileURLToPath(
  new URL('../../../../client/src/core/json/jsonl.cases.json', import.meta.url),
);

interface JsonlCase {
  note: string;
  text: string;
  valid: boolean;
}

const { cases } = JSON.parse(fs.readFileSync(CASES_FILE, 'utf8')) as { cases: JsonlCase[] };

describe('isValidDocument in JSONL (PLAN-44)', () => {
  it('reads the shared table', () => {
    expect(cases.length).toBeGreaterThan(20);
  });

  for (const { note, text, valid } of cases) {
    it(`${valid ? 'accepts' : 'refuses'} ${note}`, () => {
      expect(isValidDocument(text, 'jsonl')).toBe(valid);
    });
  }

  it('is not what strict JSON or JSONC accept', () => {
    const records = '{"a": 1}\n{"b": 2}';
    expect(isValidDocument(records, 'jsonl')).toBe(true);
    expect(isValidDocument(records, 'json')).toBe(false);
    expect(isValidDocument(records, 'jsonc')).toBe(false);
  });
});

describe('rawMediaType', () => {
  it('serves each format its own type, and JSONC or JSONL to a browser as text', () => {
    const browser = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
    expect(RAW_MEDIA_TYPE.jsonl).toBe('application/jsonl');
    expect(rawMediaType('jsonl', undefined)).toBe('application/jsonl');
    expect(rawMediaType('jsonl', '*/*')).toBe('application/jsonl');
    expect(rawMediaType('jsonl', 'application/jsonl')).toBe('application/jsonl');
    expect(rawMediaType('jsonl', browser)).toBe('text/plain');
    expect(rawMediaType('jsonl', 'text/html, application/jsonl;q=0.9')).toBe('application/jsonl');
    // Asking for the other format's type is not asking for this one.
    expect(rawMediaType('jsonl', 'text/html, application/jsonc')).toBe('text/plain');
    expect(rawMediaType('jsonc', 'text/html, application/jsonl')).toBe('text/plain');
    expect(rawMediaType('json', browser)).toBe('application/json');
  });
});
