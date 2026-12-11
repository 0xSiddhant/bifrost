import { describe, expect, it } from 'vitest';
import {
  MAX_REF_SEGMENTS,
  URL_MESSAGES,
  candidateSplits,
  encodePath,
  gistAnchor,
  parseGithubUrl,
  refMayBeLonger,
  type GithubLink,
} from './url';

/** PLAN-45's table of link cases: what each pasted link points at, decided with no request. */

const SHA = '0123456789abcdef0123456789abcdef01234567';
const GIST = 'aa5a315d61ae9438b18d';

const link = (input: string): GithubLink => {
  const result = parseGithubUrl(input);
  if (!result.ok) throw new Error(`refused ${input}: ${result.reason}`);
  return result.link;
};
const reason = (input: string): string => {
  const result = parseGithubUrl(input);
  if (result.ok) throw new Error(`accepted ${input}`);
  return result.reason;
};

/** Each link as pasted: bare, with https://, with http:// and (github.com only) with www. */
function spellings(hostAndPath: string): string[] {
  const forms = [hostAndPath, `https://${hostAndPath}`, `http://${hostAndPath}`];
  if (hostAndPath.startsWith('github.com/')) forms.push(`https://www.${hostAndPath}`);
  return forms;
}

const CASES: Array<[string, GithubLink]> = [
  [
    'github.com/o/r/blob/main/a.json',
    { kind: 'file', owner: 'o', repo: 'r', rest: ['main', 'a.json'] },
  ],
  [
    'github.com/o/r/blob/release/1.90/src/a.json',
    { kind: 'file', owner: 'o', repo: 'r', rest: ['release', '1.90', 'src', 'a.json'] },
  ],
  [
    `github.com/o/r/blob/${SHA}/a.json`,
    { kind: 'file', owner: 'o', repo: 'r', rest: [SHA, 'a.json'] },
  ],
  [
    'github.com/o/r/raw/main/a.json',
    { kind: 'file', owner: 'o', repo: 'r', rest: ['main', 'a.json'] },
  ],
  [
    'github.com/o/r/blob/main/a.json?plain=1#L10-L20',
    { kind: 'file', owner: 'o', repo: 'r', rest: ['main', 'a.json'] },
  ],
  [
    'raw.githubusercontent.com/o/r/main/a.json',
    { kind: 'file', owner: 'o', repo: 'r', rest: ['main', 'a.json'] },
  ],
  [
    'raw.githubusercontent.com/o/r/refs/heads/main/a.json',
    { kind: 'file', owner: 'o', repo: 'r', rest: ['main', 'a.json'] },
  ],
  [
    'github.com/o/r/blob/refs/tags/v1.2/a.json',
    { kind: 'file', owner: 'o', repo: 'r', rest: ['v1.2', 'a.json'] },
  ],
  ['github.com/o/r', { kind: 'repo', owner: 'o', repo: 'r' }],
  ['github.com/o/r/', { kind: 'repo', owner: 'o', repo: 'r' }],
  ['github.com/o/r.git', { kind: 'repo', owner: 'o', repo: 'r' }],
  ['github.com/o/r/tree/main', { kind: 'tree', owner: 'o', repo: 'r', rest: ['main'] }],
  [
    'github.com/o/r/tree/main/docs',
    { kind: 'tree', owner: 'o', repo: 'r', rest: ['main', 'docs'] },
  ],
  [
    `gist.github.com/u/${GIST}`,
    { kind: 'gist', id: GIST, revision: null, anchor: null, fileName: null },
  ],
  [
    `gist.github.com/${GIST}`,
    { kind: 'gist', id: GIST, revision: null, anchor: null, fileName: null },
  ],
  [
    `gist.github.com/u/${GIST}/${SHA}`,
    { kind: 'gist', id: GIST, revision: SHA, anchor: null, fileName: null },
  ],
  [
    `gist.github.com/u/${GIST}#file-a-json`,
    { kind: 'gist', id: GIST, revision: null, anchor: 'a-json', fileName: null },
  ],
  [
    `gist.githubusercontent.com/u/${GIST}/raw/${SHA}/a.json`,
    { kind: 'gist', id: GIST, revision: SHA, anchor: 'a-json', fileName: 'a.json' },
  ],
  [
    `gist.githubusercontent.com/u/${GIST}/raw/a.json`,
    { kind: 'gist', id: GIST, revision: null, anchor: 'a-json', fileName: 'a.json' },
  ],
  [
    `gist.github.com/u/${GIST}/raw/${SHA}/a.json`,
    { kind: 'gist', id: GIST, revision: SHA, anchor: 'a-json', fileName: 'a.json' },
  ],
];

describe('parseGithubUrl: the table of cases', () => {
  for (const [input, expected] of CASES) {
    for (const spelled of spellings(input)) {
      it(spelled, () => {
        expect(link(spelled)).toEqual(expected);
      });
    }
  }

  it('decodes each path segment once', () => {
    expect(link('github.com/o/r/blob/main/my%20file.json')).toEqual({
      kind: 'file',
      owner: 'o',
      repo: 'r',
      rest: ['main', 'my file.json'],
    });
  });

  it('accepts a host in capitals and a scheme in capitals', () => {
    expect(link('HTTPS://GitHub.com/o/r/blob/main/a.json').kind).toBe('file');
  });
});

