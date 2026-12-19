/**
 * `./bifrost boilerplate`: regenerates the Boilerplate tool's bundled data
 * (PLAN-47), `client/src/features/boilerplate/data/gitignore.json` and
 * `licenses.json`, from a shallow clone of `github/gitignore` and of
 * `github/choosealicense.com` (the catalogue GitHub's licence picker and
 * licences API are built from). Two clones, no API, no token, no rate limit.
 *
 * Run it before a release (docs/releasing.md) and review the diff: each
 * template and licence is one line. Everything is read, checked and
 * serialized before anything is written, so a failed clone, a changed licence,
 * a malformed file or a standalone-guard needle leaves the committed files as
 * they were. The pure parts live in `scripts/boilerplate/`, with their tests.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import type {
  GitignoreData,
  GitignoreTemplate,
  LicenseData,
} from '../client/src/features/boilerplate/data/types.js';
import { sameSnapshot, scanNeedles, serializeSnapshot } from './boilerplate/serialize.js';
import {
  byCodePoint,
  catalogueContentLicense,
  gitignoreRepoLicense,
  licenseFromFile,
  rulesFromYaml,
  scanPlaceholders,
  SourceError,
  templateFromFile,
} from './boilerplate/sources.js';
import { validateGitignore, validateLicenses } from './boilerplate/validate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'client', 'src', 'features', 'boilerplate', 'data');
const GITIGNORE_REPO = 'github/gitignore';
const CATALOGUE_REPO = 'github/choosealicense.com';

class Refusal extends Error {}

function clone(repo: string, into: string): string {
  try {
    execFileSync(
      'git',
      ['clone', '--depth', '1', '--quiet', `https://github.com/${repo}.git`, into],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );
    return execFileSync('git', ['-C', into, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString().trim();
    throw new Refusal(`could not clone ${repo}${stderr ? `: ${stderr}` : ''}`);
  }
}

/** A template may be a symlink to another (`Clojure` → `Leiningen`); never one out of the clone. */
function readInside(root: string, relPath: string): string {
  const real = fs.realpathSync(path.join(root, relPath));
  if (!real.startsWith(`${fs.realpathSync(root)}${path.sep}`)) {
    throw new Refusal(`${relPath} points outside the clone`);
  }
  return fs.readFileSync(real, 'utf8');
}

function readTemplates(root: string): GitignoreTemplate[] {
  const relPaths = [
    ...fs.readdirSync(root),
    ...fs.readdirSync(path.join(root, 'Global')).map((name) => `Global/${name}`),
  ];
  return relPaths
    .flatMap((relPath) => {
      if (!relPath.endsWith('.gitignore')) return [];
      const template = templateFromFile(relPath, readInside(root, relPath));
      return template ? [template] : [];
    })
    .sort((a, b) => byCodePoint(a.id, b.id));
}

