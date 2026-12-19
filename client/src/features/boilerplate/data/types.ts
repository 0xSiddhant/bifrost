/**
 * The Boilerplate tool's bundled data (PLAN-47): the shape
 * `scripts/gen-boilerplate.ts` writes, the panes read and
 * `boilerplateData.test.ts` checks. The committed JSON files are the contract.
 *
 * Both come from a shallow clone of one GitHub repository each, never from the
 * page: `github/gitignore` for the templates, `github/choosealicense.com` (the
 * catalogue GitHub's licences API and licence picker are built from) for the
 * licences.
 */

/** Where a snapshot came from, shown in the tool's footer. */
export interface SnapshotSource {
  /** `owner/name` on GitHub. */
  repo: string;
  /** The clone's commit, 40 hex characters. */
  commit: string;
  /** The SPDX id of the licence the repository's content is offered under. */
  license: string;
}

export interface GitignoreData {
  /** ISO date (`YYYY-MM-DD`) the snapshot was generated. */
  generatedAt: string;
  source: SnapshotSource;
  templates: GitignoreTemplate[];
}

export interface GitignoreTemplate {
  /** The path without the extension: `Swift`, `Global/macOS`. Unique. */
  id: string;
  /** What the list shows: the last path segment. */
  name: string;
  group: 'root' | 'global';
  /** The file's text, unchanged apart from `\r\n` line endings made `\n`. */
  body: string;
}

export type RuleKind = 'permissions' | 'conditions' | 'limitations';

/**
 * One of GitHub's licence properties, in GitHub's wording (CC BY 3.0). Keyed
 * per kind: `patent-use` is a permission in one list and a limitation in
 * another, with different meanings.
 */
export interface LicenseRule {
  key: string;
  label: string;
  description: string;
}

export interface LicenseData {
  /** ISO date (`YYYY-MM-DD`) the snapshot was generated. */
  generatedAt: string;
  source: SnapshotSource;
  rules: Record<RuleKind, LicenseRule[]>;
  licenses: LicenseRecord[];
}

export interface LicenseRecord {
  /** GitHub's key: `mit`, `apache-2.0`. Unique. */
  key: string;
  name: string;
  spdxId: string | null;
  featured: boolean;
  /** GitHub's one-line description. */
  description: string;
  /** GitHub's rule keys, in GitHub's order. */
  permissions: string[];
  conditions: string[];
  limitations: string[];
  /** The text with its placeholders as GitHub publishes it. */
  body: string;
}
