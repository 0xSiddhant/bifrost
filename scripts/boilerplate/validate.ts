/**
 * What a Boilerplate snapshot must be before the generator writes it
 * (PLAN-47). Each function lists every problem, so one refresh run shows all
 * of them; an empty list means write. The client's `boilerplateData.test.ts`
 * holds the committed files to the same bar.
 */
import type { GitignoreData, LicenseData } from '../../client/src/features/boilerplate/data/types.js';
import { RULE_KINDS } from './sources.js';

/** What the tool is built around: a refresh that loses one stops. */
export const REQUIRED_TEMPLATES = ['Swift', 'Node', 'Python', 'Global/macOS'] as const;
export const REQUIRED_LICENSES = ['mit', 'apache-2.0', 'gpl-3.0'] as const;
export const MIN_TEMPLATES = 100;
export const MIN_LICENSES = 30;

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function sourceProblems(source: GitignoreData['source'], label: string): string[] {
  const problems: string[] = [];
  if (!/^[\w.-]+\/[\w.-]+$/.test(source.repo))
    problems.push(`${label}: source.repo "${source.repo}"`);
  if (!/^[0-9a-f]{40}$/.test(source.commit))
    problems.push(`${label}: source.commit "${source.commit}"`);
  if (source.license.trim() === '') problems.push(`${label}: no source.license`);
  return problems;
}

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  return values.filter((value) => (seen.has(value) ? true : (seen.add(value), false)));
}

export function validateGitignore(data: GitignoreData): string[] {
  const problems: string[] = [];
  if (!isIsoDate(data.generatedAt)) problems.push(`gitignore: generatedAt "${data.generatedAt}"`);
  problems.push(...sourceProblems(data.source, 'gitignore'));
  if (data.templates.length < MIN_TEMPLATES) {
    problems.push(
      `gitignore: ${data.templates.length} templates, expected at least ${MIN_TEMPLATES}`,
    );
  }
  for (const id of duplicates(data.templates.map((t) => t.id)))
    problems.push(`gitignore: "${id}" twice`);
  for (const t of data.templates) {
    const expected = t.group === 'global' ? `Global/${t.name}` : t.name;
    if (t.name.trim() === '' || t.id !== expected)
      problems.push(`gitignore: "${t.id}" id, name and group disagree`);
    if (t.body.trim() === '') problems.push(`gitignore: "${t.id}" is empty`);
  }
  const ids = new Set(data.templates.map((t) => t.id));
  for (const id of REQUIRED_TEMPLATES)
    if (!ids.has(id)) problems.push(`gitignore: "${id}" is missing`);
  return problems;
}

export function validateLicenses(data: LicenseData): string[] {
  const problems: string[] = [];
  if (!isIsoDate(data.generatedAt)) problems.push(`licenses: generatedAt "${data.generatedAt}"`);
  problems.push(...sourceProblems(data.source, 'licenses'));
  for (const kind of RULE_KINDS) {
    const rules = data.rules[kind];
    if (rules.length === 0) problems.push(`licenses: no ${kind} rules`);
    for (const key of duplicates(rules.map((r) => r.key)))
      problems.push(`licenses: ${kind} rule "${key}" twice`);
  }
  if (data.licenses.length < MIN_LICENSES) {
    problems.push(`licenses: ${data.licenses.length} licences, expected at least ${MIN_LICENSES}`);
  }
  for (const key of duplicates(data.licenses.map((l) => l.key)))
    problems.push(`licenses: "${key}" twice`);
  for (const license of data.licenses) {
    if (license.body.trim() === '') problems.push(`licenses: "${license.key}" has no text`);
    for (const kind of RULE_KINDS) {
      const known = new Set(data.rules[kind].map((r) => r.key));
      for (const key of license[kind]) {
        if (!known.has(key))
          problems.push(
            `licenses: "${license.key}" names ${kind} rule "${key}", which rules.yml lacks`,
          );
      }
    }
  }
  if (!data.licenses.some((l) => l.featured)) problems.push('licenses: none is featured');
  const keys = new Set(data.licenses.map((l) => l.key));
  for (const key of REQUIRED_LICENSES)
    if (!keys.has(key)) problems.push(`licenses: "${key}" is missing`);
  return problems;
}
