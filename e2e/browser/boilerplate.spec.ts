import { test, expect } from '../support/fixtures.js';
import { downloadBytes } from '../support/files.js';
import { routes } from '../support/journey.js';
import { mainNav } from '../support/ui.js';

/**
 * Boilerplate (PLAN-47): a `.gitignore` from GitHub's templates or a filled
 * licence, on a page of its own reached from a Diagon Alley card. Its data is
 * a snapshot bundled with the page, and the guard fails any request to another
 * host, so every journey here also proves the page contacts nothing.
 */
test.describe('boilerplate', () => {
  test(
    'its Diagon Alley card opens the page, and Back returns',
    routes('/diagon-alley', '/boilerplate'),
    async ({ page }) => {
      await page.goto('/diagon-alley');
      await page
        .getByRole('group', { name: 'Toolbox' })
        .getByText('Boilerplate', { exact: true })
        .click();
      await expect(page).toHaveURL(/\/boilerplate$/);
      await expect(page.getByRole('heading', { name: 'Boilerplate', level: 2 })).toBeVisible();
      // Still Diagon Alley's page, as Portkey's is.
      await expect(mainNav(page).getByRole('link', { name: 'Diagon Alley' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      await page.goBack();
      await expect(page).toHaveURL(/\/diagon-alley$/);
    },
  );

  test(
    'combines .gitignore templates in the order picked',
    routes('/boilerplate'),
    async ({ page, browserName }) => {
      // Chromium gives the page a real clipboard on request. Playwright's WebKit
      // knows no `clipboard-write` permission (granting it throws), and the app
      // copies through its fallback there, so only the notification is checked.
      const chromium = browserName === 'chromium';
      if (chromium) await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.goto('/boilerplate');
      const filter = page.getByLabel('Filter templates');
      for (const [query, name] of [
        ['swift', 'Swift'],
        ['macos', 'macOS'],
        ['xcode', 'Xcode'],
      ] as const) {
        await filter.fill(query);
        await page.getByRole('checkbox', { name, exact: true }).check();
      }
      // Typing narrows the list; picking kept the order of the clicks.
      await expect(page.getByRole('checkbox')).toHaveCount(1);
      await expect(
        page.getByRole('list', { name: 'Picked templates, in order' }).getByRole('listitem'),
      ).toHaveText(['Swift', 'macOS', 'Xcode']);

      const output = page.getByRole('region', { name: 'The combined .gitignore' });
      const text = (await output.textContent()) ?? '';
      expect(text.match(/^### .+ ###$/gm)).toEqual([
        '### Swift ###',
        '### macOS ###',
        '### Xcode ###',
      ]);
      // Never de-duplicated: Swift and Xcode both ignore xcuserdata/.
      expect(text.match(/^xcuserdata\/$/gm)).toHaveLength(2);

      await page.getByRole('button', { name: 'Copy', exact: true }).click();
      await expect(page.getByText('Copied the .gitignore')).toBeVisible();
      if (chromium) {
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        expect(copied.match(/^### .+ ###$/gm)).toEqual(text.match(/^### .+ ###$/gm));
      }

      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Download' }).click(),
      ]);
      // Chromium drops a leading dot from any download (measured), which the
      // page says; WebKit may keep it. The bytes are the file either way.
      expect(download.suggestedFilename()).toMatch(chromium ? /^gitignore$/ : /^\.?gitignore$/);
      expect((await downloadBytes(download)).toString('utf8')).toBe(text);
      await expect(page.getByText(/rename it/)).toBeVisible();

      // The picks outlive a look at the other file.
      await page.getByRole('button', { name: 'License', exact: true }).click();
      await expect(page).toHaveURL(/\/boilerplate\?file=license$/);
      await page.getByRole('button', { name: '.gitignore', exact: true }).click();
      await expect(
        page.getByRole('list', { name: 'Picked templates, in order' }).getByRole('listitem'),
      ).toHaveText(['Swift', 'macOS', 'Xcode']);
    },
  );

  test(
    'fills a licence as GitHub does, and says what it leaves',
    routes('/boilerplate'),
    async ({ page }) => {
      await page.goto('/boilerplate');
      await page.getByRole('button', { name: 'License', exact: true }).click();
      const licence = page.getByRole('combobox', { name: 'License' });
      await expect(licence).toHaveValue('mit');

      const unfilled = page.locator('.boil-unfilled');
      await expect(unfilled).toHaveText(/^Not filled in yet: copyright holder\./);
      await page.getByLabel('Year').fill('2024');
      await page.getByLabel('Copyright holder').fill('Ada Lovelace');
      const text = page.getByRole('region', { name: 'The MIT License text' });
      await expect(text).toContainText('Copyright (c) 2024 Ada Lovelace');
      await expect(unfilled).toHaveText('');

      // GitHub's wording, as information only.
      await expect(page.getByRole('heading', { name: 'Permissions' })).toBeVisible();
      await expect(page.getByText('Commercial use', { exact: true })).toBeVisible();
      await expect(page.getByText(/not legal advice/)).toBeVisible();

      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Download' }).click(),
      ]);
      expect(download.suggestedFilename()).toBe('LICENSE');
      expect((await downloadBytes(download)).toString('utf8')).toContain('2024 Ada Lovelace');

      // Apache's own placeholders are for source-file notices: left, and named.
      await licence.selectOption('apache-2.0');
      await expect(page).toHaveURL(/\/boilerplate\?file=license&license=apache-2\.0$/);
      await expect(page.getByLabel('Year')).toHaveCount(0);
      await expect(page.getByText(/^Left as published:/)).toContainText('[yyyy]');
    },
  );

  test('a link opens the licence it names', routes('/boilerplate'), async ({ page }) => {
    await page.goto('/boilerplate?file=license&license=apache-2.0');
    await expect(page.getByRole('combobox', { name: 'License' })).toHaveValue('apache-2.0');
    await expect(page.getByRole('region', { name: 'The Apache License 2.0 text' })).toContainText(
      'Apache License',
    );
  });
});
