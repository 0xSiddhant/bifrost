import type { Page, Route } from '@playwright/test';

/**
 * A stand-in for GitHub in the browser specs (PLAN-45; PLAN-46 reuses it
 * unchanged). The e2e guard aborts every request to a non-loopback host from a
 * context-level route (`guard-fixture.ts`); Playwright runs a page-level route
 * first, so a stubbed host never reaches the guard, while an unstubbed one
 * still fails the test. The contract below is fixed by the plan.
 */

export interface StubbedRequest {
  method: string;
  url: string;
  /** The request body, or null when there is none. */
  body: string | null;
}

export interface StubReply {
  status?: number; // default 200
  headers?: Record<string, string>; // merged over the CORS defaults
  body: string;
}

/** Return a reply to answer, or undefined to leave the request unhandled. */
export type StubHandler = (request: StubbedRequest) => StubReply | undefined;

export interface GithubStub {
  /** Every request the page made to a stubbed host, preflights (`OPTIONS`) included, in order. */
  requests: StubbedRequest[];
  /** Requests the handler left unanswered; each was answered 404. */
  unhandled: StubbedRequest[];
  /** Fails the test when `unhandled` is not empty; every spec calls it in `afterEach`. */
  assertNoUnhandled(): void;
}

/** The hosts the client may call, as page-route globs. */
export const GITHUB_HOSTS = [
  'https://api.github.com/**',
  'https://gist.githubusercontent.com/**',
] as const;

/** What GitHub sends on every API answer, so the page can read the budget. */
export const CORS_DEFAULTS: Readonly<Record<string, string>> = {
  'access-control-allow-origin': '*',
  'access-control-expose-headers':
    'ETag, Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Used, X-RateLimit-Reset, X-RateLimit-Resource',
};

/** The parts of a Playwright `Page` the stub uses; a unit test passes a fake. */
export type RoutablePage = Pick<Page, 'route'>;

/**
 * Registers page routes (never context routes, so the e2e guard's abort is not
 * reached) for `api.github.com` and `gist.githubusercontent.com`. Every reply
 * carries `Access-Control-Allow-Origin: *` and exposes the `X-RateLimit-*` and
 * `Retry-After` headers; an `OPTIONS` preflight is answered by the stub itself
 * and recorded, so a test can assert that none happened.
 */
export async function stubGithub(page: RoutablePage, handler: StubHandler): Promise<GithubStub> {
  const requests: StubbedRequest[] = [];
  const unhandled: StubbedRequest[] = [];

  const answer = async (route: Route) => {
    const request = route.request();
    const seen: StubbedRequest = {
      method: request.method(),
      url: request.url(),
      body: request.postData(),
    };
    requests.push(seen);

    if (seen.method === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          ...CORS_DEFAULTS,
          'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE',
          'access-control-allow-headers':
            (await request.headerValue('access-control-request-headers')) ?? '*',
          'access-control-max-age': '86400',
        },
        body: '',
      });
      return;
    }

    const reply = handler(seen);
    if (reply === undefined) {
      unhandled.push(seen);
      await route.fulfill({
        status: 404,
        headers: { ...CORS_DEFAULTS, 'content-type': 'application/json; charset=utf-8' },
        body: '{"message":"Not Found","documentation_url":"https://docs.github.com/rest"}',
      });
      return;
    }
    await route.fulfill({
      status: reply.status ?? 200,
      headers: { ...CORS_DEFAULTS, ...reply.headers },
      body: reply.body,
    });
  };

  for (const host of GITHUB_HOSTS) await page.route(host, answer);

  return {
    requests,
    unhandled,
    assertNoUnhandled() {
      if (unhandled.length === 0) return;
      const list = unhandled.map((request) => `  ${request.method} ${request.url}`).join('\n');
      throw new Error(`GitHub stub: ${unhandled.length} request(s) nothing answered:\n${list}`);
    },
  };
}
