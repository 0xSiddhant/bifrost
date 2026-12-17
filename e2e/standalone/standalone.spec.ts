import fs from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { downloadBytes } from '../support/files.js';
import { fromRepoRoot } from '../support/paths.js';
import { routes } from '../support/journey.js';
import { makePdf } from '../support/pdf.js';
import { stubGithub } from '../support/github-stub.js';
import { test, expect } from '../support/standalone-fixtures.js';
import { mainNav, navigate, press, typeIntoEditor } from '../support/ui.js';

/**
 * The standalone site (PLAN-35): `client/dist-standalone/` from a static
 * server with the container's rules, and no Bifrost server at all. Every test
 * also runs under the no-request guard (support/standalone-fixtures.ts), so a
 * single request for anything but a file of the build fails it.
 */

const SHEET_TITLE = 'The Bifröst is closed';

function sheet(page: Page) {
  return page.getByRole('alertdialog', { name: SHEET_TITLE });
}

/** Clicks `button` and reads back the file the page hands over. */
async function downloaded(page: Page, button: Locator): Promise<{ name: string; text: string }> {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
  return { name: file.suggestedFilename(), text: (await downloadBytes(file)).toString('utf8') };
}

/** The Download beside Save to Pensieve, on every editor. */
function downloadButton(page: Page) {
  return page.getByRole('button', { name: 'Download', exact: true });
}

/** Every page the standalone site ships, cold-loaded by the stub-counter check. */
const STANDALONE_PAGES = [
  '/',
  '/ollivanders',
  '/diagon-alley',
  '/diagon-alley/base64',
  '/diagon-alley/boilerplate',
  '/runestone',
  '/variant',
  '/edda',
  '/groot',
  '/atlas',
  '/loki',
  '/saga',
];

