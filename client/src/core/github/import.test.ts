import { describe, expect, it, vi } from 'vitest';
import {
  IMPORT_MESSAGES,
  ImportRefusal,
  importRulesFor,
  loadGistEntry,
  resolveGithubUrl,
  type GistEntry,
  type ImportOutcome,
  type ImportRules,
} from './import';
import { GITHUB_API, GithubError } from './request';
import { URL_MESSAGES } from './url';

/**
 * From a pasted link to a `File` (PLAN-45), against a stand-in GitHub that
 * records every request, so the budget each link spends is pinned.
 */

const RUNESTONE = importRulesFor('runestone', 2048 * 1024);
const EDDA = importRulesFor('edda', 2048 * 1024, { readme: true });
const GROOT = importRulesFor('groot', 2048 * 1024);

const RAW = 'application/vnd.github.raw+json; charset=utf-8';
const JSON_TYPE = 'application/json; charset=utf-8';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const GIST = 'aa5a315d61ae9438b18d';
const RATE = {
  'x-ratelimit-limit': '60',
  'x-ratelimit-remaining': '58',
  'x-ratelimit-reset': '1797016936',
};

type Reply = { status?: number; type?: string; body: BodyInit; headers?: Record<string, string> };

/** A stand-in GitHub: replies by full URL; anything else is GitHub's 404. */
function github(replies: Record<string, Reply>) {
  const calls: string[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    calls.push(url);
    const reply = replies[url];
    if (!reply) {
      return new Response('{"message":"Not Found"}', {
        status: 404,
        headers: { 'content-type': JSON_TYPE, ...RATE },
      });
    }
    return new Response(reply.body, {
      status: reply.status ?? 200,
      headers: { 'content-type': reply.type ?? RAW, ...RATE, ...reply.headers },
    });
  });
  return { fetchImpl, calls };
}

const api = (path: string) => `${GITHUB_API}${path}`;
const contents = (path: string, ref: string) => api(`/repos/o/r/contents/${path}?ref=${ref}`);

async function fileOf(outcome: Promise<ImportOutcome>): Promise<File> {
  const result = await outcome;
  if (result.kind !== 'file') throw new Error(`expected a file, got ${result.kind}`);
  return result.file;
}

