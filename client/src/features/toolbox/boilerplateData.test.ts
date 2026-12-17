import { describe, expect, it } from 'vitest';
import gitignoreRaw from './data/gitignore.json?raw';
import licensesRaw from './data/licenses.json?raw';
import type { GitignoreData, LicenseData, RuleKind } from './data/types';
import {
  LICENSE_FIELDS,
  fillLicense,
  leftoverPlaceholders,
  licenseFields,
} from './lib/boilerplate';

/**
 * The committed snapshot (PLAN-47), held to the bar `scripts/gen-boilerplate.ts`
 * checks before it writes. Deliberately no test of its age: one that failed
 * because the calendar moved would be a time bomb. A refresh is a person's
 * `./bifrost boilerplate` before a release.
 */
const gitignore = JSON.parse(gitignoreRaw) as GitignoreData;
const licenses = JSON.parse(licensesRaw) as LicenseData;
const KINDS: RuleKind[] = ['permissions', 'conditions', 'limitations'];

describe('the committed snapshot as text', () => {
  it.each([
    ['gitignore.json', gitignoreRaw],
    ['licenses.json', licensesRaw],
  ])('%s holds nothing the standalone guard refuses', (_name, raw) => {
    // The same needles as scripts/check-standalone.ts: every / is written \/.
    for (const needle of ['/api/', 'EventSource', '/go/']) expect(raw).not.toContain(needle);
    expect(raw).not.toMatch(/(?<!\\)\//);
  });

  it.each([
    ['gitignore.json', gitignoreRaw, 'templates'],
    ['licenses.json', licensesRaw, 'licenses'],
  ])('%s is one record per line, so a refresh diffs per record', (_name, raw, key) => {
    const lines = raw.split('\n');
    expect(lines[0]).toMatch(new RegExp(`"${key}":\\[$`));
    expect(lines.at(-2)).toBe(']}');
    expect(lines.at(-1)).toBe('');
  });
});

describe.each([
  ['gitignore', gitignore],
  ['licenses', licenses],
] as const)('%s provenance', (_name, data) => {
  it('carries a valid date and its source', () => {
    expect(data.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Number.isNaN(Date.parse(data.generatedAt))).toBe(false);
    expect(data.source.repo).toMatch(/^github\//);
    expect(data.source.commit).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe('the .gitignore templates', () => {
  const ids = gitignore.templates.map((template) => template.id);

  it('come from github/gitignore, under CC0', () => {
    expect(gitignore.source).toMatchObject({ repo: 'github/gitignore', license: 'CC0-1.0' });
  });

  it('are many, unique, named after their path, and none empty', () => {
    expect(gitignore.templates.length).toBeGreaterThanOrEqual(100);
    expect(new Set(ids).size).toBe(ids.length);
    for (const template of gitignore.templates) {
      expect(template.id).toBe(
        template.group === 'global' ? `Global/${template.name}` : template.name,
      );
      expect(template.body.trim()).not.toBe('');
      expect(template.body).not.toContain('\r\n');
    }
  });

  it('include the ones the tool is built around', () => {
    for (const id of ['Swift', 'Node', 'Python', 'Global/macOS', 'Global/Xcode'])
      expect(ids).toContain(id);
  });
});

describe('the licences', () => {
  const keys = licenses.licenses.map((license) => license.key);

  it("come from GitHub's catalogue, whose content is CC BY 3.0", () => {
    expect(licenses.source).toMatchObject({
      repo: 'github/choosealicense.com',
      license: 'CC-BY-3.0',
    });
  });

  it('are many, unique, featured where GitHub features them, and none empty', () => {
    expect(licenses.licenses.length).toBeGreaterThanOrEqual(30);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of ['mit', 'apache-2.0', 'gpl-3.0']) {
      expect(licenses.licenses.find((license) => license.key === key)?.featured).toBe(true);
    }
    for (const license of licenses.licenses) {
      expect(license.name.trim()).not.toBe('');
      expect(license.description.trim()).not.toBe('');
      expect(license.body.trim()).not.toBe('');
      expect(license.body.endsWith('\n')).toBe(true);
    }
  });

  it('name only rules GitHub words, per kind', () => {
    for (const kind of KINDS) {
      const worded = new Set(licenses.rules[kind].map((rule) => rule.key));
      expect(worded.size).toBe(licenses.rules[kind].length);
      for (const license of licenses.licenses) {
        for (const key of license[kind])
          expect(worded, `${license.key} ${kind}: ${key}`).toContain(key);
      }
    }
  });

  it('ask only for fields the pane can fill', () => {
    // With every field filled, a one-word [token] still left is either the
    // licence's own (Apache's [yyyy], in its appendix) or a field GitHub has
    // added since: that would reach visitors as an unexplained leftover, so a
    // refresh that brings one stops here and a person adds it to the pane.
    const LICENCES_OWN = ['[yyyy]'];
    const everything = Object.fromEntries(LICENSE_FIELDS.map((field) => [field.key, 'X']));
    for (const license of licenses.licenses) {
      const left = leftoverPlaceholders(fillLicense(license.body, everything)).filter((p) =>
        /^\[[a-z]+\]$/.test(p),
      );
      for (const token of left) expect(LICENCES_OWN, `${license.key}: ${token}`).toContain(token);
    }
    expect(licenseFields(licenses.licenses.find((l) => l.key === 'mit')?.body ?? '')).toEqual([
      'year',
      'fullname',
    ]);
  });
});