test.describe('standalone shell', () => {
  test(
    'cold-loading every page calls no hub stub and shows no sheet',
    routes('/', '/ollivanders', '/diagon-alley'),
    async ({ page, stubCalls }) => {
      for (const path of STANDALONE_PAGES) {
        await page.goto(path);
        // The app's own heading, not the prerendered one it replaces.
        await expect(page.locator('main.shell-main :is(h1, h2)').first(), path).toBeVisible();
        // Give a stray effect time to fire before counting.
        await page.waitForTimeout(300);
        expect(await stubCalls(page), path).toEqual([]);
        await expect(sheet(page), path).toHaveCount(0);
      }
    },
  );

  test('the nav and hubs carry only what works without a hub', async ({ page }) => {
    await page.goto('/');
    await expect(mainNav(page).getByRole('link')).toHaveText([
      'Midgard',
      'Ollivanders',
      'Diagon Alley',
    ]);
    await expect(page.locator('.shell-footer')).toContainText('build: standalone');
    // Its own address, not the hub's mDNS name, and the real version.
    await expect(page.locator('.footer-mark')).toHaveText(new URL(page.url()).host);
    await expect(page.locator('.shell-footer')).not.toContainText('v0.1.0');
    // The slim Midgard (owner's call): Saga alone, no transfer doors, no Join band.
    await expect(page.getByRole('link', { name: /Saga/ }).first()).toBeVisible();
    await expect(page.getByText(/saved edda/)).toHaveCount(0);
    for (const door of ['Send files', 'Receive files', 'Hermes', 'Accio']) {
      await expect(page.getByText(door, { exact: true }), door).toHaveCount(0);
    }
    await expect(page.getByRole('heading', { name: 'Join Bifrost' })).toHaveCount(0);

    await navigate(page, 'Ollivanders');
    for (const tool of ['Runestone', 'Variant', 'Edda', 'Loki', 'Groot', 'Atlas']) {
      await expect(page.getByRole('link', { name: new RegExp(tool) }).first(), tool).toBeVisible();
    }
    for (const tool of ['Pensieve', 'Brotli']) {
      await expect(page.getByRole('link', { name: new RegExp(`^${tool}`) }), tool).toHaveCount(0);
    }

    await navigate(page, 'Diagon Alley');
    const toolbox = page.getByRole('group', { name: 'Toolbox' });
    await expect(toolbox.getByText('Base64', { exact: true })).toBeVisible();
    for (const tool of ['Nimbus', 'Portkey']) {
      await expect(toolbox.getByText(tool, { exact: true }), tool).toHaveCount(0);
    }
  });

  test('a hub-only deep link shows the sheet as the page, and Okay leads home', async ({
    page,
  }) => {
    for (const path of [
      '/hermes',
      '/pensieve',
      '/upload',
      '/accio',
      '/brotli',
      '/wardens',
      '/go/router',
      '/api/health',
      '/runestone/a-saved-slug',
      '/edda/api/raw/abc',
    ]) {
      await page.goto(path);
      await expect(sheet(page), path).toBeVisible();
      await expect(sheet(page).getByRole('button', { name: 'Try again' }), path).toHaveCount(0);
    }
    await sheet(page).getByRole('button', { name: 'Okay' }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test('a legacy link still lands where it now means', routes('/sigil'), async ({ page }) => {
    await page.goto('/sigil');
    await expect(page).toHaveURL(/\/diagon-alley\/qr$/);
    await expect(page.getByRole('region', { name: 'Make a QR' })).toBeVisible();
  });

  test('an unknown address is still the 404 page', async ({ page }) => {
    await page.goto('/no-such-realm/at/all');
    await expect(page.getByText('404 — off the bridge')).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Back to Midgard' }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test('each public page is its own file for search engines; anything else is a 404', async ({
    page,
    request,
  }) => {
    const titles = new Set<string>();
    for (const path of STANDALONE_PAGES) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(200);
      const html = await response.text();
      const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '';
      titles.add(title);
      expect(html, path).toMatch(/<meta name="description" content="[^"]{50,}"/);
      expect(html, path).toMatch(/<div id="root"><main class="seo-static"><h1>/);
      expect(html, path).not.toContain('noindex');
    }
    expect(titles.size).toBe(STANDALONE_PAGES.length);
    for (const path of ['/hermes', '/runestone/a-saved-slug', '/api/health', '/no-such-realm']) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(404);
      expect(await response.text(), path).toContain('<meta name="robots" content="noindex" />');
    }
    const robots = await request.get('/robots.txt');
    expect(robots.status()).toBe(200);
    expect(await robots.text()).toContain('User-agent: *');

    // In the app, the tab follows the page, and the home page heads itself as a tools site.
    await page.goto('/');
    await expect(page).toHaveTitle(/free developer tools/);
    await expect(page.locator('main.shell-main h1')).toHaveText(
      'Developer tools, in your browser.',
    );
    await navigate(page, 'Ollivanders');
    await expect(page).toHaveTitle(/Code editors/);
    await page
      .getByRole('link', { name: /Runestone/ })
      .first()
      .click();
    await expect(page).toHaveTitle(/JSON editor.*Runestone/);
  });

  // PLAN-40: the two first-paint fonts start with the CSS, from every file.
  test('every HTML file the build ships preloads exactly the two first-paint fonts', async () => {
    const dir = fromRepoRoot('client', 'dist-standalone');
    const pages = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((name) =>
      name.endsWith('.html'),
    );
    expect(pages).toContain('index.html');
    expect(pages).toContain('404.html');
    expect(pages.length).toBeGreaterThan(STANDALONE_PAGES.length);
    for (const name of pages) {
      const html = fs.readFileSync(`${dir}/${name}`, 'utf8');
      const preloads = [...html.matchAll(/<link rel="preload"[^>]*>/g)].map(([tag]) => tag);
      expect(preloads, name).toHaveLength(2);
      for (const tag of preloads) {
        expect(tag, name).toMatch(/as="font"/);
        expect(tag, name).toMatch(/type="font\/woff2"/);
        expect(tag, name).toMatch(/crossorigin/);
      }
      expect(preloads[0], name).toMatch(/\/assets\/space-grotesk-v22-latin-700-[\w-]+\.woff2"/);
      expect(preloads[1], name).toMatch(/\/assets\/inter-v20-latin-regular-[\w-]+\.woff2"/);
    }
  });

  // PLAN-41: the shell's styles are inline, so no page waits on a stylesheet.
  test('every HTML file the build ships carries the shell styles inline and links no stylesheet', async () => {
    const dir = fromRepoRoot('client', 'dist-standalone');
    const pages = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((name) =>
      name.endsWith('.html'),
    );
    expect(pages).toContain('404.html');
    const shells = new Set<string>();
    for (const name of pages) {
      const html = fs.readFileSync(`${dir}/${name}`, 'utf8');
      expect(html, name).not.toMatch(/<link[^>]*rel="stylesheet"/);
      // The first-paint theme style (seoBuild.ts), then the shell's, last in <head>.
      const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(([, css]) => css ?? '');
      expect(styles, name).toHaveLength(2);
      expect(styles[0], name).toMatch(/^html:root\{/);
      expect(styles[1], name).toContain('@font-face');
      expect(styles[1], name).toContain('.shell{');
      expect(html, name).toMatch(/<\/style>\s*<\/head>/);
      shells.add(styles[1] ?? '');
    }
    // One shell stylesheet, the same everywhere, and no longer a file of its own.
    expect(shells.size).toBe(1);
    const sheets = fs.readdirSync(`${dir}/assets`).filter((name) => name.endsWith('.css'));
    expect(sheets.some((name) => /^index-[\w-]+\.css$/.test(name))).toBe(false);
    expect(sheets.length).toBeGreaterThan(5);
  });

  test('a first visit paints the built-in default theme before any script runs', async ({
    browser,
    site,
  }) => {
    const bg = (id: string) =>
      (
        JSON.parse(
          fs.readFileSync(fromRepoRoot('client', 'src', 'assets', 'themes', `${id}.json`), 'utf8'),
        ) as { tokens: Record<string, string> }
      ).tokens['--bg'];
    // BUILT_IN_DEFAULT_THEME (client/src/core/theme/builtInDefault.ts) wins over
    // the device's colour scheme, as the theme engine picks it.
    for (const [colorScheme, theme] of [
      ['light', 'yule'],
      ['dark', 'yule'],
    ] as const) {
      const context = await browser.newContext({ javaScriptEnabled: false, colorScheme });
      const page = await context.newPage();
      await page.goto(`${site.baseUrl}/runestone`);
      const painted = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      );
      expect(painted, colorScheme).toBe(bg(theme));
      // Without JavaScript, the prerendered summary is the page.
      await expect(page.locator('.seo-static h1'), colorScheme).toBeVisible();
      await context.close();
    }
  });

  test('a visitor whose browser runs JavaScript never sees the crawler summary', async ({
    browser,
    site,
  }) => {
    // Hold the app's script back, so the page stays at the moment before
    // React's first render: the summary is in the HTML, and must not show.
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route(/\/assets\/index-[^/]+\.js$/, (route) => route.abort());
    await page.goto(`${site.baseUrl}/runestone`);
    await expect(page.locator('html')).toHaveClass(/\bjs\b/);
    await expect(page.locator('.seo-static')).toHaveCount(1);
    await expect(page.locator('.seo-static')).toBeHidden();
    await context.close();
  });

  test('themes switch, and survive a reload, from the bundle', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /open theme picker/ }).click();
    await page.getByRole('menuitemradio', { name: /Daybreak/ }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'daybreak');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'daybreak');
    await expect(page.getByRole('button', { name: /Theme: Daybreak/ })).toBeVisible();
  });
});

