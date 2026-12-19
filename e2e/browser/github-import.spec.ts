import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.js';
import { Api, saveDocument } from '../support/api.js';
import { routes } from '../support/journey.js';
import { stubGithub, type GithubStub, type StubReply } from '../support/github-stub.js';
import { editorText, isMobile, press, showCode } from '../support/ui.js';

/**
 * Journey — From URL (PLAN-45): each of the four editors opens a public GitHub
 * file as if it had been picked from disk, against a stubbed GitHub (the real
 * API is never touched here: the guard fails any unstubbed call). Edda opens a
 * repository's README, a commented tsconfig.json opens as JSONC, a slashed
 * branch costs two requests, a Gist with several files offers a choice, a
 * spent budget says when it resets, and `?from=` fills the dialog in without
 * requesting anything, on an unsaved editor only. No stub answers 5xx: the
 * guard fails a test on one.
 */

const API = 'https://api.github.com';
const RESET = Math.floor(Date.now() / 1000) + 1800;
const BUDGET = {
  'x-ratelimit-limit': '60',
  'x-ratelimit-remaining': '58',
  'x-ratelimit-reset': String(RESET),
};
const raw = (body: string): StubReply => ({
  body,
  headers: { 'content-type': 'application/vnd.github.raw+json; charset=utf-8', ...BUDGET },
});
const json = (value: unknown, status = 200, headers: Record<string, string> = {}): StubReply => ({
  status,
  body: JSON.stringify(value),
  headers: { 'content-type': 'application/json; charset=utf-8', ...BUDGET, ...headers },
});

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>CFBundleName</key>
\t<string>Bifrost</string>
</dict>
</plist>
`;

const EDITORS = [
  {
    root: 'runestone',
    path: 'config/bridge.json',
    body: '{\n  "port": 4646\n}',
    see: '"port": 4646',
  },
  {
    root: 'edda',
    path: 'docs/field-notes.md',
    body: '# Field notes\n\nThe bridge holds.\n',
    see: 'The bridge holds.',
  },
  { root: 'groot', path: 'deploy/release-train.yaml', body: 'replicas: 2\n', see: 'replicas: 2' },
  { root: 'atlas', path: 'App/Info.plist', body: PLIST, see: 'CFBundleName' },
] as const;

let stub: GithubStub | undefined;

test.afterEach(() => {
  stub?.assertNoUnhandled();
  stub = undefined;
});

const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'Import from a GitHub link' });
const notice = (page: Page, text: string | RegExp) =>
  page.getByRole('status').filter({ hasText: text });

async function loadFromUrl(page: Page, link: string) {
  await press(page, page.getByRole('button', { name: 'From URL' }));
  const dialog = dialogOf(page);
  const input = dialog.getByLabel('GitHub link');
  await expect(input).toBeFocused();
  await input.fill(link);
  await press(page, dialog.getByRole('button', { name: 'Load' }));
  return dialog;
}

/** The editor's code on screen: Edda's is a tap away on a phone, the others' too. */
async function showEditor(page: Page, root: string) {
  if (root !== 'edda') return showCode(page);
  const edit = page.getByRole('group', { name: 'Pane' }).getByRole('button', { name: 'Edit' });
  if (isMobile(page) && (await edit.isVisible())) await press(page, edit);
  await expect(editorText(page)).toBeVisible();
}

test.describe('from url', () => {
  test(
    'each editor opens a linked file as if it were picked',
    routes('/runestone', '/edda', '/groot', '/atlas'),
    async ({ page }) => {
      stub = await stubGithub(page, (request) => {
        const editor = EDITORS.find(
          (each) => request.url === `${API}/repos/acme/bridge/contents/${each.path}?ref=main`,
        );
        return editor ? raw(editor.body) : undefined;
      });
      for (const editor of EDITORS) {
        await page.goto(`/${editor.root}`);
        const name = editor.path.split('/').pop() ?? '';
        const dialog = await loadFromUrl(
          page,
          `https://github.com/acme/bridge/blob/main/${editor.path}`,
        );
        await expect(dialog).toBeHidden();
        // Focus is back on the button that opened the dialog.
        await expect(page.getByRole('button', { name: 'From URL' })).toBeFocused();
        await expect(notice(page, `Imported ${name}`)).toBeVisible();
        await expect(page.getByLabel('Document title')).toHaveValue(name.replace(/\.[a-z]+$/, ''));
        await showEditor(page, editor.root);
        await expect(editorText(page)).toContainText(editor.see);
      }
      // A plain GET with only Accept: no CORS preflight, ever.
      expect(stub.requests.map((request) => request.method)).toEqual(['GET', 'GET', 'GET', 'GET']);
    },
  );

  test("Edda opens a repository's README", routes('/edda'), async ({ page }) => {
    const readme = '# Bridge\n\nRuns on port 4646.\n';
    stub = await stubGithub(page, (request) =>
      request.url === `${API}/repos/acme/bridge/readme`
        ? json({
            name: 'README.md',
            size: readme.length,
            encoding: 'base64',
            content: Buffer.from(readme).toString('base64'),
            html_url: 'https://github.com/acme/bridge/blob/main/README.md',
          })
        : undefined,
    );
    await page.goto('/edda');
    await loadFromUrl(page, 'github.com/acme/bridge');
    await expect(notice(page, 'Imported README.md')).toBeVisible();
    await showEditor(page, 'edda');
    await expect(editorText(page)).toContainText('Runs on port 4646.');
  });

  test(
    'Runestone opens a commented tsconfig.json as JSONC; a slashed branch costs two requests',
    routes('/runestone'),
    async ({ page }) => {
      const tsconfig = '{\n  // strict everywhere\n  "compilerOptions": { "strict": true, },\n}';
      stub = await stubGithub(page, (request) =>
        request.url === `${API}/repos/acme/bridge/contents/tsconfig.json?ref=feature%2Flogin`
          ? raw(tsconfig)
          : undefined,
      );
      // The first guess (ref `feature`, path `login/tsconfig.json`) is a 404,
      // which the stub answers and lists as unhandled; that one is expected.
      await page.goto('/runestone');
      await loadFromUrl(page, 'https://github.com/acme/bridge/blob/feature/login/tsconfig.json');
      await expect(
        notice(
          page,
          'Imported tsconfig.json. Opened as JSONC: it has comments or trailing commas.',
        ),
      ).toBeVisible();
      const formats = page.getByRole('group', { name: 'Document format' });
      await expect(formats.getByRole('radio', { name: 'JSONC' })).toBeChecked();
      expect(stub.requests.map((request) => request.url)).toEqual([
        `${API}/repos/acme/bridge/contents/login/tsconfig.json?ref=feature`,
        `${API}/repos/acme/bridge/contents/tsconfig.json?ref=feature%2Flogin`,
      ]);
      stub.unhandled.splice(0);
    },
  );

  test('a Gist with several files offers a choice', routes('/groot'), async ({ page }) => {
    const id = 'aa5a315d61ae9438b18d';
    const file = (filename: string, content: string) => ({
      filename,
      language: 'YAML',
      size: content.length,
      truncated: false,
      content,
      raw_url: `https://gist.githubusercontent.com/u/${id}/raw/x/${filename}`,
    });
    stub = await stubGithub(page, (request) =>
      request.url === `${API}/gists/${id}`
        ? json({
            html_url: `https://gist.github.com/${id}`,
            files: {
              'ci.yml': file('ci.yml', 'on: push\n'),
              'compose.yaml': file('compose.yaml', 'services:\n  bifrost: {}\n'),
              'notes.txt': file('notes.txt', 'not YAML'),
            },
          })
        : undefined,
    );
    await page.goto('/groot');
    const dialog = await loadFromUrl(
      page,
      `https://gist.github.com/someone/${id}#file-compose-yaml`,
    );
    const choice = dialog.getByRole('group', { name: 'Choose a file from this Gist' });
    await expect(choice.getByRole('radio')).toHaveCount(2);
    await expect(choice.getByRole('radio', { name: /compose\.yaml/ })).toBeChecked();
    await press(page, choice.getByRole('radio', { name: /ci\.yml/ }));
    await press(page, dialog.getByRole('button', { name: 'Import file' }));
    await expect(dialog).toBeHidden();
    await expect(notice(page, 'Imported ci.yml')).toBeVisible();
    await showCode(page);
    await expect(editorText(page)).toContainText('on: push');
    expect(stub.requests).toHaveLength(1);
  });

  test('a spent budget says when it resets', routes('/atlas'), async ({ page }) => {
    stub = await stubGithub(page, () =>
      json({ message: 'API rate limit exceeded' }, 403, { 'x-ratelimit-remaining': '0' }),
    );
    await page.goto('/atlas');
    const dialog = await loadFromUrl(page, 'github.com/acme/bridge/blob/main/App/Info.plist');
    await expect(dialog.getByRole('alert')).toContainText(
      /GitHub's anonymous limit is used up for this network\. It resets at \d\d:\d\d\./,
    );
    await expect(dialog).toContainText(
      /No GitHub requests left this hour\. It resets at \d\d:\d\d\./,
    );
    // Esc closes it, and nothing was imported.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(notice(page, 'Imported')).toHaveCount(0);
  });

  test(
    '?from= fills the dialog in and requests nothing; a saved document ignores it',
    routes('/runestone', '/runestone/:slug'),
    async ({ page, server }) => {
      stub = await stubGithub(page, () => undefined);
      const link = 'https://github.com/acme/bridge/blob/main/config/bridge.json';
      await page.goto(`/runestone?from=${encodeURIComponent(link)}`);
      const dialog = dialogOf(page);
      await expect(dialog.getByLabel('GitHub link')).toHaveValue(link);
      await expect(page).toHaveURL(/\/runestone$/);
      await page.waitForTimeout(300);
      expect(stub.requests).toEqual([]);

      // Copy link makes the same kind of address.
      await expect(dialog.getByRole('button', { name: 'Copy link' })).toBeEnabled();

      const doc = await saveDocument(
        new Api(server.baseUrl),
        'runestone',
        '{"kept": true}',
        `E2E from ${Date.now().toString(36)}`,
      );
      await page.goto(`/runestone/${doc.slug}?from=${encodeURIComponent(link)}`);
      await showCode(page);
      await expect(editorText(page)).toContainText('"kept": true');
      await expect(dialogOf(page)).toHaveCount(0);
      expect(stub.requests).toEqual([]);
    },
  );
});
