import { test, expect } from '../support/fixtures.js';
import { stubGithub } from '../support/github-stub.js';

/**
 * The net's own proof: each of these bodies passes every assertion, and must
 * still FAIL, because the page did something the user would never see. If the
 * guard stopped catching one of these, `test.fail()` turns that into a red run.
 */
test.describe('the no-silent-errors guard', { tag: '@harness' }, () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(
      testInfo.project.name !== 'chromium-desktop',
      'harness self-test: one project is enough',
    );
  });

  test('fails a test on a console.error', async ({ page }) => {
    test.fail();
    await page.goto('/');
    // Runs in the page, which is the point: the guard must see a page's console.
    // eslint-disable-next-line no-console
    await page.evaluate(() => console.error('deliberate'));
    await expect(page.getByRole('heading', { name: /Your devices/ })).toBeVisible();
  });

  test('fails a test on an uncaught page error', async ({ page }) => {
    test.fail();
    await page.goto('/');
    await page.evaluate(() =>
      setTimeout(() => {
        throw new Error('deliberate');
      }, 0),
    );
    await page.waitForTimeout(200);
  });

  test('fails and blocks a request to a non-loopback host', async ({ page }) => {
    test.fail();
    await page.goto('/');
    await page.evaluate(() => fetch('https://example.com/').catch(() => undefined));
    await page.waitForTimeout(200);
  });

  test('fails a test on a refused request', async ({ page }) => {
    test.fail();
    await page.goto('/');
    await page.evaluate(() => fetch('http://127.0.0.1:9/').catch(() => undefined));
    await page.waitForTimeout(500);
  });

  test('passes a clean page', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /Your devices/ })).toBeVisible();
  });

  // PLAN-45 leans on Playwright running a page route before the guard's
  // context route: a stubbed GitHub is answered and never reaches the guard,
  // and the same call unstubbed is still an `external` violation.
  test('lets a page-level GitHub stub answer before the guard', async ({ page }) => {
    const stub = await stubGithub(page, () => ({
      body: '{"stubbed":true}',
      headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '59' },
    }));
    await page.goto('/');
    const answer = await page.evaluate(async () => {
      const response = await fetch('https://api.github.com/repos/o/r/contents/a.json?ref=main', {
        credentials: 'omit',
        headers: { Accept: 'application/vnd.github.raw+json' },
      });
      return {
        body: await response.text(),
        remaining: response.headers.get('x-ratelimit-remaining'),
      };
    });
    expect(answer).toEqual({ body: '{"stubbed":true}', remaining: '59' });
    expect(stub.requests.map((request) => request.method)).toEqual(['GET']);
    stub.assertNoUnhandled();
  });

  test('still fails on the same GitHub call with no stub', async ({ page }) => {
    test.fail();
    await page.goto('/');
    await page.evaluate(() =>
      fetch('https://api.github.com/repos/o/r/contents/a.json?ref=main').catch(() => undefined),
    );
    await page.waitForTimeout(200);
  });
});