test.describe('standalone features', () => {
  test(
    'Runestone formats in the browser; saving offers the file instead',
    routes('/runestone'),
    async ({ page, stubCalls }) => {
      await page.goto('/runestone');
      await page.getByLabel('Document title').fill('Standalone stone');
      await typeIntoEditor(page, '{"realm":"midgard","bridges":[1,2,3]}');

      // Download, beside Save, needs no hub at all.
      const direct = await downloaded(page, downloadButton(page));
      expect(direct.name).toBe('standaloneStone.json');
      expect(direct.text).toContain('midgard');
      expect(await stubCalls(page)).toHaveLength(0);

      await page.getByRole('button', { name: 'Save to Pensieve' }).click();
      await expect(sheet(page)).toBeVisible();
      expect(await stubCalls(page)).toHaveLength(1);

      const instead = await downloaded(
        page,
        sheet(page).getByRole('button', { name: 'Download instead' }),
      );
      expect(instead).toEqual(direct);
      await expect(sheet(page)).toBeHidden();
    },
  );

  // Tags written out literally so routes.spec.ts can read them as text.
  for (const [kind, content, ext, tags] of [
    ['edda', '# Völuspá\n\nThe seeress speaks of **Yggdrasil**.\n', '.md', routes('/edda')],
    ['groot', 'realm: midgard\nbridges:\n  - bifrost\n', '.yaml', routes('/groot')],
    [
      'atlas',
      '<?xml version="1.0" encoding="UTF-8"?>\n<realms><realm name="midgard"/></realms>\n',
      '.xml',
      routes('/atlas'),
    ],
  ] as const) {
    test(`${kind}: edit, then Download, or Download instead of saving`, tags, async ({ page }) => {
      await page.goto(`/${kind}`);
      await page.getByLabel('Document title').fill(`Standalone ${kind}`);
      await typeIntoEditor(page, content);

      const direct = await downloaded(page, downloadButton(page));
      expect(direct.name).toBe(`standalone${kind[0]?.toUpperCase()}${kind.slice(1)}${ext}`);
      expect(direct.text).toContain(kind === 'edda' ? 'Yggdrasil' : 'midgard');

      await page.getByRole('button', { name: 'Save to Pensieve' }).click();
      const instead = await downloaded(
        page,
        sheet(page).getByRole('button', { name: 'Download instead' }),
      );
      expect(instead).toEqual(direct);
    });
  }

  // PLAN-45: From URL needs no hub. The browser asks GitHub (stubbed here; the
  // guard fails any unstubbed call), and no hub stub is touched.
  test(
    'From URL opens a GitHub file in each editor with no hub',
    routes('/runestone', '/edda', '/groot', '/atlas'),
    async ({ page, stubCalls }) => {
      const files: Record<string, { path: string; body: string; see: string }> = {
        runestone: { path: 'bridge.json', body: '{"realm": "midgard"}', see: 'midgard' },
        edda: { path: 'notes.md', body: '# Völuspá\n', see: 'Völuspá' },
        groot: { path: 'realm.yaml', body: 'realm: asgard\n', see: 'asgard' },
        atlas: {
          path: 'realms.xml',
          body: '<realms><realm name="vanaheim"/></realms>\n',
          see: 'vanaheim',
        },
      };
      const stub = await stubGithub(page, (request) => {
        const hit = Object.values(files).find(
          (file) =>
            request.url ===
            `https://api.github.com/repos/acme/bridge/contents/${file.path}?ref=main`,
        );
        return hit
          ? {
              body: hit.body,
              headers: {
                'content-type': 'application/vnd.github.raw+json; charset=utf-8',
                'x-ratelimit-limit': '60',
                'x-ratelimit-remaining': '57',
              },
            }
          : undefined;
      });
      for (const [kind, file] of Object.entries(files)) {
        await page.goto(`/${kind}`);
        await press(page, page.getByRole('button', { name: 'From URL' }));
        const dialog = page.getByRole('dialog', { name: 'Import from a GitHub link' });
        await dialog
          .getByLabel('GitHub link')
          .fill(`github.com/acme/bridge/blob/main/${file.path}`);
        await press(page, dialog.getByRole('button', { name: 'Load' }));
        await expect(dialog).toBeHidden();
        await expect(
          page.getByRole('status').filter({ hasText: `Imported ${file.path}` }),
        ).toBeVisible();
        await expect(page.locator('.cm-content').filter({ visible: true }).first()).toContainText(
          file.see,
        );
        expect(await stubCalls(page), kind).toEqual([]);
      }
      expect(stub.requests).toHaveLength(4);
      stub.assertNoUnhandled();
    },
  );

  // PLAN-46: Edda's GitHub preview needs no hub either. Render sends the text
  // to GitHub (stubbed) once, and no hub stub is touched.
  test('Edda renders with GitHub with no hub', routes('/edda'), async ({ page, stubCalls }) => {
    const stub = await stubGithub(page, (request) =>
      request.method === 'POST' && request.url === 'https://api.github.com/markdown'
        ? {
            body: '<h1>Völuspá</h1><p>Rendered by GitHub.</p>',
            headers: {
              'content-type': 'text/html;charset=utf-8',
              'x-ratelimit-limit': '60',
              'x-ratelimit-remaining': '56',
            },
          }
        : undefined,
    );
    await page.goto('/edda');
    await typeIntoEditor(page, '# Völuspá\n');
    const pane = page.getByRole('group', { name: 'Pane' });
    if (await pane.isVisible()) await press(page, pane.getByRole('button', { name: 'Preview' }));
    await press(
      page,
      page.getByRole('group', { name: 'Preview surface' }).getByRole('button', { name: 'GitHub' }),
    );
    await press(page, page.getByRole('button', { name: 'Render with GitHub' }));
    await expect(page.locator('.gh-preview .markdown-body')).toContainText('Rendered by GitHub.');
    expect(stub.requests.filter((request) => request.method === 'POST')).toHaveLength(1);
    expect(await stubCalls(page)).toEqual([]);
    stub.assertNoUnhandled();
  });

  test('a hub-only hand-off (the Pensieve button) shows the sheet over the page', async ({
    page,
  }) => {
    await page.goto('/runestone');
    await page.getByRole('button', { name: 'Pensieve', exact: true }).click();
    await expect(sheet(page)).toBeVisible();
    await expect(page).toHaveURL(/\/runestone$/);
  });

  test('Variant compares two JSON documents', routes('/variant'), async ({ page }) => {
    await page.goto('/variant');
    await typeIntoEditor(page, '{"realm":"midgard","bridges":2}', 0);
    await typeIntoEditor(page, '{"realm":"midgard","bridges":3}', 1);
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await expect(page.getByLabel('Diff stats')).toBeVisible();
  });

  test('Loki transforms, and Calcifer runs in this browser', routes('/loki'), async ({ page }) => {
    await page.goto('/loki');
    await typeIntoEditor(page, 'console.log("from the hearth"); 6 * 7');
    await expect(page.getByRole('status').filter({ hasText: 'Parses cleanly' })).toBeVisible();
    await page.getByRole('button', { name: 'Run' }).click();
    await expect(page.locator('.loki-output__body')).toContainText('from the hearth');
    await expect(page.locator('.loki-line--result')).toContainText('42');

    // The script names nothing, so the download gets a relic title, camelCase.
    const file = await downloaded(page, downloadButton(page));
    expect(file.text).toBe('console.log("from the hearth"); 6 * 7');
    expect(file.name).toMatch(/^\p{Ll}+(?:\p{Lu}\p{Ll}+)+\.js$/u);
  });

  test('the toolbox computes in place', routes('/diagon-alley'), async ({ page }) => {
    await page.goto('/diagon-alley/base64');
    const panel = page.getByRole('region', { name: 'Base64' });
    await panel.getByLabel('Text', { exact: true }).fill('héllo 🌉');
    await expect(panel.getByLabel('Base64', { exact: true })).toHaveValue('aMOpbGxvIPCfjIk=');
  });

  // PLAN-47: the snapshot is bundled, so both files are made with no hub and
  // no other host (the no-request guard fails anything but a build file).
  test(
    'Boilerplate makes a .gitignore and a LICENSE with no hub',
    routes('/diagon-alley'),
    async ({ page, stubCalls }) => {
      await page.goto('/diagon-alley/boilerplate');
      const panel = page.getByRole('region', { name: 'Boilerplate' });
      await panel.getByLabel('Filter templates').fill('node');
      await panel.getByRole('checkbox', { name: 'Node', exact: true }).check();
      const output = panel.getByRole('region', { name: 'The combined .gitignore' });
      await expect(output).toContainText('### Node ###');
      await expect(output).toContainText('node_modules/');
      const gitignore = await downloaded(page, panel.getByRole('button', { name: 'Download' }));
      expect(gitignore.name).toBe('gitignore');
      expect(gitignore.text.startsWith('### Node ###\n')).toBe(true);

      await panel.getByRole('button', { name: 'License', exact: true }).click();
      await panel.getByLabel('Copyright holder').fill('Ada Lovelace');
      await expect(panel.getByRole('region', { name: 'The MIT License text' })).toContainText(
        'Ada Lovelace',
      );
      const licence = await downloaded(page, panel.getByRole('button', { name: 'Download' }));
      expect(licence.name).toBe('LICENSE');
      expect(licence.text).toContain('Ada Lovelace');
      expect(await stubCalls(page)).toEqual([]);
    },
  );

  test('Saga presents a dropped PDF', routes('/saga'), async ({ page }) => {
    await page.goto('/saga');
    await page.locator('input[type="file"]').setInputFiles({
      name: 'realms.pdf',
      mimeType: 'application/pdf',
      buffer: makePdf(['Realm one', 'Realm two']),
    });
    const position = page.locator('.saga-footer__position');
    await expect(position).toHaveText('1 / 2');
    await press(page, page.getByRole('button', { name: 'Next slide' }));
    await expect(position).toHaveText('2 / 2');
  });
});

