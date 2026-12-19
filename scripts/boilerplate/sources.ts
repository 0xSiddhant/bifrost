/**
 * The Boilerplate generator's readers (PLAN-47): one file of a clone in, one
 * record out. Pure, so the tests need no network, no `git` and no clone; the
 * shell (`scripts/gen-boilerplate.ts`) does the cloning and the reading.
 */
import { parse as parseYaml } from 'yaml';
import type {
  GitignoreTemplate,
  LicenseRecord,
  LicenseRule,
  RuleKind,
} from '../../client/src/features/boilerplate/data/types.js';

export const RULE_KINDS: readonly RuleKind[] = ['permissions', 'conditions', 'limitations'];

/**
 * The fields GitHub fills in a licence when it creates a repository with one,
 * as the catalogue's README lists them ("Auto-populated fields"). The tool
 * fills the same set, so a licence copied from it reads as GitHub's would.
 */
export const GITHUB_FIELDS = [
  'fullname',
  'login',
  'email',
  'project',
  'description',
  'year',
  'projecturl',
] as const;

/** `\r\n` becomes `\n`; a lone `\r` is content (`Global/macOS` has `Icon[\r]`). */
export function toLf(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

/**
 * A template from its path in the clone (`Swift.gitignore`,
 * `Global/macOS.gitignore`) and its text. Null for anything that is not a
 * template at the root or in `Global/`, so the caller can hand it a listing.
 */
export function templateFromFile(relPath: string, text: string): GitignoreTemplate | null {
  const match = /^(Global\/)?([^/]+)\.gitignore$/.exec(relPath);
  if (!match || match[2] === undefined) return null;
  const name = match[2];
  return {
    id: match[1] ? `Global/${name}` : name,
    name,
    group: match[1] ? 'global' : 'root',
    body: toLf(text),
  };
}

/** Code-point order: the same on every machine, unlike `localeCompare`. */
export function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** `github/gitignore` must still be CC0: anything else and the owner decides. */
export function gitignoreRepoLicense(licenseText: string): 'CC0-1.0' | null {
  return /^\s*CC0 1\.0 Universal\b/.test(licenseText) ? 'CC0-1.0' : null;
}

/**
 * The catalogue's content (descriptions and rule wording) is CC BY 3.0, which
 * its README states; its code is MIT. If that sentence changes, so may the
 * terms, and the generator stops.
 */
export function catalogueContentLicense(readme: string): 'CC-BY-3.0' | null {
  return /content of this project itself is licensed under the \[Creative Commons Attribution 3\.0 Unported license\]/.test(
    readme,
  )
    ? 'CC-BY-3.0'
    : null;
}

export class SourceError extends Error {}

/** `---` front matter, then the body. */
function splitFrontMatter(text: string, where: string): { meta: unknown; body: string } {
  const lf = toLf(text);
  if (!lf.startsWith('---\n')) throw new SourceError(`${where}: no front matter`);
  const end = lf.indexOf('\n---\n', 3);
  if (end === -1) throw new SourceError(`${where}: the front matter is not closed`);
  return { meta: parseYaml(lf.slice(4, end + 1)), body: lf.slice(end + 5) };
}

function stringList(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new SourceError(`${where}: expected a list of strings`);
  }
  return value as string[];
}

function text(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new SourceError(`${where}: expected text`);
  }
  return value.trim();
}

/**
 * One licence from `_licenses/<key>.txt`. The body is the text after the front
 * matter with its leading blank lines and trailing whitespace dropped and one
 * newline put back, so a file ends as a `LICENSE` should.
 */
export function licenseFromFile(key: string, fileText: string): LicenseRecord {
  const where = `_licenses/${key}.txt`;
  const { meta, body } = splitFrontMatter(fileText, where);
  if (typeof meta !== 'object' || meta === null)
    throw new SourceError(`${where}: empty front matter`);
  const fields = meta as Record<string, unknown>;
  const spdx = fields['spdx-id'];
  const trimmed = body.replace(/^\n+/, '').replace(/\s+$/, '');
  if (trimmed === '') throw new SourceError(`${where}: no licence text`);
  return {
    key,
    name: text(fields.title, `${where} title`),
    spdxId: typeof spdx === 'string' && spdx.trim() !== '' ? spdx.trim() : null,
    featured: fields.featured === true,
    description: text(fields.description, `${where} description`),
    permissions: stringList(fields.permissions ?? [], `${where} permissions`),
    conditions: stringList(fields.conditions ?? [], `${where} conditions`),
    limitations: stringList(fields.limitations ?? [], `${where} limitations`),
    body: `${trimmed}\n`,
  };
}

/** `_data/rules.yml`: each kind's `{ tag, label, description }` list. */
export function rulesFromYaml(yamlText: string): Record<RuleKind, LicenseRule[]> {
  const parsed: unknown = parseYaml(toLf(yamlText));
  if (typeof parsed !== 'object' || parsed === null) throw new SourceError('rules.yml: empty');
  const all = parsed as Record<string, unknown>;
  const read = (kind: RuleKind): LicenseRule[] => {
    const list = all[kind];
    if (!Array.isArray(list)) throw new SourceError(`rules.yml: no ${kind} list`);
    return list.map((entry: unknown, index) => {
      const where = `rules.yml ${kind}[${index}]`;
      if (typeof entry !== 'object' || entry === null)
        throw new SourceError(`${where}: not a rule`);
      const rule = entry as Record<string, unknown>;
      return {
        key: text(rule.tag, `${where} tag`),
        label: text(rule.label, `${where} label`),
        description: text(rule.description, `${where} description`),
      };
    });
  };
  return {
    permissions: read('permissions'),
    conditions: read('conditions'),
    limitations: read('limitations'),
  };
}

/**
 * Which of GitHub's fields a licence's text asks for (`[year]`, `[fullname]`
 * …), in `GITHUB_FIELDS` order, and any other bracketed lower-case token, for
 * the refresh's report: a new placeholder is something a person should see.
 */
export function scanPlaceholders(body: string): { fields: string[]; others: string[] } {
  const tokens = new Set([...body.matchAll(/\[([a-z][a-z ]{1,40})\]/g)].map((m) => m[1] ?? ''));
  const known = new Set<string>(GITHUB_FIELDS);
  return {
    fields: GITHUB_FIELDS.filter((field) => tokens.has(field)),
    others: [...tokens].filter((token) => !known.has(token)).sort(byCodePoint),
  };
}
