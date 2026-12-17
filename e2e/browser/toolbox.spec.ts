import { test, expect } from '../support/fixtures.js';
import { downloadBytes } from '../support/files.js';
import { routes } from '../support/journey.js';
import type { Locator, Page } from '@playwright/test';

/**
 * Journey 13 — Diagon Alley: each of the 14 toolbox tools opens in place and
 * computes one known sample. Pure client compute, so every expected value is
 * fixed by its standard (RFC 4648 Base64, FIPS 180-4 SHA-256, …) or by the
 * snapshot bundled with the page (Boilerplate, PLAN-47). The guard fails any
 * request to another host, so these also prove Boilerplate contacts nothing.
 */

async function openTool(page: Page, id: string, title: string): Promise<Locator> {
  await page.goto(`/diagon-alley/${id}`);
  const panel = page.getByRole('region', { name: title });
  await expect(panel).toBeVisible();
  return panel;
}

function row(panel: Locator, label: string): Locator {
  return panel
    .locator('.tool-rows__row')
    .filter({ has: panel.page().getByText(label, { exact: true }) })
    .locator('dd');
}

test.describe('toolbox', () => {
  test(
    'a card opens its tool in place, and Close puts it away',
    routes('/diagon-alley', '/diagon-alley/:toolId'),
    async ({ page }) => {
      await page.goto('/diagon-alley');
      await page
        .getByRole('group', { name: 'Toolbox' })
        .getByText('Base64', { exact: true })
        .click();
      await expect(page).toHaveURL(/\/diagon-alley\/base64$/);
      await expect(page.getByRole('region', { name: 'Base64' })).toBeVisible();
      await page.getByRole('button', { name: 'Close Base64' }).click();
      await expect(page).toHaveURL(/\/diagon-alley$/);
      await expect(page.getByRole('region', { name: 'Base64' })).toBeHidden();
    },
  );

  test('Make a QR', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const panel = await openTool(page, 'qr', 'Make a QR');
    await panel.getByLabel('Text or URL').fill('http://bifrost.local:4646/go/router');
    await expect(panel.locator('.tool-qr__value')).toHaveText(
      'http://bifrost.local:4646/go/router',
    );
    await expect(panel.getByRole('img')).toBeVisible();
  });

  test('Base64', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const panel = await openTool(page, 'base64', 'Base64');
    await panel.getByLabel('Text', { exact: true }).fill('héllo 🌉');
    await expect(panel.getByLabel('Base64', { exact: true })).toHaveValue('aMOpbGxvIPCfjIk=');
  });

  test(
    'Base64 that decodes to binary downloads as a file',
    routes('/diagon-alley/:toolId'),
    async ({ page }) => {
      // A 1×1 PNG, as a data URI carries it.
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64',
      );
      const panel = await openTool(page, 'base64', 'Base64');
      await panel.getByRole('button', { name: 'decode', exact: true }).click();
      await panel.getByLabel('Base64', { exact: true }).fill(png.toString('base64'));
      await expect(panel.getByRole('status')).toContainText('a PNG image');

      const [download] = await Promise.all([
        page.waitForEvent('download'),
        panel.getByRole('button', { name: 'Download decoded.png' }).click(),
      ]);
      expect(download.suggestedFilename()).toBe('decoded.png');
      expect((await downloadBytes(download)).equals(png)).toBe(true);
    },
  );

  test('UUID', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const panel = await openTool(page, 'uuid', 'UUID');
    const first = panel
      .getByRole('list', { name: 'Generated UUIDs' })
      .getByRole('listitem')
      .first();
    await expect(first).toHaveText(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });

  test('Epoch', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const panel = await openTool(page, 'epoch', 'Epoch');
    await panel.getByLabel('Unix timestamp').fill('1700000000');
    await expect(panel.locator('.tool-rows')).toContainText('2023-11-14');
  });

  test('URL', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const panel = await openTool(page, 'url', 'URL');
    await panel.getByLabel('Text', { exact: true }).fill('a b&c=d');
    await expect(panel.getByLabel('Encoded', { exact: true })).toHaveValue('a%20b%26c%3Dd');
    await panel
      .getByLabel('Take a URL apart')
      .fill('https://bifrost.local:4646/go/router?realm=midgard#top');
    await expect(panel.getByLabel('Parameter 1 value')).toHaveValue('midgard');
  });

  test('ASCII / Hex / Binary', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const panel = await openTool(page, 'bytes', 'ASCII / Hex / Binary');
    await panel.getByLabel('Text', { exact: true }).fill('Hi');
    await expect(panel.locator('textarea').nth(1)).toHaveValue(/48 69/i);
    await panel.getByLabel('Convert a number').fill('255');
    await expect(panel).toContainText('11111111');
  });

  test('JWT', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: 'odin', realm: 'asgard' })}.c2lnbmF0dXJl`;
    const panel = await openTool(page, 'jwt', 'JWT');
    await panel.getByLabel('Token').fill(token);
    await expect(panel).toContainText('alg: HS256');
    await expect(panel.locator('pre.tool-code').nth(1)).toContainText('"realm": "asgard"');
  });

  test('Iris', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const panel = await openTool(page, 'iris', 'Iris');
    await panel.locator('#iris-colour').fill('#5eead4');
    await expect(row(panel, 'Hex')).toHaveText(/#5eead4/i);
    await expect(row(panel, 'RGB')).toContainText('94');
    await panel.getByLabel('Foreground').fill('#000000');
    await panel.getByLabel('Background').fill('#ffffff');
    await expect(panel).toContainText('21');
  });

  test('CIDR', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const panel = await openTool(page, 'cidr', 'CIDR');
    await panel.getByLabel('Block').fill('192.168.1.0/24');
    await expect(row(panel, 'Broadcast')).toHaveText('192.168.1.255');
    await expect(row(panel, 'Usable hosts')).toHaveText('254');
    await panel.getByLabel('Is this address inside?').fill('192.168.1.33');
    await expect(panel.getByRole('status')).toContainText(/inside/i);
  });

  test('Case', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const panel = await openTool(page, 'case', 'Case');
    await panel.getByLabel('Text').fill('httpResponseCode');
    await expect(panel.locator('.tool-rows')).toContainText('http_response_code');
    await expect(panel.locator('.tool-rows')).toContainText('HTTP_RESPONSE_CODE');
    await expect(panel.locator('.tool-rows')).toContainText('http-response-code');
  });

  test('Password', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const panel = await openTool(page, 'secret', 'Password');
    await panel.getByLabel('Length').fill('32');
    await expect(panel.locator('output.tool-secret')).toHaveText(/^\S{32}$/);
    await expect(panel).toContainText('bits');
  });

  test('Cron', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const panel = await openTool(page, 'cron', 'Cron');
    await panel.getByLabel('Expression').fill('*/15 * * * *');
    await expect(panel.locator('.tool-output .tool-list li')).toHaveCount(5);
  });

  test('SHA-256', routes('/diagon-alley/:toolId'), async ({ page }) => {
    const panel = await openTool(page, 'hash', 'SHA-256');
    await panel.getByLabel('Text').fill('abc');
    await expect(panel.locator('output.tool-secret')).toHaveText(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  test(
    'Boilerplate combines .gitignore templates in the order picked',
    routes('/diagon-alley/:toolId'),
    async ({ page, browserName }) => {
      // Chromium gives the page a real clipboard on request. Playwright's WebKit
      // knows no `clipboard-write` permission (granting it throws), and the app
      // copies through its fallback there, so only the notification is checked.
      const chromium = browserName === 'chromium';
      if (chromium) await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      const panel = await openTool(page, 'boilerplate', 'Boilerplate');
      const filter = panel.getByLabel('Filter templates');
      for (const [query, name] of [
        ['swift', 'Swift'],
        ['macos', 'macOS'],
        ['xcode', 'Xcode'],
      ] as const) {
        await filter.fill(query);
        await panel.getByRole('checkbox', { name, exact: true }).check();
      }
      // Typing narrows the list; picking kept the order of the clicks.
      await expect(panel.getByRole('checkbox')).toHaveCount(1);
      await expect(
        panel.getByRole('list', { name: 'Picked templates, in order' }).getByRole('listitem'),
      ).toHaveText(['Swift', 'macOS', 'Xcode']);

      const output = panel.getByRole('region', { name: 'The combined .gitignore' });
      const text = (await output.textContent()) ?? '';
      expect(text.match(/^### .+ ###$/gm)).toEqual([
        '### Swift ###',
        '### macOS ###',
        '### Xcode ###',
      ]);
      // Never de-duplicated: Swift and Xcode both ignore xcuserdata/.
      expect(text.match(/^xcuserdata\/$/gm)).toHaveLength(2);

      await panel.getByRole('button', { name: 'Copy', exact: true }).click();
      await expect(page.getByText('Copied the .gitignore')).toBeVisible();
      if (chromium) {
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        expect(copied.match(/^### .+ ###$/gm)).toEqual(text.match(/^### .+ ###$/gm));
      }

      const [download] = await Promise.all([
        page.waitForEvent('download'),
        panel.getByRole('button', { name: 'Download' }).click(),
      ]);
      // Chromium drops a leading dot from any download (measured), which the
      // pane says; WebKit may keep it. The bytes are the file either way.
      expect(download.suggestedFilename()).toMatch(chromium ? /^gitignore$/ : /^\.?gitignore$/);
      expect((await downloadBytes(download)).toString('utf8')).toBe(text);
      await expect(panel.getByText(/rename it/)).toBeVisible();
    },
  );

  test(
    'Boilerplate fills a licence as GitHub does, and says what it leaves',
    routes('/diagon-alley/:toolId'),
    async ({ page }) => {
      const panel = await openTool(page, 'boilerplate', 'Boilerplate');
      await panel.getByRole('button', { name: 'License', exact: true }).click();
      const licence = panel.getByRole('combobox', { name: 'License' });
      await expect(licence).toHaveValue('mit');

      const unfilled = panel.locator('.boil-unfilled');
      await expect(unfilled).toHaveText(/^Not filled in yet: copyright holder\./);
      await panel.getByLabel('Year').fill('2024');
      await panel.getByLabel('Copyright holder').fill('Ada Lovelace');
      const text = panel.getByRole('region', { name: 'The MIT License text' });
      await expect(text).toContainText('Copyright (c) 2024 Ada Lovelace');
      await expect(unfilled).toHaveText('');

      // GitHub's wording, as information only.
      await expect(panel.getByRole('heading', { name: 'Permissions' })).toBeVisible();
      await expect(panel.getByText('Commercial use', { exact: true })).toBeVisible();
      await expect(panel.getByText(/not legal advice/)).toBeVisible();

      const [download] = await Promise.all([
        page.waitForEvent('download'),
        panel.getByRole('button', { name: 'Download' }).click(),
      ]);
      expect(download.suggestedFilename()).toBe('LICENSE');
      expect((await downloadBytes(download)).toString('utf8')).toContain('2024 Ada Lovelace');

      // Apache's own placeholders are for source-file notices: left, and named.
      await licence.selectOption('apache-2.0');
      await expect(panel.getByLabel('Year')).toHaveCount(0);
      await expect(panel.getByText(/^Left as published:/)).toContainText('[yyyy]');
    },
  );
});
