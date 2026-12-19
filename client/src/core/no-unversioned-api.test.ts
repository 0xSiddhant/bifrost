import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { findHits } from '../../../scripts/check-standalone';
import { fetchGistRaw } from './github/request';
import { importRulesFor, loadGistEntry, resolveGithubUrl } from './github/import';

/**
 * PLAN-37 criterion 5: the client and the CLI call only versioned paths. The
 * hub still answers the old unversioned ones (as v1, with a `Deprecation`
 * header), so a call that slipped back to one would work and nothing else
 * would notice. This reads every production source file as text, the way
 * PLAN-32's `routes.spec.ts` reads `App.tsx`, and fails on any string literal
 * naming `/api/` without a version after it (`/api/x`, `/edda/api/x`).
 *
 * Build hub paths from `API_V1` (`core/api.ts`; the CLI's in `core/client.ts`).
 * Comments are prose and are not read. Tests are not read either: they name
 * old paths on purpose, to prove the CLI's fallback.
 */

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Each file allowed to name an unversioned path, and why. */
const ALLOWED: Record<string, string> = {
  'cli/src/core/client.ts':
    'the fallback for a hub from before PLAN-37 must name the prefix it falls back to',
};

const SOURCE = /\.(ts|tsx)$/;
const NOT_PRODUCTION = /\.test\.tsx?$|\/test\//;

function sources(dir: string): string[] {
  return readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((entry) => {
    const relative = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sources(relative);
    return SOURCE.test(entry.name) && !NOT_PRODUCTION.test(relative) ? [relative] : [];
  });
}