describe('parseGithubUrl: refusals', () => {
  it.each([
    ['', URL_MESSAGES.empty],
    ['   ', URL_MESSAGES.empty],
    [`github.com/o/r/blob/main/${'a/'.repeat(1200)}a.json`, URL_MESSAGES.tooLong],
    ['github.com.evil.example/o/r/blob/main/a.json', URL_MESSAGES.notGithub],
    ['evilgithub.com/o/r/blob/main/a.json', URL_MESSAGES.notGithub],
    ['gitlab.com/o/r/-/blob/main/a.json', URL_MESSAGES.notGithub],
    ['https://user:pw@github.com/o/r/blob/main/a.json', URL_MESSAGES.notGithub],
    ['https://user@github.com/o/r/blob/main/a.json', URL_MESSAGES.notGithub],
    ['https://github.com:8443/o/r/blob/main/a.json', URL_MESSAGES.notGithub],
    ['ftp://github.com/o/r/blob/main/a.json', URL_MESSAGES.notGithub],
    ['javascript:alert(1)//github.com/o/r', URL_MESSAGES.notGithub],
    ['www.raw.githubusercontent.com/o/r/main/a.json', URL_MESSAGES.notGithub],
    ['github.com/o/r/blob/main/../../x/a.json', URL_MESSAGES.unsafe],
    ['github.com/o/r/blob/main/%2e%2e/a.json', URL_MESSAGES.unsafe],
    ['github.com/o/r/blob/main/%2E%2E/a.json', URL_MESSAGES.unsafe],
    ['github.com/o/r/blob/main/./a.json', URL_MESSAGES.unsafe],
    ['github.com/o/r/blob/main//a.json', URL_MESSAGES.unsafe],
    ['github.com/o/r/blob/main/a%2Fb.json', URL_MESSAGES.unsafe],
    ['github.com/o/r/blob/main/a%00.json', URL_MESSAGES.unsafe],
    ['github.com/o/r/blob/main/%E0%A4%A.json', URL_MESSAGES.unsafe],
    ['github.com/o%20wner/r/blob/main/a.json', URL_MESSAGES.noFile],
    ['github.com/o/r$/blob/main/a.json', URL_MESSAGES.noFile],
    ['github.com/o', URL_MESSAGES.noFile],
    ['github.com', URL_MESSAGES.noFile],
    ['github.com/o/r/issues/1', URL_MESSAGES.noFile],
    ['github.com/o/r/blob/main', URL_MESSAGES.noFile],
    ['github.com/o/r/tree', URL_MESSAGES.noFile],
    // A `/` in the fragment or the query is never the path.
    ['https://github.com#/o/r/blob/main/a.json', URL_MESSAGES.noFile],
    ['github.com?next=/o/r/blob/main/a.json', URL_MESSAGES.noFile],
    ['raw.githubusercontent.com#/o/r/main/a.json', URL_MESSAGES.malformed],
    ['raw.githubusercontent.com/o/r/main', URL_MESSAGES.malformed],
    ['gist.github.com/u/not-hex', URL_MESSAGES.malformed],
    [`gist.github.com/u/${GIST}/revisions`, URL_MESSAGES.malformed],
    [`gist.githubusercontent.com/u/${GIST}/a.json`, URL_MESSAGES.malformed],
    [`gist.githubusercontent.com/u/${GIST}/raw/not-a-sha/a.json`, URL_MESSAGES.malformed],
    ['github.com/o/r blob', URL_MESSAGES.notGithub],
  ])('refuses %j', (input, expected) => {
    expect(reason(input)).toBe(expected);
  });
});

describe('candidateSplits', () => {
  it('tries the shortest ref first, at most three', () => {
    expect(candidateSplits(['main', 'a.json'], 1)).toEqual([{ ref: 'main', path: ['a.json'] }]);
    expect(candidateSplits(['release', '1.90', 'src', 'a.json'], 1)).toEqual([
      { ref: 'release', path: ['1.90', 'src', 'a.json'] },
      { ref: 'release/1.90', path: ['src', 'a.json'] },
      { ref: 'release/1.90/src', path: ['a.json'] },
    ]);
    const long = ['a', 'b', 'c', 'd', 'e', 'f.json'];
    expect(candidateSplits(long, 1)).toHaveLength(MAX_REF_SEGMENTS);
    expect(refMayBeLonger(long, 1)).toBe(true);
    expect(refMayBeLonger(['release', '1.90', 'src', 'a.json'], 1)).toBe(false);
  });

  it('never leaves a file without a name, and lets a folder be the ref alone', () => {
    expect(candidateSplits(['feat', 'x', 'a.json'], 1).map((s) => s.ref)).toEqual([
      'feat',
      'feat/x',
    ]);
    expect(candidateSplits(['main'], 0)).toEqual([{ ref: 'main', path: [] }]);
    expect(candidateSplits(['feat', 'x'], 0)).toEqual([
      { ref: 'feat', path: ['x'] },
      { ref: 'feat/x', path: [] },
    ]);
  });

  it('takes a 40-hex ref as the one and only reading', () => {
    expect(candidateSplits([SHA, 'src', 'a.json'], 1)).toEqual([
      { ref: SHA, path: ['src', 'a.json'] },
    ]);
    expect(refMayBeLonger([SHA, 'a', 'b', 'c', 'd.json'], 1)).toBe(false);
  });
});

describe('encodePath and gistAnchor', () => {
  it('encodes each segment on its own', () => {
    expect(encodePath(['src', 'my file?.json', '#1'])).toBe('src/my%20file%3F.json/%231');
  });

  it("matches GitHub's anchor for a Gist file", () => {
    expect(gistAnchor('a.json')).toBe('a-json');
    expect(gistAnchor('My Config (v2).YAML')).toBe('my-config-v2-yaml');
  });
});