function generate(
  work: string,
  today: string,
): { gitignore: string; licenses: string; report: string[] } {
  const gitignoreDir = path.join(work, 'gitignore');
  const gitignoreCommit = clone(GITIGNORE_REPO, gitignoreDir);
  const gitignoreLicense = gitignoreRepoLicense(
    fs.readFileSync(path.join(gitignoreDir, 'LICENSE'), 'utf8'),
  );
  if (!gitignoreLicense)
    throw new Refusal(`${GITIGNORE_REPO}'s LICENSE is no longer CC0: the owner decides`);

  const catalogueDir = path.join(work, 'choosealicense');
  const catalogueCommit = clone(CATALOGUE_REPO, catalogueDir);
  const catalogueLicense = catalogueContentLicense(
    fs.readFileSync(path.join(catalogueDir, 'README.md'), 'utf8'),
  );
  if (!catalogueLicense) {
    throw new Refusal(
      `${CATALOGUE_REPO}'s README no longer says its content is CC BY 3.0: the owner decides`,
    );
  }

  const gitignore: GitignoreData = {
    generatedAt: today,
    source: { repo: GITIGNORE_REPO, commit: gitignoreCommit, license: gitignoreLicense },
    templates: readTemplates(gitignoreDir),
  };
  const licenseDir = path.join(catalogueDir, '_licenses');
  const licenses: LicenseData = {
    generatedAt: today,
    source: { repo: CATALOGUE_REPO, commit: catalogueCommit, license: catalogueLicense },
    rules: rulesFromYaml(fs.readFileSync(path.join(catalogueDir, '_data', 'rules.yml'), 'utf8')),
    licenses: fs
      .readdirSync(licenseDir)
      .filter((name) => name.endsWith('.txt'))
      .map((name) =>
        licenseFromFile(name.slice(0, -4), fs.readFileSync(path.join(licenseDir, name), 'utf8')),
      )
      .sort((a, b) => byCodePoint(a.key, b.key)),
  };

  const problems = [...validateGitignore(gitignore), ...validateLicenses(licenses)];
  const { templates, ...gitignoreHead } = gitignore;
  const { licenses: licenseList, ...licenseHead } = licenses;
  const files = {
    gitignore: serializeSnapshot(gitignoreHead, 'templates', templates),
    licenses: serializeSnapshot(licenseHead, 'licenses', licenseList),
  };
  for (const [name, text] of Object.entries(files)) {
    for (const hit of scanNeedles(text)) {
      problems.push(
        `${name}.json line ${hit.line}: "${hit.needle}" would fail the standalone guard (…${hit.text}…)`,
      );
    }
  }
  if (problems.length > 0)
    throw new Refusal(`the snapshot is not valid:\n  ${problems.join('\n  ')}`);

  const size = (text: string) =>
    `${(Buffer.byteLength(text) / 1024).toFixed(0)} KB, ${(gzipSync(text, { level: 9 }).length / 1024).toFixed(0)} KB gzipped`;
  const groups = (group: GitignoreTemplate['group']) =>
    templates.filter((t) => t.group === group).length;
  const report = [
    `gitignore.json: ${templates.length} templates (${groups('root')} root, ${groups('global')} Global/) from ${GITIGNORE_REPO} @ ${gitignoreCommit.slice(0, 7)}; ${size(files.gitignore)}`,
    `licenses.json: ${licenseList.length} licences (${licenseList.filter((l) => l.featured).length} featured) from ${CATALOGUE_REPO} @ ${catalogueCommit.slice(0, 7)}; ${size(files.licenses)}`,
    'placeholders GitHub fills, per licence that has any:',
    ...licenseList.flatMap((l) => {
      const { fields } = scanPlaceholders(l.body);
      return fields.length > 0 ? [`  ${l.key}: ${fields.map((f) => `[${f}]`).join(' ')}`] : [];
    }),
  ];
  return { ...files, report };
}

/**
 * Writes only the files whose snapshot changed (beside them, then renamed, so
 * either all of those land or none does) and returns their names. A file that
 * differs from the committed one only in its date is left as it is: nothing
 * new upstream means no diff, which is what the release step looks for.
 */
function writeChanged(files: Record<'gitignore' | 'licenses', string>): string[] {
  const staged = Object.entries(files).flatMap(([name, text]) => {
    const target = path.join(OUT_DIR, `${name}.json`);
    const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
    return sameSnapshot(existing, text)
      ? []
      : [{ name, text, target, temp: `${target}.${process.pid}.tmp` }];
  });
  try {
    for (const { temp, text } of staged) fs.writeFileSync(temp, text);
  } catch (error) {
    for (const { temp } of staged) fs.rmSync(temp, { force: true });
    throw new Refusal(`could not write the data: ${(error as Error).message}`);
  }
  for (const { temp, target } of staged) fs.renameSync(temp, target);
  return staged.map(({ name }) => `${name}.json`);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bifrost-boilerplate-'));
try {
  const { report, ...files } = generate(work, new Date().toISOString().slice(0, 10));
  const written = writeChanged(files);
  for (const line of report) console.log(line);
  const where = path.relative(process.cwd(), OUT_DIR);
  if (written.length === 0) {
    console.log(
      `nothing new upstream: ${where}/{gitignore,licenses}.json are unchanged (they keep the commit their data was read at)`,
    );
  } else {
    console.log(
      `wrote ${written.map((name) => `${where}/${name}`).join(' and ')}: review the diff, then commit`,
    );
  }
} catch (error) {
  if (!(error instanceof Refusal || error instanceof SourceError)) throw error;
  console.error(`boilerplate: ${error.message}\nThe committed files are unchanged.`);
  process.exitCode = 1;
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