const COMMENT = /^\s*(\/\/|\/\*|\*)/;
/** A quoted or template literal holding `/api/` with no `v<n>` after it. */
const UNVERSIONED = /(['"`])(?:(?!\1)[^\\\n]|\\.)*?\/api\/(?!v\d)/;

/** `file:line: text` for every unversioned literal in `text`. */
export function unversionedLiterals(file: string, text: string): string[] {
  return text
    .split('\n')
    .flatMap((line, index) =>
      !COMMENT.test(line) && UNVERSIONED.test(line) ? [`${file}:${index + 1}: ${line.trim()}`] : [],
    );
}

describe('no unversioned API path in the client or the CLI (PLAN-37)', () => {
  const files = [...sources('client/src'), ...sources('cli/src')];

  it('reads both trees', () => {
    expect(files).toContain('client/src/core/api.ts');
    expect(files).toContain('cli/src/core/client.ts');
    expect(files.some((file) => NOT_PRODUCTION.test(file))).toBe(false);
  });

  it('finds none outside the allowlist', () => {
    const hits = files
      .filter((file) => !(file in ALLOWED))
      .flatMap((file) => unversionedLiterals(file, readFileSync(path.join(REPO, file), 'utf8')));
    expect(hits).toEqual([]);
  });

  it('keeps each allowlisted file needed: it still names an unversioned path', () => {
    for (const file of Object.keys(ALLOWED)) {
      const text = readFileSync(path.join(REPO, file), 'utf8');
      expect(unversionedLiterals(file, text).length, file).toBeGreaterThan(0);
    }
  });

  it('would catch each shape of an unversioned call, and pass the versioned ones', () => {
    const flagged = (line: string) => unversionedLiterals('x.ts', line).length > 0;
    expect(flagged("apiGet('/api/clipboard')")).toBe(true);
    expect(flagged('apiGet("/api/clipboard")')).toBe(true);
    expect(flagged('apiGet(`/api/edda/${slug}`)')).toBe(true);
    expect(flagged('href={`/runestone/api/${slug}`}')).toBe(true);
    expect(flagged('fetch(`${base}/api/health`)')).toBe(true);
    expect(flagged('apiGet(`${API_V1}/clipboard`)')).toBe(false);
    expect(flagged("fetch('/api/v1/health')")).toBe(false);
    expect(flagged('`/edda${API_V1}/${slug}`')).toBe(false);
    expect(flagged("export const API_V1 = '/api/v1';")).toBe(false);
    expect(flagged(' * calls `/api/clipboard` directly')).toBe(false);
  });
});

/**
 * PLAN-45: From URL calls `https://api.github.com/…` from the standalone build.
 * That contains `//api.`, not `/api/`, so neither the bundle check
 * (`scripts/check-standalone.ts`) nor the rule above trips on it. This builds
 * the strings the client really requests, one for each kind of link, and runs
 * both over them, so an edit that changed that would fail here first.
 */
describe('the GitHub requests trip neither standalone check (PLAN-45)', () => {
  const GIST = 'aa5a315d61ae9438b18d';
  const REVISION = 'de5b9b59d1f28206e8d646c7c8025e9809d0ed73';
  const RAW_URL = `https://gist.githubusercontent.com/u/${GIST}/raw/${REVISION}/big.json`;

  async function requested(): Promise<string[]> {
    const urls: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/readme')) {
        return Response.json({ name: 'README.md', size: 2, encoding: 'base64', content: 'IyA=' });
      }
      if (url.includes('/gists/')) {
        return Response.json({
          html_url: `https://gist.github.com/${GIST}`,
          files: {
            'a.json': {
              filename: 'a.json',
              size: 2,
              truncated: false,
              content: '{}',
              raw_url: RAW_URL,
            },
            'big.json': {
              filename: 'big.json',
              size: 9,
              truncated: true,
              content: '',
              raw_url: RAW_URL,
            },
          },
        });
      }
      // The first split of a slashed branch is a 404, so the walk asks twice.
      if (url.includes('ref=feature&')) return new Response('{}', { status: 404 });
      if (url.includes('?ref=feature') && !url.includes('feature%2F')) {
        return new Response('{}', { status: 404 });
      }
      return new Response('{}', { headers: { 'content-type': 'text/plain' } });
    });
    const json = importRulesFor('runestone', 1024 * 1024);
    const edda = importRulesFor('edda', 1024 * 1024, { readme: true });
    await resolveGithubUrl('https://github.com/o/r/blob/main/a.json', json, fetchImpl);
    await resolveGithubUrl('https://github.com/o/r/blob/feature/x/a.json', json, fetchImpl);
    await resolveGithubUrl(
      'https://raw.githubusercontent.com/o/r/refs/heads/main/a.json',
      json,
      fetchImpl,
    );
    await resolveGithubUrl('https://github.com/o/r', edda, fetchImpl);
    await resolveGithubUrl('https://github.com/o/r/tree/v2/docs', edda, fetchImpl);
    const pick = await resolveGithubUrl(`https://gist.github.com/u/${GIST}`, json, fetchImpl);
    await resolveGithubUrl(`https://gist.github.com/u/${GIST}/${REVISION}`, json, fetchImpl);
    if (pick.kind !== 'pick') throw new Error('the Gist should offer a choice');
    const big = pick.entries.find((entry) => entry.name === 'big.json');
    if (!big) throw new Error('no truncated entry');
    await loadGistEntry(big, json, fetchImpl, undefined, pick.gistUrl);
    await fetchGistRaw(RAW_URL, { maxBytes: 1024 }, fetchImpl);
    return urls;
  }

  it('covers every endpoint the client uses', async () => {
    const urls = await requested();
    expect(urls.some((url) => url.includes('/contents/'))).toBe(true);
    expect(urls.some((url) => url.endsWith('/readme'))).toBe(true);
    expect(urls.some((url) => url.includes('/readme/docs?ref=v2'))).toBe(true);
    expect(urls.some((url) => url.endsWith(`/gists/${GIST}`))).toBe(true);
    expect(urls.some((url) => url.endsWith(`/gists/${GIST}/${REVISION}`))).toBe(true);
    expect(urls.filter((url) => url === RAW_URL)).toHaveLength(2);
    expect(urls.every((url) => url.startsWith('https://'))).toBe(true);
  });

  it('none holds /api/, EventSource or /go/, quoted or bare', async () => {
    for (const url of await requested()) {
      expect(findHits(url, url), url).toEqual([]);
      for (const quote of ["'", '"', '`']) {
        expect(unversionedLiterals('github.ts', `fetch(${quote}${url}${quote})`), url).toEqual([]);
      }
    }
  });

  it('would notice if one did', () => {
    const wrong = 'https://bifrost.local/api/github/repos/o/r';
    expect(findHits(wrong, 'x')).not.toEqual([]);
    expect(unversionedLiterals('x.ts', `fetch('${wrong}')`)).not.toEqual([]);
  });
});
