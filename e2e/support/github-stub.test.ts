import { describe, expect, it, vi } from 'vitest';
import type { Route } from '@playwright/test';
import { CORS_DEFAULTS, GITHUB_HOSTS, stubGithub, type RoutablePage } from './github-stub.js';

/** A page that records its routes, and a way to send it a request. */
function fakePage() {
  const routes = new Map<string, (route: Route) => Promise<void>>();
  const page = {
    route: vi.fn(async (url: string, handler: (route: Route) => Promise<void>) => {
      routes.set(url, handler);
    }),
  } as unknown as RoutablePage;

  const send = async (
    method: string,
    url: string,
    options: { body?: string; requestHeaders?: string } = {},
  ) => {
    const fulfilled: Array<{ status: number; headers: Record<string, string>; body: string }> = [];
    const route = {
      request: () => ({
        method: () => method,
        url: () => url,
        postData: () => options.body ?? null,
        headerValue: async (name: string) =>
          name === 'access-control-request-headers' ? (options.requestHeaders ?? null) : null,
      }),
      fulfill: async (reply: { status: number; headers: Record<string, string>; body: string }) => {
        fulfilled.push(reply);
      },
    } as unknown as Route;
    const glob = url.startsWith('https://api.github.com/') ? GITHUB_HOSTS[0] : GITHUB_HOSTS[1];
    const handler = routes.get(glob);
    if (!handler) throw new Error(`no route for ${glob}`);
    await handler(route);
    return fulfilled[0];
  };
  return { page, routes, send };
}

describe('stubGithub', () => {
  it('routes both GitHub hosts on the page, never the context', async () => {
    const { page, routes } = fakePage();
    await stubGithub(page, () => undefined);
    expect([...routes.keys()]).toEqual([
      'https://api.github.com/**',
      'https://gist.githubusercontent.com/**',
    ]);
  });

  it('answers 200 with the CORS defaults, and lets a reply add to or override them', async () => {
    const { page, send } = fakePage();
    const stub = await stubGithub(page, (request) =>
      request.url.endsWith('/x')
        ? {
            body: 'bytes',
            headers: { 'x-ratelimit-remaining': '59', 'access-control-allow-origin': 'https://a' },
          }
        : { status: 403, body: '{}' },
    );
    const ok = await send('GET', 'https://api.github.com/x');
    expect(ok?.status).toBe(200);
    expect(ok?.body).toBe('bytes');
    expect(ok?.headers['x-ratelimit-remaining']).toBe('59');
    expect(ok?.headers['access-control-allow-origin']).toBe('https://a');
    expect(ok?.headers['access-control-expose-headers']).toBe(
      CORS_DEFAULTS['access-control-expose-headers'],
    );
    expect(ok?.headers['access-control-expose-headers']).toMatch(/X-RateLimit-Remaining/);
    expect(ok?.headers['access-control-expose-headers']).toMatch(/Retry-After/);

    const limited = await send('GET', 'https://gist.githubusercontent.com/u/1/raw/a.json');
    expect(limited?.status).toBe(403);
    expect(limited?.headers['access-control-allow-origin']).toBe('*');
    expect(stub.requests.map((request) => request.method)).toEqual(['GET', 'GET']);
  });

  it('records the body of a request that has one', async () => {
    const { page, send } = fakePage();
    const stub = await stubGithub(page, () => ({ status: 201, body: '{}' }));
    await send('POST', 'https://api.github.com/gists', { body: '{"files":{}}' });
    expect(stub.requests).toEqual([
      { method: 'POST', url: 'https://api.github.com/gists', body: '{"files":{}}' },
    ]);
  });

  it('answers a preflight itself and records it, without asking the handler', async () => {
    const { page, send } = fakePage();
    const handler = vi.fn(() => ({ body: '' }));
    const stub = await stubGithub(page, handler);
    const preflight = await send('OPTIONS', 'https://api.github.com/gists', {
      requestHeaders: 'authorization,content-type',
    });
    expect(handler).not.toHaveBeenCalled();
    expect(preflight?.status).toBe(204);
    expect(preflight?.headers['access-control-allow-origin']).toBe('*');
    expect(preflight?.headers['access-control-allow-headers']).toBe('authorization,content-type');
    expect(stub.requests).toEqual([
      { method: 'OPTIONS', url: 'https://api.github.com/gists', body: null },
    ]);
    expect(stub.unhandled).toEqual([]);
  });

  it('answers what the handler leaves with a 404, and assertNoUnhandled names it', async () => {
    const { page, send } = fakePage();
    const stub = await stubGithub(page, () => undefined);
    expect(() => stub.assertNoUnhandled()).not.toThrow();
    const reply = await send('GET', 'https://api.github.com/repos/o/r/contents/a.json?ref=main');
    expect(reply?.status).toBe(404);
    expect(reply?.headers['access-control-allow-origin']).toBe('*');
    expect(stub.unhandled).toHaveLength(1);
    expect(() => stub.assertNoUnhandled()).toThrow(
      /1 request\(s\) nothing answered:\n {2}GET https:\/\/api\.github\.com\/repos\/o\/r\/contents\/a\.json\?ref=main/,
    );
  });
});