async function refusal(promise: Promise<unknown>): Promise<ImportRefusal | GithubError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ImportRefusal || error instanceof GithubError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('a file link', () => {
  it('costs one request on main, and hands over the bytes as sent', async () => {
    // Not UTF-8: the bytes must survive, for JSONL's byte rules to see them.
    const bytes = new Uint8Array([0x22, 0xff, 0x22, 0x0a]);
    const { fetchImpl, calls } = github({ [contents('data/a.jsonl', 'main')]: { body: bytes } });
    const outcome = await resolveGithubUrl(
      'https://github.com/o/r/blob/main/data/a.jsonl',
      RUNESTONE,
      fetchImpl,
    );
    expect(calls).toEqual([contents('data/a.jsonl', 'main')]);
    if (outcome.kind !== 'file') throw new Error('expected a file');
    expect(outcome.file.name).toBe('a.jsonl');
    expect(new Uint8Array(await outcome.file.arrayBuffer())).toEqual(bytes);
    expect(outcome.rate).toEqual({ limit: 60, remaining: 58, resetAt: new Date(1797016936000) });
  });

  it('asks for the raw media type, read under the cap', async () => {
    const { fetchImpl } = github({ [contents('a.json', 'main')]: { body: '{}' } });
    await resolveGithubUrl('github.com/o/r/blob/main/a.json', RUNESTONE, fetchImpl);
    const init = fetchImpl.mock.calls[0]?.[1];
    expect(init?.headers).toEqual({ Accept: 'application/vnd.github.raw+json' });
  });

  it('costs two requests for a branch with one slash, shortest ref first', async () => {
    const { fetchImpl, calls } = github({
      [contents('src/a.json', 'release%2F1.90')]: { body: '{"v":2}' },
    });
    const file = await fileOf(
      resolveGithubUrl('github.com/o/r/blob/release/1.90/src/a.json', RUNESTONE, fetchImpl),
    );
    expect(calls).toEqual([
      contents('1.90/src/a.json', 'release'),
      contents('src/a.json', 'release%2F1.90'),
    ]);
    expect(await file.text()).toBe('{"v":2}');
  });

  it('costs one request for a 40-hex commit, and for a raw.githubusercontent.com link', async () => {
    const first = github({ [contents('x/y/a.json', SHA)]: { body: '1' } });
    await resolveGithubUrl(`github.com/o/r/blob/${SHA}/x/y/a.json`, RUNESTONE, first.fetchImpl);
    expect(first.calls).toHaveLength(1);
    const second = github({ [contents('a.json', 'main')]: { body: '1' } });
    await resolveGithubUrl(
      'https://raw.githubusercontent.com/o/r/refs/heads/main/a.json',
      RUNESTONE,
      second.fetchImpl,
    );
    expect(second.calls).toEqual([contents('a.json', 'main')]);
  });

  it('encodes every segment it sends', async () => {
    const { fetchImpl, calls } = github({});
    await refusal(
      resolveGithubUrl('github.com/o/r/blob/main/my%20dir/a%3F.json', RUNESTONE, fetchImpl),
    );
    expect(calls).toEqual([
      contents('my%20dir/a%3F.json', 'main'),
      contents('a%3F.json', 'main%2Fmy%20dir'),
    ]);
  });

  it('says not found once after every reading 404s, and names the ref limit when it may apply', async () => {
    const three = github({});
    const error = await refusal(
      resolveGithubUrl('github.com/o/r/blob/a/b/c/d/e.json', RUNESTONE, three.fetchImpl),
    );
    expect(three.calls).toHaveLength(3);
    expect(error).toBeInstanceOf(GithubError);
    expect((error as GithubError).kind).toBe('not-found');
    expect(error.message).toBe(
      "GitHub couldn't find that. Check the link; a private repository answers the same way." +
        IMPORT_MESSAGES.longRef,
    );
    const one = github({});
    const plain = await refusal(
      resolveGithubUrl('github.com/o/r/blob/main/a.json', RUNESTONE, one.fetchImpl),
    );
    expect(plain.message).not.toContain('three parts');
  });

  it('stops the walk at once on anything but a 404', async () => {
    const { fetchImpl, calls } = github({
      [contents('1.90/a.json', 'release')]: {
        status: 403,
        type: JSON_TYPE,
        body: '{}',
        headers: { 'x-ratelimit-remaining': '0' },
      },
    });
    const error = await refusal(
      resolveGithubUrl('github.com/o/r/blob/release/1.90/a.json', RUNESTONE, fetchImpl),
    );
    expect(calls).toHaveLength(1);
    expect((error as GithubError).kind).toBe('rate-limited');
  });

  it('refuses a wrong type before any request, naming the editor that opens it', async () => {
    const { fetchImpl, calls } = github({});
    const error = await refusal(
      resolveGithubUrl('github.com/o/r/blob/main/config.yaml', RUNESTONE, fetchImpl),
    );
    expect(calls).toEqual([]);
    expect(error).toBeInstanceOf(ImportRefusal);
    expect(error.message).toBe(
      'Runestone opens .json, .jsonc and .jsonl files; this one is config.yaml. Open it in Groot.',
    );
    // Nothing was asked, so there is no budget to report.
    expect((error as ImportRefusal).rate).toBeNull();
    const odd = await refusal(
      resolveGithubUrl('github.com/o/r/blob/main/main.py', GROOT, fetchImpl),
    );
    expect(odd.message).toBe('Groot opens .yaml and .yml files; this one is main.py.');
    // A dotfile with no extension is refused, as the drop refuses it.
    const dot = await refusal(
      resolveGithubUrl('github.com/o/r/blob/main/.babelrc', RUNESTONE, fetchImpl),
    );
    expect(dot).toBeInstanceOf(ImportRefusal);
    expect(calls).toEqual([]);
  });

  it('refuses a folder or repository link in an editor with no README rule, with no request', async () => {
    const { fetchImpl, calls } = github({});
    for (const link of ['github.com/o/r', 'github.com/o/r/tree/main/docs']) {
      const error = await refusal(resolveGithubUrl(link, RUNESTONE, fetchImpl));
      expect(error).toBeInstanceOf(ImportRefusal);
      expect(error.message).toMatch(/^Paste a link to a file: that is a (repository|folder)/);
    }
    expect(calls).toEqual([]);
  });

  it('refuses a link that is not GitHub with no request', async () => {
    const { fetchImpl, calls } = github({});
    const error = await refusal(
      resolveGithubUrl('https://example.com/a.json', RUNESTONE, fetchImpl),
    );
    expect(error.message).toBe(URL_MESSAGES.notGithub);
    expect(calls).toEqual([]);
  });

  it('refuses a folder listing, a submodule or an outside symlink answered as JSON', async () => {
    const listing = JSON.stringify([
      { name: 'a.json', type: 'file', sha: 'x', _links: {} },
      { name: 'sub', type: 'dir', sha: 'y', _links: {} },
    ]);
    const submodule = JSON.stringify({
      type: 'submodule',
      sha: 'z',
      _links: {},
      submodule_git_url: 'u',
    });
    for (const body of [listing, submodule]) {
      const { fetchImpl } = github({ [contents('a.json', 'main')]: { body, type: JSON_TYPE } });
      const error = await refusal(
        resolveGithubUrl('github.com/o/r/blob/main/a.json', RUNESTONE, fetchImpl),
      );
      expect(error.message).toBe(IMPORT_MESSAGES.notAFile);
    }
  });

  it('never mistakes a .json file for metadata, whatever its type', async () => {
    for (const body of ['[]', '{"type":"file","sha":"abc"}', '[{"type":"dir"}]', 'not json']) {
      const { fetchImpl } = github({ [contents('a.json', 'main')]: { body, type: JSON_TYPE } });
      const file = await fileOf(
        resolveGithubUrl('github.com/o/r/blob/main/a.json', RUNESTONE, fetchImpl),
      );
      expect(await file.text()).toBe(body);
    }
  });

  it("refuses a file over the cap in the picker's words", async () => {
    const small = importRulesFor('runestone', 1024);
    const { fetchImpl } = github({ [contents('a.json', 'main')]: { body: 'x'.repeat(2000) } });
    const error = await refusal(
      resolveGithubUrl('github.com/o/r/blob/main/a.json', small, fetchImpl),
    );
    expect((error as GithubError).kind).toBe('too-large');
    expect(error.message).toBe('That file is over the 1.0 KB limit.');
  });
});

