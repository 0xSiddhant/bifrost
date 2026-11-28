import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  FORMAT_FILE,
  JSONL_MESSAGES,
  JSON_FORMATS,
  asJsonFormat,
  decodeJsonlFile,
  formatJsonl,
  isValidJsonl,
  jsonStats,
  jsonlLineAt,
  jsonlLineStart,
  jsonlToJsonArray,
  minifyJson,
  minifyJsonl,
  parseJsonValue,
  parseJsonl,
  pathAt,
  recordText,
  sortJsonKeys,
  sortJsonlKeys,
  validateJson,
} from './index';

// Read with fs, as the server reads it: Vite's JSON loader refuses the
// unpaired-surrogate escapes the table needs, which JSON.parse accepts.
const sharedCases = JSON.parse(
  readFileSync(fileURLToPath(new URL('./jsonl.cases.json', import.meta.url)), 'utf8'),
) as { cases: Array<{ note: string; text: string; valid: boolean }> };

/**
 * JSON Lines (PLAN-44): one strict JSON value per physical line. Strict JSON's
 * and JSONC's own behaviour is pinned by `json.test.ts` and `jsonc.test.ts`.
 */

/** Line and column (1-based) of an offset, counting LF line breaks. */
function lineCol(text: string, offset: number): string {
  const before = text.slice(0, offset);
  const line = before.split('\n').length;
  return `${line}:${offset - (before.lastIndexOf('\n') + 1) + 1}`;
}

const where = (text: string) =>
  parseJsonl(text).issues.map((issue) => `${lineCol(text, issue.offset)} ${issue.message}`);

describe('the format contract', () => {
  it('is a third format, read defensively', () => {
    expect(JSON_FORMATS).toEqual(['json', 'jsonc', 'jsonl']);
    expect(FORMAT_FILE.jsonl).toEqual({
      extension: '.jsonl',
      mimeType: 'application/jsonl',
      label: 'JSONL',
    });
    expect(asJsonFormat('jsonl')).toBe('jsonl');
    expect(asJsonFormat('jsonc')).toBe('jsonc');
    // Old drafts, seeds and hubs carry no format, or one this build never knew.
    expect(asJsonFormat(undefined)).toBe('json');
    expect(asJsonFormat('ndjson')).toBe('json');
  });
});

