import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures.js';
import { downloadBytes } from '../support/files.js';
import { routes } from '../support/journey.js';
import { stubGithub, type GithubStub, type StubReply } from '../support/github-stub.js';
import { isMobile, press, typeIntoEditor } from '../support/ui.js';

/**
 * Journey — Edda's GitHub preview (PLAN-46): the preview pane's Bifrost |
 * GitHub switch, against a stubbed GitHub (the guard fails any unstubbed
 * call). Switching sends nothing; Render sends the document once; an edit
 * makes the render stale and Render again sends it again; a document over
 * 400 KB is refused before sending; a spent budget says when it resets; the
 * pane wears GitHub's light palette on a light theme and its dark one on a
 * dark theme. Bifrost's own preview draws GitHub's callouts with no request,
 * and the HTML export carries them.
 */

const API = 'https://api.github.com';
const RESET = Math.floor(Date.now() / 1000) + 1800;
const BUDGET = {
  'x-ratelimit-limit': '60',
  'x-ratelimit-remaining': '43',
  'x-ratelimit-reset': String(RESET),
};
const DOC = '# Field notes\n\nThe bridge holds.\n';
const rendered = (body: string): StubReply => ({
  body,
  headers: { 'content-type': 'text/html;charset=utf-8', ...BUDGET },
});

let stub: GithubStub | undefined;

test.afterEach(() => {
  stub?.assertNoUnhandled();
  stub = undefined;
});

/** The renders the page asked for: POSTs, not the JSON body's CORS preflight. */
const renders = (from: GithubStub) => from.requests.filter((request) => request.method === 'POST');

/** Stub GitHub's Markdown API: each render answers with the text it was sent. */
async function stubRenders(page: Page, reply?: (text: string) => StubReply) {
  stub = await stubGithub(page, (request) => {
    if (request.method !== 'POST' || request.url !== `${API}/markdown`) return undefined;
    const sent = JSON.parse(request.body ?? '{}') as { text?: string; mode?: string };
    if (sent.mode !== 'gfm') return undefined;
    const text = sent.text ?? '';
    return reply ? reply(text) : rendered(`<p>GitHub saw ${text.length} characters.</p>`);
  });
  return stub;
}

/** The preview pane, a tap away on a phone. */
async function showPreview(page: Page) {
  const toggle = page.getByRole('group', { name: 'Pane' }).getByRole('button', { name: 'Preview' });
  if (isMobile(page) && (await toggle.isVisible())) await press(page, toggle);
}

async function showEditor(page: Page) {
  const toggle = page.getByRole('group', { name: 'Pane' }).getByRole('button', { name: 'Edit' });
  if (isMobile(page) && (await toggle.isVisible())) await press(page, toggle);
}

const surfaceSwitch = (page: Page, name: 'Bifrost' | 'GitHub') =>
  page.getByRole('group', { name: 'Preview surface' }).getByRole('button', { name, exact: true });

async function openGithubSurface(page: Page) {
  await showPreview(page);
  await press(page, surfaceSwitch(page, 'GitHub'));
  await expect(page.getByText("sends this document's text to GitHub's Markdown API")).toBeVisible();
}