describe('a README (Edda)', () => {
  const readme = (name: string, text: string, extra: Record<string, unknown> = {}) => ({
    type: JSON_TYPE,
    body: JSON.stringify({
      name,
      path: name,
      size: new TextEncoder().encode(text).byteLength,
      encoding: 'base64',
      // GitHub wraps its base64 at 60 columns.
      content: (
        btoa(String.fromCharCode(...new TextEncoder().encode(text))).match(/.{1,60}/g) ?? []
      ).join('\n'),
      html_url: `https://github.com/o/r/blob/main/${name}`,
      ...extra,
    }),
  });

  it("loads a repository's README in one request, decoded as sent", async () => {
    const text = '# Bifröst ✓\n';
    const { fetchImpl, calls } = github({ [api('/repos/o/r/readme')]: readme('README.md', text) });
    const file = await fileOf(resolveGithubUrl('https://github.com/o/r', EDDA, fetchImpl));
    expect(calls).toEqual([api('/repos/o/r/readme')]);
    expect(file.name).toBe('README.md');
    expect(await file.text()).toBe(text);
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toEqual({
      Accept: 'application/vnd.github+json',
    });
  });

  it("loads a folder's README through the split walk", async () => {
    const { fetchImpl, calls } = github({
      [api('/repos/o/r/readme/docs?ref=main')]: readme('readme.markdown', 'docs'),
    });
    const file = await fileOf(resolveGithubUrl('github.com/o/r/tree/main/docs', EDDA, fetchImpl));
    expect(calls).toEqual([api('/repos/o/r/readme/docs?ref=main')]);
    expect(file.name).toBe('readme.markdown');
    const root = github({ [api('/repos/o/r/readme?ref=feat%2Fx')]: readme('README', 'plain') });
    const bare = await fileOf(resolveGithubUrl('github.com/o/r/tree/feat/x', EDDA, root.fetchImpl));
    expect(root.calls).toEqual([
      api('/repos/o/r/readme/x?ref=feat'),
      api('/repos/o/r/readme?ref=feat%2Fx'),
    ]);
    expect(bare.name).toBe('README');
  });

  it('refuses a README Edda does not open, by name', async () => {
    const { fetchImpl } = github({
      [api('/repos/o/r/readme')]: readme('README.rst', 'Title\n====='),
    });
    const error = await refusal(resolveGithubUrl('github.com/o/r', EDDA, fetchImpl));
    expect(error.message).toBe(
      'This README is README.rst; Edda opens .md, .markdown and .txt files.',
    );
    expect((error as ImportRefusal).href).toBe('https://github.com/o/r/blob/main/README.rst');
  });

  it('refuses a README over 1 MB, which GitHub sends empty, with a link to it', async () => {
    const { fetchImpl } = github({
      [api('/repos/o/r/readme')]: readme('README.md', '', { size: 1_500_000, content: '' }),
    });
    const error = await refusal(resolveGithubUrl('github.com/o/r', EDDA, fetchImpl));
    expect(error.message).toBe(IMPORT_MESSAGES.readmeTooLarge);
    expect((error as ImportRefusal).href).toContain('README.md');
  });

  it('refuses a README over the cap', async () => {
    const small = importRulesFor('edda', 10, { readme: true });
    const { fetchImpl } = github({
      [api('/repos/o/r/readme')]: readme('README.md', 'x'.repeat(20)),
    });
    const error = await refusal(resolveGithubUrl('github.com/o/r', small, fetchImpl));
    expect(error.message).toBe('That file is over the 10 B limit.');
  });

  it('says not found when there is no README', async () => {
    const { fetchImpl } = github({});
    const error = await refusal(resolveGithubUrl('github.com/o/r', EDDA, fetchImpl));
    expect((error as GithubError).kind).toBe('not-found');
  });

  it('calls a reply it cannot read unreadable', async () => {
    const { fetchImpl } = github({
      [api('/repos/o/r/readme')]: { type: JSON_TYPE, body: '<html>' },
    });
    const error = await refusal(resolveGithubUrl('github.com/o/r', EDDA, fetchImpl));
    expect(error.message).toBe(IMPORT_MESSAGES.unreadable);
  });
});

