import { test, expect } from '../support/fixtures.js';
import { downloadBytes } from '../support/files.js';
import { routes } from '../support/journey.js';
import { editorText, press, showCode, typeIntoEditor } from '../support/ui.js';

/**
 * Journey — Runestone JSONL (PLAN-44): a `.jsonl` file imports as JSONL and
 * is checked line by line; an error jumps to its line; the Record Navigator
 * moves between physical lines and Tree view shows one record; once every
 * line is valid it copies as a JSON array, saves as JSONL, comes back as JSONL
 * on a reload, is served raw as `application/jsonl` (text to a browser),
 * exports as `.jsonl`, and is found by the Pensieve's format filter and
 * reopens from it.
 */

/** Four lines: line 2 is broken, line 3 is blank. */
const BROKEN = [
  '{"event": "start", "at": 1}',
  '{"event" "tick"}',
  '',
  '{"event": "stop", "big": 9007199254740993}',
].join('\n');

/** Three valid records, with raw tokens a parse would round. */
const RECORDS = [
  '{"event": "start", "at": 1}',
  '{"event": "tick", "ratio": 1.50}',
  '{"event": "stop", "big": 9007199254740993}',
];

test.describe('runestone jsonl', () => {
  test(
    'import → line errors → navigator → fix → save → reload → raw → download → pensieve',
    routes('/runestone', '/runestone/:slug', '/pensieve'),
    async ({ page, server }) => {
      const stamp = Date.now().toString(36);
      const title = `E2E jsonl ${stamp}`;
      await page.goto('/runestone');
      const formats = page.getByRole('group', { name: 'Document format' });
      await expect(formats.getByRole('radio', { name: 'JSON', exact: true })).toBeChecked();

      // The filename alone selects JSONL.
      await page.locator('input[type="file"][accept*=".jsonl"]').setInputFiles({
        name: `${title}.jsonl`,
        mimeType: '',
        buffer: Buffer.from(BROKEN),
      });
      await expect(formats.getByRole('radio', { name: 'JSONL' })).toBeChecked();
      await expect(page.getByLabel('Document title')).toHaveValue(title);
      const status = page.locator('.rune-status');
      await expect(status).toContainText('2 invalid lines in JSONL');
      await expect(page.getByRole('button', { name: 'Save to Pensieve' })).toBeDisabled();

      const records = page.getByRole('group', { name: 'Record navigator' });
      await expect(records).toContainText('Line 1 of 4');
      await expect(records).toContainText('2 valid · 2 invalid');

      // An error jumps to its line: the blank one is still a line.
      await press(page, page.getByRole('button', { name: /^3:1 Blank line/ }));
      await expect(records).toContainText('Line 3 of 4 · not a valid record');

      // Tree view shows one record, even beside broken lines.
      await press(page, page.getByRole('button', { name: 'Tree', exact: true }));
      await expect(page.locator('.rune-body')).toContainText('Line 3 is not a valid record');
      await press(page, records.getByRole('button', { name: 'Next line' }));
      await expect(records).toContainText('Line 4 of 4');
      await expect(page.getByRole('tree')).toContainText('big');

      // Fixed in the editor: every line now a record.
      await showCode(page);
      await typeIntoEditor(page, RECORDS.join('\n'));
      await expect(status).toContainText('Valid JSONL · 3 records');
      await expect(records).toContainText('3 valid · 0 invalid');

      // A line out of range is refused, and the cursor stays put.
      const entry = records.getByLabel('Go to line');
      await entry.fill('9');
      await entry.press('Enter');
      await expect(records.getByRole('alert')).toHaveText('Enter a line from 1 to 3');
      await entry.fill('2');
      await entry.press('Enter');
      await expect(records).toContainText('Line 2 of 3');
      await press(page, records.getByRole('button', { name: 'Copy record' }));
      await expect(page.getByRole('status').filter({ hasText: 'Line 2 copied' })).toBeVisible();

      await press(page, page.getByRole('button', { name: 'Copy as JSON array' }));
      await expect(
        page.getByRole('status').filter({ hasText: 'Copied 3 records as a JSON array' }),
      ).toBeVisible();

      await press(page, page.getByRole('button', { name: 'Save to Pensieve' }));
      await expect(page.getByRole('status').filter({ hasText: 'Runestone carved' })).toBeVisible();
      await expect(page).toHaveURL(/\/runestone\/[a-z0-9-]+$/);
      const slug = new URL(page.url()).pathname.replace('/runestone/', '');

      await page.reload();
      await expect(formats.getByRole('radio', { name: 'JSONL' })).toBeChecked();
      await showCode(page);
      await expect(editorText(page)).toContainText('"ratio": 1.50');

      // Served raw, byte for byte, as application/jsonl to a data client.
      const raw = await page.request.get(`${server.baseUrl}/runestone/api/v1/${slug}`, {
        headers: { accept: 'application/jsonl' },
      });
      expect(raw.headers()['content-type']).toBe('application/jsonl; charset=utf-8');
      expect(raw.headers()['access-control-allow-origin']).toBe('*');
      const saved = await raw.text();
      expect(saved.split('\n').filter((line) => line !== '')).toEqual(RECORDS);

      const [file] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Download', exact: true }).click(),
      ]);
      // camelCase, while the Pensieve row below keeps the title as typed.
      expect(file.suggestedFilename()).toBe(`e2EJsonl${stamp[0]?.toUpperCase()}${stamp.slice(1)}.jsonl`);
      expect((await downloadBytes(file)).toString('utf8')).toBe(saved);

      // A browser navigation shows it: no browser renders application/jsonl.
      const shown = await page.goto(`/runestone/api/v1/${slug}`);
      expect(shown?.headers()['content-type']).toBe('text/plain; charset=utf-8');
      await expect(page.locator('body')).toContainText('9007199254740993');

      // The Pensieve: a badge, a format filter, and the row reopens in JSONL.
      const strictName = `E2E strict beside jsonl ${stamp}`;
      const strict = await page.request.post(`${server.baseUrl}/api/v1/runestone`, {
        data: { name: strictName, content: '{"event": "none"}' },
      });
      expect((await strict.json()).format).toBe('json');
      await page.goto('/pensieve?type=runestone');
      const row = page.locator('.lib-row').filter({ hasText: title });
      await expect(row.locator('.lib-badge__label')).toHaveText('JSONL');
      const filter = page.getByRole('group', { name: 'Filter JSON documents by format' });
      await press(page, filter.getByRole('button', { name: 'JSONL' }));
      await expect(page).toHaveURL(/[?&]format=jsonl/);
      await expect(page.locator('.lib-row').filter({ hasText: strictName })).toHaveCount(0);
      await expect(row).toBeVisible();
      await row.getByRole('button', { name: `Copy curl command for ${title}` }).click();
      await expect(row.getByRole('button', { name: 'Copied' })).toBeVisible();
      await press(page, row.getByRole('link', { name: title, exact: true }));
      await expect(page).toHaveURL(new RegExp(`/runestone/${slug}$`));
      await expect(formats.getByRole('radio', { name: 'JSONL' })).toBeChecked();
    },
  );
});