describe('parseJsonl', () => {
  it('accepts every JSON value type as a record', () => {
    const text = '{"a": 1}\n[1, "two", null]\n"a string"\n-1.5e3\ntrue\nfalse\nnull\n';
    const doc = parseJsonl(text);
    expect(doc.issues).toEqual([]);
    expect(doc.lines.map((line) => recordText(text, line))).toEqual([
      '{"a": 1}',
      '[1, "two", null]',
      '"a string"',
      '-1.5e3',
      'true',
      'false',
      'null',
    ]);
    expect(doc.lines.map((line) => line.line)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('reads an array or object on one line as one record, not its members', () => {
    const doc = parseJsonl('[{"a": 1}, {"b": 2}]');
    expect(doc.lines).toHaveLength(1);
    expect(doc.issues).toEqual([]);
  });

  it('keeps the whitespace around a record out of its value', () => {
    const text = '  {"a": 1}\t\n';
    const [line] = parseJsonl(text).lines;
    expect(line && recordText(text, line)).toBe('{"a": 1}');
    expect(line?.from).toBe(0);
    expect(line?.to).toBe(11);
  });

  it('ends lines at LF and CRLF, and a final terminator opens no record', () => {
    expect(parseJsonl('1\n2').lines).toHaveLength(2);
    expect(parseJsonl('1\n2\n').lines).toHaveLength(2);
    expect(parseJsonl('1\r\n2\r\n').lines).toHaveLength(2);
    expect(parseJsonl('1\r\n2\r\n').issues).toEqual([]);
    // Mixed endings are still endings.
    expect(parseJsonl('1\r\n2\n3').issues).toEqual([]);
    // A CRLF's CR is the line break's, not the line's.
    const [first] = parseJsonl('{"a":1}\r\n').lines;
    expect(first?.to).toBe(7);
  });

  it('never splits records at a bare CR, and says why', () => {
    const text = '{"a": 1}\r{"b": 2}\n';
    const doc = parseJsonl(text);
    expect(doc.lines).toHaveLength(1);
    expect(where(text)).toEqual([`1:9 ${JSONL_MESSAGES.bareCr}`]);
    // At the end of the text too: no LF follows it.
    expect(where('1\n2\r')).toEqual([`2:2 ${JSONL_MESSAGES.bareCr}`]);
    // Inside a string, where the parser alone would call the string unterminated.
    expect(where('{"a": "x\ry"}')).toEqual([`1:9 ${JSONL_MESSAGES.bareCr}`]);
    // It wins over a syntax error earlier on its line, which shows once it is fixed.
    expect(where('{"a" 1}\r')).toEqual([`1:8 ${JSONL_MESSAGES.bareCr}`]);
    expect(where('{"a" 1}')[0]).toMatch(/^1:6 /);
  });

  it('treats an empty document as invalid', () => {
    expect(parseJsonl('').lines).toEqual([]);
    expect(where('')).toEqual([`1:1 ${JSONL_MESSAGES.empty}`]);
    expect(isValidJsonl('')).toBe(false);
  });

  it('reports a blank or whitespace-only line rather than skip it', () => {
    expect(where('{"a": 1}\n\n{"b": 2}')).toEqual([`2:1 ${JSONL_MESSAGES.blank}`]);
    expect(where('1\n  \t\n2')).toEqual([`2:1 ${JSONL_MESSAGES.blank}`]);
    expect(where('\n')).toEqual([`1:1 ${JSONL_MESSAGES.blank}`]);
    // Two final line breaks: the second ends a blank record.
    expect(where('1\n\n')).toEqual([`2:1 ${JSONL_MESSAGES.blank}`]);
    expect(where('1\r\n\r\n2')).toEqual([`2:1 ${JSONL_MESSAGES.blank}`]);
    // Only spaces and tabs count as blank; anything else is a broken record.
    expect(where('1\n \n2')[0]).toMatch(/^2:1 Unexpected token/);
  });

  it('refuses JSONC and JSON5 syntax', () => {
    expect(where('{"a": 1} // note')).toEqual(['1:10 Comments are not valid JSON']);
    expect(where('{"a": 1, /* c */ "b": 2}')).toEqual(['1:10 Comments are not valid JSON']);
    expect(where('[1, 2,]')[0]).toMatch(/^1:7 /);
    expect(where('{"a": 1,}')[0]).toMatch(/^1:9 /);
    expect(where("{'a': 1}")).toHaveLength(1);
    expect(where('{a: 1}')).toHaveLength(1);
    expect(where('NaN')).toHaveLength(1);
    expect(where('0x10')).toHaveLength(1);
  });

  it('refuses a value that spans lines, and says that is why', () => {
    const text = '{\n  "a": 1\n}';
    const issues = where(text);
    expect(issues).toHaveLength(3);
    expect(issues[0]).toBe(`1:2 Expected "}" to close the object: ${JSONL_MESSAGES.oneLine}`);
    expect(where('{"a": [1, 2')[0]).toContain(JSONL_MESSAGES.oneLine);
  });

  it('keeps an escaped line break as string content', () => {
    const text = '{"text": "one\\ntwo"}\n{"text": "\\r\\n"}\n';
    expect(parseJsonl(text).issues).toEqual([]);
    expect(parseJsonl(text).lines).toHaveLength(2);
    // A literal line break inside a string ends the line, and the string with it.
    expect(where('{"text": "one\ntwo"}')[0]).toMatch(/^1:10 Unterminated string/);
  });

  it('reports every invalid line with its line, column and offset', () => {
    const text = ['{"ok": 1}', '{"a" 1}', '{"ok": 2}', '[1, 2', '"fine"'].join('\n');
    const doc = parseJsonl(text);
    expect(doc.lines.map((line) => line.issue === null)).toEqual([true, false, true, false, true]);
    expect(where(text)).toEqual([
      '2:6 Expected ":" after the property name',
      `4:6 Expected "]" to close the array: ${JSONL_MESSAGES.oneLine}`,
    ]);
    // The offset is the document's, and points at the problem itself.
    expect(text[doc.issues[0]?.offset ?? -1]).toBe('1');
    // Valid lines stay readable beside the broken ones.
    expect(doc.lines.filter((line) => line.value).map((line) => recordText(text, line))).toEqual([
      '{"ok": 1}',
      '{"ok": 2}',
      '"fine"',
    ]);
  });

  it('refuses a byte-order mark and unpaired surrogates', () => {
    expect(where('﻿{"a": 1}')).toEqual([`1:1 ${JSONL_MESSAGES.bom}`]);
    // Anywhere else U+FEFF is an ordinary token error, not a BOM.
    expect(where('1\n﻿2')[0]).toMatch(/^2:1 Unexpected token/);
    expect(where('"\ud800"')).toEqual([`1:2 ${JSONL_MESSAGES.surrogate}`]);
    expect(where('"ok"\n"\udc00x"')).toEqual([`2:2 ${JSONL_MESSAGES.surrogate}`]);
    // A paired surrogate is an ordinary character, and an escaped one is text.
    expect(where('"😀"\n"\\ud800"')).toEqual([]);
  });

  it('agrees with JSON.parse on what a record is', () => {
    const records = ['1', '"\\u00e9"', '[]', '{}', '0', '-0', '1e400', '"\\/"'];
    for (const record of records) expect(isValidJsonl(record)).toBe(true);
    for (const bad of ['01', '1.', '.5', '+1', '"\t"', '"\\x41"', 'tru', '"a']) {
      expect(() => JSON.parse(bad)).toThrow();
      expect(isValidJsonl(bad)).toBe(false);
    }
  });

  it('finds the line an offset is on', () => {
    const text = '1\r\n22\n\n4';
    const doc = parseJsonl(text);
    expect(jsonlLineAt(doc, 0)?.line).toBe(1);
    // The CR and LF of a line break belong to the line they end.
    expect(jsonlLineAt(doc, 1)?.line).toBe(1);
    expect(jsonlLineAt(doc, 2)?.line).toBe(1);
    expect(jsonlLineAt(doc, 3)?.line).toBe(2);
    expect(jsonlLineAt(doc, 6)?.line).toBe(3);
    expect(jsonlLineAt(doc, text.length)?.line).toBe(4);
    expect(jsonlLineAt(parseJsonl(''), 0)).toBeNull();
  });
});

describe('the shared readers in JSONL', () => {
  const text = '{"a": {"b": [1, 2]}}\n{"c": 3}\n';

  it('validates line by line', () => {
    expect(validateJson(text, 'jsonl')).toEqual([]);
    expect(validateJson(text, 'json')).toHaveLength(1);
    expect(validateJson(text, 'jsonc')).toHaveLength(1);
  });

  it('counts nodes and depth over every valid record', () => {
    expect(jsonStats(text, 'jsonl')).toMatchObject({ nodes: 7, depth: 4, valid: true, lines: 3 });
    expect(jsonStats('{"a": 1}\n{oops}', 'jsonl')).toMatchObject({ nodes: 2, valid: false });
  });

  it('reads a path from the record on the offset line', () => {
    expect(pathAt(text, text.indexOf('2]'), 'jsonl')).toBe('a.b[1]');
    expect(pathAt(text, text.indexOf('3'), 'jsonl')).toBe('c');
  });

  it('has no single document value', () => {
    expect(parseJsonValue('{"a": 1}', 'jsonl')).toBeUndefined();
  });
});

describe('JSONL transforms', () => {
  const RAW = '{"big": 9007199254740993, "ratio": 1.50, "e": 1E+2, "s": "\\u00e9\\n"}';

  it('formats each record on its own line, raw tokens kept', () => {
    const text = `{"a":1,"b":[1,2,{"c":null}],"d":{}}\r\n  [ ]  \n${RAW}\n`;
    expect(formatJsonl(text)).toBe(`{"a": 1, "b": [1, 2, {"c": null}], "d": {}}\r\n[]\n${RAW}\n`);
  });

  it('minifies each record on its own line, raw tokens kept', () => {
    const text = `{ "a" : 1 , "b" : [ 1 , 2 ] }\n${RAW}`;
    expect(minifyJsonl(text)).toBe(
      '{"a":1,"b":[1,2]}\n{"big":9007199254740993,"ratio":1.50,"e":1E+2,"s":"\\u00e9\\n"}',
    );
    expect(minifyJson(text, 'jsonl')).toBe(minifyJsonl(text));
  });

  it('sorts keys inside each record, never the records or array elements', () => {
    const text =
      '{"b": 1, "a": {"z": 0, "y": [3, 1, 2]}}\n[{"y": 1, "x": 2}]\n"z"\n{"b": 1.50, "a": 9007199254740993}\n';
    const sorted = sortJsonlKeys(text);
    expect(sorted).toBe(
      '{"a": {"y": [3, 1, 2], "z": 0}, "b": 1}\n[{"x": 2, "y": 1}]\n"z"\n{"a": 9007199254740993, "b": 1.50}\n',
    );
    expect(sortJsonKeys(text, 'jsonl')).toBe(sorted);
    // The same order strict JSON's Sort keys gives a single record.
    const single = '{"b": 1, "10": 2, "2": 3, "a": 4}';
    expect(sortJsonlKeys(single)).toBe('{"2": 3, "10": 2, "a": 4, "b": 1}');
    expect(JSON.parse(sortJsonKeys(single, 'json') ?? '')).toEqual(
      JSON.parse(sortJsonlKeys(single) ?? ''),
    );
  });

  it('keeps the number and order of lines through every transform', () => {
    const text = Array.from({ length: 50 }, (_, i) => `{"i": ${i}, "a": [${i}]}`).join('\n');
    for (const out of [formatJsonl(text), minifyJsonl(text), sortJsonlKeys(text)]) {
      expect(out).not.toBeNull();
      const doc = parseJsonl(out ?? '');
      expect(doc.issues).toEqual([]);
      expect(doc.lines.map((line) => JSON.parse(recordText(out ?? '', line) ?? '').i)).toEqual(
        Array.from({ length: 50 }, (_, i) => i),
      );
    }
  });

  it('refuses the whole document when any line is invalid', () => {
    const text = '{"a":1}\n{"b" 2}\n';
    expect(formatJsonl(text)).toBeNull();
    expect(minifyJsonl(text)).toBeNull();
    expect(sortJsonlKeys(text)).toBeNull();
    expect(minifyJson(text, 'jsonl')).toBe(text);
    expect(formatJsonl('')).toBeNull();
  });
});

describe('jsonlToJsonArray', () => {
  it('wraps the records as written in one strict JSON array', () => {
    const text = '{"big": 9007199254740993}\n1.50\r\n  "s"  \n[1,2]\nnull\n';
    const out = jsonlToJsonArray(text);
    expect(out).toBe('[\n  {"big": 9007199254740993},\n  1.50,\n  "s",\n  [1,2],\n  null\n]');
    expect(validateJson(out ?? '', 'json')).toEqual([]);
    const values = JSON.parse(out ?? '') as unknown[];
    const lines = parseJsonl(text).lines;
    expect(values).toEqual(lines.map((line) => JSON.parse(recordText(text, line) ?? '')));
  });

  it('refuses a document with an invalid line, and an empty one', () => {
    expect(jsonlToJsonArray('1\n\n2')).toBeNull();
    expect(jsonlToJsonArray('')).toBeNull();
  });
});

describe('decodeJsonlFile', () => {
  const bytes = (...values: number[]) => new Uint8Array(values);
  const utf8 = (text: string) => new TextEncoder().encode(text);

  it('reads UTF-8 as it is', () => {
    expect(decodeJsonlFile(utf8('{"é": 1}\r\n2\n'))).toEqual({
      ok: true,
      text: '{"é": 1}\r\n2\n',
      bom: false,
    });
  });

  it('keeps a byte-order mark, so it is reported rather than dropped', () => {
    const result = decodeJsonlFile(bytes(0xef, 0xbb, 0xbf, 0x31));
    expect(result).toEqual({ ok: true, text: '﻿1', bom: true });
    expect(result.ok && where(result.text)).toEqual([`1:1 ${JSONL_MESSAGES.bom}`]);
  });

  it('refuses bytes that are not UTF-8', () => {
    const result = decodeJsonlFile(bytes(0x22, 0xff, 0x22));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/not valid UTF-8/);
    // A truncated sequence and an overlong one, too.
    expect(decodeJsonlFile(bytes(0x22, 0xe2, 0x82)).ok).toBe(false);
    expect(decodeJsonlFile(bytes(0xc0, 0xaf)).ok).toBe(false);
  });

  it('refuses a bare CR, which the editor would turn into a line break', () => {
    const result = decodeJsonlFile(utf8('1\r\n2\r3'));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/^line 2 has a lone carriage return/);
    expect(decodeJsonlFile(utf8('1\r')).ok).toBe(false);
  });
});

describe('the shared JSONL table (with the server)', () => {
  it('reads it', () => {
    expect(sharedCases.cases.length).toBeGreaterThan(20);
  });

  for (const { note, text, valid } of sharedCases.cases) {
    it(`${valid ? 'accepts' : 'refuses'} ${note}`, () => {
      expect(isValidJsonl(text)).toBe(valid);
      // A refused document always says where.
      if (!valid) expect(parseJsonl(text).issues.length).toBeGreaterThan(0);
    });
  }
});

describe('jsonlLineStart', () => {
  it('finds a line by counting line breaks, as parseJsonl does', () => {
    const text = '1\r\n22\n\n4\n';
    const doc = parseJsonl(text);
    for (const line of doc.lines) expect(jsonlLineStart(text, line.line)).toBe(line.from);
    // A final line break opens no line, and there is no line 0.
    expect(jsonlLineStart(text, 5)).toBeNull();
    expect(jsonlLineStart(text, 0)).toBeNull();
    expect(jsonlLineStart('', 1)).toBeNull();
  });
});