describe('a Gist', () => {
  const gistFile = (filename: string, content: string, extra: Record<string, unknown> = {}) => ({
    filename,
    type: 'text/plain',
    language: filename.endsWith('.json') ? 'JSON' : filename.endsWith('.yaml') ? 'YAML' : 'Text',
    raw_url: `https://gist.githubusercontent.com/u/${GIST}/raw/${SHA}/${filename}`,
    size: new TextEncoder().encode(content).byteLength,
    truncated: false,
    content,
    ...extra,
  });
  const gistReply = (...files: ReturnType<typeof gistFile>[]) => ({
    type: JSON_TYPE,
    body: JSON.stringify({
      id: GIST,
      html_url: `https://gist.github.com/${GIST}`,
      files: Object.fromEntries(files.map((file) => [file.filename, file])),
    }),
  });

  it('loads its one accepted file in one request', async () => {
    const { fetchImpl, calls } = github({
      [api(`/gists/${GIST}`)]: gistReply(gistFile('a.yaml', 'a: 1\n'), gistFile('notes.md', '# n')),
    });
    const file = await fileOf(
      resolveGithubUrl(`https://gist.github.com/u/${GIST}`, GROOT, fetchImpl),
    );
    expect(calls).toEqual([api(`/gists/${GIST}`)]);
    expect(file.name).toBe('a.yaml');
    expect(await file.text()).toBe('a: 1\n');
  });

  it('asks for a revision when the link names one', async () => {
    const { fetchImpl, calls } = github({
      [api(`/gists/${GIST}/${SHA}`)]: gistReply(gistFile('a.json', '{}')),
    });
    await resolveGithubUrl(`gist.github.com/u/${GIST}/${SHA}`, RUNESTONE, fetchImpl);
    expect(calls).toEqual([api(`/gists/${GIST}/${SHA}`)]);
  });

  it('lists several accepted files, preselecting the #file- anchor', async () => {
    const { fetchImpl, calls } = github({
      [api(`/gists/${GIST}`)]: gistReply(
        gistFile('a.json', '{"a":1}'),
        gistFile('My Config.json', '{"b":2}'),
        gistFile('run.sh', 'echo'),
      ),
    });
    const outcome = await resolveGithubUrl(
      `gist.github.com/u/${GIST}#file-my-config-json`,
      RUNESTONE,
      fetchImpl,
    );
    expect(calls).toHaveLength(1);
    if (outcome.kind !== 'pick') throw new Error('expected a pick');
    expect(outcome.entries.map((entry) => entry.name)).toEqual(['a.json', 'My Config.json']);
    expect(outcome.entries[0]).toEqual({
      name: 'a.json',
      sizeBytes: 7,
      language: 'JSON',
      text: '{"a":1}',
      rawUrl: null,
    });
    expect(outcome.preselect).toBe('My Config.json');
    expect(outcome.gistUrl).toBe(`https://gist.github.com/${GIST}`);
  });

  it('refuses a raw link whose file the Gist no longer holds, never another file', async () => {
    const { fetchImpl, calls } = github({
      [api(`/gists/${GIST}`)]: gistReply(gistFile('current.json', '{"new":1}')),
    });
    const error = await refusal(
      resolveGithubUrl(
        `https://gist.githubusercontent.com/u/${GIST}/raw/deleted.json`,
        RUNESTONE,
        fetchImpl,
      ),
    );
    expect(calls).toEqual([api(`/gists/${GIST}`)]);
    expect(error).toBeInstanceOf(ImportRefusal);
    expect(error.message).toBe('This Gist has no file named deleted.json; it holds current.json.');
    expect((error as ImportRefusal).href).toBe(`https://gist.github.com/${GIST}`);
    expect((error as ImportRefusal).rate?.remaining).toBe(58);
    // Named exactly, it loads; a page's stale #file- anchor still falls back.
    const named = github({
      [api(`/gists/${GIST}`)]: gistReply(gistFile('current.json', '{"new":1}')),
    });
    const file = await fileOf(
      resolveGithubUrl(
        `gist.githubusercontent.com/u/${GIST}/raw/current.json`,
        RUNESTONE,
        named.fetchImpl,
      ),
    );
    expect(file.name).toBe('current.json');
    const anchored = github({
      [api(`/gists/${GIST}`)]: gistReply(gistFile('current.json', '{"new":1}')),
    });
    const fallback = await fileOf(
      resolveGithubUrl(
        `gist.github.com/u/${GIST}#file-deleted-json`,
        RUNESTONE,
        anchored.fetchImpl,
      ),
    );
    expect(fallback.name).toBe('current.json');
  });

  it('says what a Gist holds when the editor opens none of it', async () => {
    const { fetchImpl } = github({
      [api(`/gists/${GIST}`)]: gistReply(gistFile('a.py', 'x'), gistFile('b.sh', 'y')),
    });
    const error = await refusal(resolveGithubUrl(`gist.github.com/${GIST}`, RUNESTONE, fetchImpl));
    expect(error.message).toBe(
      'This Gist holds a.py and b.sh; Runestone opens .json, .jsonc and .jsonl files.',
    );
    // The answer spent a request: the refusal carries what is left.
    expect((error as ImportRefusal).rate).toEqual({
      limit: 60,
      remaining: 58,
      resetAt: new Date(1797016936 * 1000),
    });
  });

  it('refuses the file a link points at when the editor does not open it', async () => {
    const { fetchImpl } = github({
      [api(`/gists/${GIST}`)]: gistReply(gistFile('a.json', '{}'), gistFile('b.yaml', 'b: 1')),
    });
    const error = await refusal(
      resolveGithubUrl(`gist.github.com/u/${GIST}#file-b-yaml`, RUNESTONE, fetchImpl),
    );
    expect(error.message).toBe(
      'Runestone opens .json, .jsonc and .jsonl files; this one is b.yaml. Open it in Groot.',
    );
    // A raw link names its file: refused before the request.
    const raw = github({});
    await refusal(
      resolveGithubUrl(
        `gist.githubusercontent.com/u/${GIST}/raw/${SHA}/b.yaml`,
        RUNESTONE,
        raw.fetchImpl,
      ),
    );
    expect(raw.calls).toEqual([]);
  });

  it('fetches a truncated file from its raw_url on choosing it', async () => {
    const full = '{"big":true}';
    const rawUrl = `https://gist.githubusercontent.com/u/${GIST}/raw/${SHA}/big.json`;
    const { fetchImpl, calls } = github({
      [api(`/gists/${GIST}`)]: gistReply(
        gistFile('big.json', '{"big"', { truncated: true, size: full.length }),
        gistFile('small.json', '{}'),
      ),
      [rawUrl]: { body: full, type: 'text/plain; charset=utf-8' },
    });
    const outcome = await resolveGithubUrl(`gist.github.com/${GIST}`, RUNESTONE, fetchImpl);
    if (outcome.kind !== 'pick') throw new Error('expected a pick');
    const big = outcome.entries.find((entry) => entry.name === 'big.json') as GistEntry;
    expect(big.text).toBeNull();
    expect(big.rawUrl).toBe(rawUrl);
    const file = await loadGistEntry(big, RUNESTONE, fetchImpl);
    expect(await file.text()).toBe(full);
    expect(calls).toEqual([api(`/gists/${GIST}`), rawUrl]);
  });

  it('lists a truncated file it cannot fetch as one to open on GitHub', async () => {
    const { fetchImpl } = github({
      [api(`/gists/${GIST}`)]: gistReply(
        gistFile('big.json', '', { truncated: true, raw_url: 'https://example.com/big.json' }),
      ),
    });
    const error = await refusal(resolveGithubUrl(`gist.github.com/${GIST}`, RUNESTONE, fetchImpl));
    expect(error.message).toBe(IMPORT_MESSAGES.gistEntryTooLarge('big.json'));
    expect((error as ImportRefusal).href).toBe(`https://gist.github.com/${GIST}`);
  });
});

