import type {
  GitignoreTemplate,
  LicenseData,
  LicenseRecord,
  LicenseRule,
  RuleKind,
} from '../data/types';

/**
 * Boilerplate's pure logic (PLAN-47): composing a `.gitignore` from GitHub's
 * templates and filling a licence the way GitHub does. The data is the bundled
 * snapshot (`data/*.json`, `scripts/gen-boilerplate.ts`); nothing here or in
 * the panes contacts anything.
 */

/**
 * The chosen templates, in the order chosen, each under `### Name ###` and
 * separated by one blank line. Bodies are verbatim (their trailing blank lines
 * aside) and **never de-duplicated**: `.gitignore` is order-sensitive, and a
 * later `!pattern` re-includes what an earlier line excluded, so dropping a
 * "repeated" line can change what the file means.
 */
export function composeGitignore(
  selected: readonly string[],
  templates: readonly GitignoreTemplate[],
): string {
  const byId = new Map(templates.map((template) => [template.id, template]));
  const sections = selected.flatMap((id) => {
    const template = byId.get(id);
    return template ? [`### ${template.name} ###\n${template.body.replace(/\n+$/, '')}`] : [];
  });
  return sections.length === 0 ? '' : `${sections.join('\n\n')}\n`;
}

/** A lone carriage return (macOS's `Icon[\r]`), which a paste can turn into a line break. */
export function hasLoneCarriageReturn(text: string): boolean {
  return /\r(?!\n)/.test(text);
}

/**
 * The templates matching what the visitor typed: every word must appear in
 * the id (`Global/macOS`), ignoring case, so "global mac" and "mac" both find
 * macOS.
 */
export function filterTemplates(
  query: string,
  templates: readonly GitignoreTemplate[],
): GitignoreTemplate[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...templates];
  return templates.filter((template) => {
    const id = template.id.toLowerCase();
    return words.every((word) => id.includes(word));
  });
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

/** The two groups the list shows, each by name. */
export function groupTemplates(
  templates: readonly GitignoreTemplate[],
): Record<GitignoreTemplate['group'], GitignoreTemplate[]> {
  return {
    root: templates.filter((template) => template.group === 'root').sort(byName),
    global: templates.filter((template) => template.group === 'global').sort(byName),
  };
}

/** GitHub's featured licences first, then the rest, each by name. */
export function orderLicenses(licenses: readonly LicenseRecord[]): LicenseRecord[] {
  return [...licenses].sort((a, b) => Number(b.featured) - Number(a.featured) || byName(a, b));
}

/**
 * The fields GitHub fills when it adds a licence to a repository (the
 * catalogue's "auto-populated fields"), in the order the pane asks for them,
 * with the pane's label for each. Only these tokens are ever filled; any other
 * bracketed text is the licence's own and stays as published.
 */
export const LICENSE_FIELDS = [
  { key: 'year', label: 'Year' },
  { key: 'fullname', label: 'Copyright holder' },
  { key: 'project', label: 'Project name' },
  { key: 'projecturl', label: 'Project URL' },
  { key: 'email', label: 'Email' },
  { key: 'login', label: 'GitHub username' },
  { key: 'description', label: 'Project description' },
] as const;

export type LicenseField = (typeof LICENSE_FIELDS)[number]['key'];
export type LicenseValues = Partial<Record<LicenseField, string>>;

const token = (field: LicenseField) => `[${field}]`;

/** The fields a licence's text asks for, in `LICENSE_FIELDS` order. */
export function licenseFields(body: string): LicenseField[] {
  return LICENSE_FIELDS.map((field) => field.key).filter((key) => body.includes(token(key)));
}

/** Fills each field that has a value; an empty one keeps its token visible. */
export function fillLicense(body: string, values: LicenseValues): string {
  let text = body;
  for (const { key } of LICENSE_FIELDS) {
    const value = values[key]?.trim();
    if (value) text = text.split(token(key)).join(value);
  }
  return text;
}

/** The fields this licence needs that are still empty. */
export function unfilledFields(body: string, values: LicenseValues): LicenseField[] {
  return licenseFields(body).filter((key) => !values[key]?.trim());
}

/**
 * Placeholder-looking text still in a licence, in order of first appearance:
 * `[yyyy]`, `[name of copyright owner]`, `<name of author>`. A bracket after a
 * letter is the licence's own wording (CeCILL's `L[ogiciel]`), not a token.
 */
export function leftoverPlaceholders(text: string): string[] {
  const found = text.match(/(?<![A-Za-z])(\[[a-z][a-z ]{1,40}\]|<[a-z][a-z ]{1,40}>)/g) ?? [];
  return [...new Set(found)];
}

/** The year a licence defaults to: this browser's. */
export function currentYear(now: Date = new Date()): string {
  return String(now.getFullYear());
}

export const RULE_HEADINGS: Record<RuleKind, string> = {
  permissions: 'Permissions',
  conditions: 'Conditions',
  limitations: 'Limitations',
};

/**
 * A licence's rules in GitHub's wording, per kind. The data test proves every
 * key has wording; a key without one still shows, as itself.
 */
export function describeRules(
  license: LicenseRecord,
  rules: LicenseData['rules'],
): Record<RuleKind, LicenseRule[]> {
  const describe = (kind: RuleKind): LicenseRule[] => {
    const wording = new Map(rules[kind].map((rule) => [rule.key, rule]));
    return license[kind].map((key) => wording.get(key) ?? { key, label: key, description: '' });
  };
  return {
    permissions: describe('permissions'),
    conditions: describe('conditions'),
    limitations: describe('limitations'),
  };
}