test.describe('standalone Heimdall', () => {
  const sectionNav = (page: Page) => page.getByRole('navigation', { name: 'Sections' });
  /**
   * The prerendered page has loaded before React mounts the app, and the
   * shortcut's listener with it, so a key pressed right after `goto` can
   * reach no listener at all (10 of 15 runs of these tests lost it on a
   * loaded machine). The app's header is the mount.
   */
  const openHeimdall = async (page: Page) => {
    await expect(page.locator('.shell-header')).toBeVisible();
    await page.keyboard.press('Shift+Meta+Comma');
  };

  test('opens without a PIN, on device-local sections only', async ({ page, stubCalls }) => {
    await page.goto('/');
    await openHeimdall(page);
    const dialog = page.getByRole('dialog', { name: 'Heimdall' });
    await expect(sectionNav(page)).toBeVisible();
    await expect(dialog.getByLabel('PIN')).toHaveCount(0);
    await expect(dialog.getByText('These settings live in this browser.')).toBeVisible();
    await expect(sectionNav(page).getByRole('button')).toHaveText([
      'Settings',
      'Sky Relics',
      'Loki',
      'Screensaver',
      'About',
    ]);
    await sectionNav(page).getByRole('button', { name: 'About', exact: true }).click();
    await expect(dialog.locator('.about-grid')).toContainText('standalone');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await stubCalls(page)).toEqual([]);
  });

  test('its settings persist in this browser and reach a second tab', async ({
    page,
    secondTab,
  }) => {
    const other = await secondTab();
    await other.goto('/loki');
    await expect(other.getByRole('button', { name: 'Run' })).toBeVisible();

    await page.goto('/');
    await openHeimdall(page);
    const dialog = page.getByRole('dialog', { name: 'Heimdall' });
    await sectionNav(page).getByRole('button', { name: 'Loki', exact: true }).click();
    const execution = dialog.getByLabel('Enable sandboxed execution');
    await expect(execution).toBeChecked();
    await execution.click();
    await expect(execution).not.toBeChecked();

    // The other tab's Loki follows the storage event: the runner goes away.
    await expect(other.getByRole('button', { name: 'Run' })).toBeHidden();

    await page.reload();
    await openHeimdall(page);
    await sectionNav(page).getByRole('button', { name: 'Loki', exact: true }).click();
    await expect(dialog.getByLabel('Enable sandboxed execution')).not.toBeChecked();
  });

  test('a corrupted stored value costs that field, not the panel', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      localStorage.setItem(
        'bifrost.local.screensaver',
        JSON.stringify({ v: 1, values: { idleSeconds: -4, density: 'high' } }),
      );
      localStorage.setItem('bifrost.local.loki', '{not json');
    });
    await page.reload();
    await openHeimdall(page);
    const dialog = page.getByRole('dialog', { name: 'Heimdall' });
    await sectionNav(page).getByRole('button', { name: 'Screensaver', exact: true }).click();
    await expect(dialog.getByLabel('Particle density')).toHaveValue('high');
    await sectionNav(page).getByRole('button', { name: 'Loki', exact: true }).click();
    await expect(dialog.getByLabel('Enable sandboxed execution')).toBeChecked();
  });
});