test.describe('edda github preview', () => {
  test(
    'switching sends nothing; Render sends once; an edit makes it stale; Render again sends again',
    routes('/edda'),
    async ({ page }) => {
      const github = await stubRenders(page);
      await page.goto('/edda');
      await typeIntoEditor(page, DOC);
      await openGithubSurface(page);
      await press(page, surfaceSwitch(page, 'Bifrost'));
      await press(page, surfaceSwitch(page, 'GitHub'));
      // Opening, typing and switching asked GitHub for nothing.
      expect(github.requests).toEqual([]);

      await press(page, page.getByRole('button', { name: 'Render with GitHub' }));
      const body = page.locator('.gh-preview .markdown-body');
      await expect(body).toContainText(`GitHub saw ${DOC.length} characters.`);
      await expect(page.locator('.gh-budget')).toHaveText(
        /^43 of 60 GitHub requests left · resets \d\d:\d\d$/,
      );
      await expect(page.locator('.gh-state')).toHaveText(/^Up to date/);
      expect(renders(github)).toHaveLength(1);
      expect(JSON.parse(renders(github)[0]?.body ?? '{}')).toEqual({ text: DOC, mode: 'gfm' });

      // An edit: the render says it is out of date, and stays on screen.
      await showEditor(page);
      await typeIntoEditor(page, `${DOC}\nMore.\n`);
      await showPreview(page);
      await expect(page.locator('.gh-state')).toHaveText('Edited since this render');
      await expect(body).toContainText(`GitHub saw ${DOC.length} characters.`);
      expect(renders(github)).toHaveLength(1);

      await press(page, page.getByRole('button', { name: 'Render again' }));
      await expect(body).toContainText(`GitHub saw ${`${DOC}\nMore.\n`.length} characters.`);
      expect(renders(github)).toHaveLength(2);
      // Up to date again: nothing new to send, so no Render again.
      await expect(page.locator('.gh-state')).toHaveText(/^Up to date/);
      await expect(page.getByRole('button', { name: 'Render again' })).toHaveCount(0);
    },
  );

  test(
    'a document over 400 KB is refused before anything is sent',
    routes('/edda'),
    async ({ page }) => {
      const github = await stubRenders(page);
      await page.goto('/edda');
      await page.locator('input[type="file"][accept*=".md"]').setInputFiles({
        name: 'big.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('a'.repeat(409_600)),
      });
      await expect(page.getByRole('status').filter({ hasText: 'Imported big.md' })).toBeVisible();
      await openGithubSurface(page);
      await press(page, page.getByRole('button', { name: 'Render with GitHub' }));
      await expect(page.getByRole('alert')).toHaveText(
        'GitHub renders at most 400 KB, and this document comes to 400 KB in the request, 24 B over. Nothing was sent.',
      );
      expect(github.requests).toEqual([]);
    },
  );

  test('a spent budget says when it resets', routes('/edda'), async ({ page }) => {
    await stubRenders(page, () => ({
      status: 403,
      body: '{"message":"API rate limit exceeded"}',
      headers: { 'content-type': 'application/json', ...BUDGET, 'x-ratelimit-remaining': '0' },
    }));
    await page.goto('/edda');
    await typeIntoEditor(page, DOC);
    await openGithubSurface(page);
    await press(page, page.getByRole('button', { name: 'Render with GitHub' }));
    await expect(page.getByRole('alert')).toHaveText(
      /^GitHub's anonymous limit is used up for this network\. It resets at \d\d:\d\d\.$/,
    );
  });

  test(
    "the pane wears GitHub's palette for the theme's mode",
    routes('/edda'),
    async ({ page }) => {
      await stubRenders(page);
      // [theme, GitHub's own --bgColor-default for that mode]
      for (const [theme, mode, background] of [
        ['daybreak', 'light', 'rgb(255, 255, 255)'],
        ['aurora', 'dark', 'rgb(13, 17, 23)'],
      ] as const) {
        await page.goto('/edda');
        await page.evaluate((id) => localStorage.setItem('bifrost.theme', id), theme);
        await page.reload();
        await typeIntoEditor(page, DOC);
        await openGithubSurface(page);
        await press(page, page.getByRole('button', { name: 'Render with GitHub' }));
        const body = page.locator('.gh-preview .markdown-body');
        await expect(body).toHaveClass(new RegExp(`\\bgh-scheme-${mode}\\b`));
        await expect(body).toHaveCSS('background-color', background);
      }
    },
  );

  test(
    "Bifrost's preview draws a callout with no request, and the export carries it",
    routes('/edda'),
    async ({ page }) => {
      const github = await stubRenders(page);
      await page.goto('/edda');
      await typeIntoEditor(page, '> [!WARNING]\n> Mind the gap.\n');
      await showPreview(page);
      const callout = page.locator('.md-preview .markdown-alert.markdown-alert-warning');
      await expect(callout.locator('.markdown-alert-title')).toHaveText('Warning');
      await expect(callout).toContainText('Mind the gap.');
      expect(github.requests).toEqual([]);

      const [file] = await Promise.all([
        page.waitForEvent('download'),
        press(page, page.getByRole('button', { name: '.html', exact: true })),
      ]);
      const html = (await downloadBytes(file)).toString('utf8');
      expect(html).toContain('<div class="markdown-alert markdown-alert-warning">');
      expect(html).toContain('.markdown-alert-warning { --alert-tone: var(--warn');
    },
  );

  test('an unstubbed render fails the guard', routes('/edda'), async ({ page }) => {
    // The request leaves the browser for GitHub itself: with no stub, the
    // e2e guard sees an external call and fails the test.
    test.fail();
    await page.goto('/edda');
    await typeIntoEditor(page, DOC);
    await openGithubSurface(page);
    await press(page, page.getByRole('button', { name: 'Render with GitHub' }));
    await expect(page.getByRole('alert')).toBeVisible();
  });
});