describe('loadGistEntry', () => {
  const entry = (overrides: Partial<GistEntry>): GistEntry => ({
    name: 'a.json',
    sizeBytes: 2,
    language: 'JSON',
    text: '{}',
    rawUrl: null,
    ...overrides,
  });
  const rules: ImportRules = importRulesFor('runestone', 8);

  it('builds a file from the text it was sent, with no request', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const file = await loadGistEntry(entry({}), rules, fetchImpl);
    expect(await file.text()).toBe('{}');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('applies the cap to the size GitHub reports and to the text itself', async () => {
    await expect(loadGistEntry(entry({ sizeBytes: 9 }), rules)).rejects.toThrow(
      'That file is over the 8 B limit.',
    );
    await expect(loadGistEntry(entry({ text: '"ünïcödé"' }), rules)).rejects.toThrow(
      'That file is over the 8 B limit.',
    );
  });

  it('applies the cap to a truncated file fetched in full', async () => {
    const rawUrl = `https://gist.githubusercontent.com/u/${GIST}/raw/a.json`;
    const { fetchImpl } = github({ [rawUrl]: { body: 'x'.repeat(50) } });
    await expect(
      loadGistEntry(entry({ text: null, rawUrl, sizeBytes: 4 }), rules, fetchImpl),
    ).rejects.toThrow('That file is over the 8 B limit.');
  });

  it('refuses an entry with neither text nor an address, pointing at the Gist', async () => {
    const error = await refusal(
      loadGistEntry(
        entry({ text: null }),
        rules,
        undefined,
        undefined,
        'https://gist.github.com/x',
      ),
    );
    expect((error as ImportRefusal).href).toBe('https://gist.github.com/x');
  });
});

describe('a caller giving up', () => {
  it('stops the request in flight, and is never reported as a GitHub failure', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const pending = resolveGithubUrl(
      'github.com/o/r/blob/main/a.json',
      RUNESTONE,
      fetchImpl,
      controller.signal,
    );
    controller.abort(new DOMException('closed', 'AbortError'));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
