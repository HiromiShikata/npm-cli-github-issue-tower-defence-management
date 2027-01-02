import { MessageChannel, MessagePort } from 'node:worker_threads';
import type { FakeFetchRequest } from './sw.cachedFirstNavigation.testHarness';
import {
  createFetchEvent,
  createSwHarness,
  ORIGIN,
  SHELL_CACHE_NAME,
} from './sw.cachedFirstNavigation.testHarness';

Object.assign(globalThis, { MessageChannel, MessagePort });
const { Response: UndiciResponse } =
  require('undici') as typeof import('undici');

describe('sw.js token-bearing navigation', () => {
  const navigationCases: { name: string; tokenPath: string; path: string }[] = [
    { name: 'the root route', tokenPath: '/?k=token', path: '/' },
    {
      name: 'a project route',
      tokenPath: '/projects/project?k=token',
      path: '/projects/project',
    },
  ];

  it.each(navigationCases)(
    '$name redirects to the saved shell without k while refreshing with the token URL',
    async ({ tokenPath, path }) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      const cachedShellResponse = new UndiciResponse('cached-shell');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', cachedShellResponse);
      let resolveNetwork: () => void = () => undefined;
      harness.mockFetch.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveNetwork = resolve;
          }),
      );

      const tokenRequest: FakeFetchRequest = {
        method: 'GET',
        url: `${ORIGIN}${tokenPath}&other=value`,
        mode: 'navigate',
      };
      const tokenEvent = createFetchEvent(tokenRequest, []);
      const fetchHandler = harness.listeners.fetch;
      if (fetchHandler === undefined) {
        throw new Error('sw.js did not register a fetch listener');
      }
      fetchHandler(tokenEvent);
      const response = await Promise.race([
        tokenEvent.respondWith.mock.calls[0][0] as Promise<Response>,
        new Promise<symbol>((resolve) =>
          setTimeout(() => resolve(Symbol('network-timeout')), 100),
        ),
      ]);
      expect(response).not.toEqual(expect.any(Symbol));
      expect((response as Response).status).toBe(302);
      expect((response as Response).headers.get('location')).toBe(
        `${ORIGIN}${path}?other=value`,
      );
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
      expect(harness.mockFetch).toHaveBeenCalledWith(
        expect.objectContaining({ url: tokenRequest.url }),
      );
      expect(tokenEvent.waitUntil).toHaveBeenCalledTimes(1);
      resolveNetwork();
    },
  );

  it.each(navigationCases)(
    '$name keeps a failed token refresh from failing the redirect',
    async ({ tokenPath, path }) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      harness.seedCacheEntry(
        SHELL_CACHE_NAME,
        '/',
        new UndiciResponse('cached-shell'),
      );
      harness.mockFetch.mockRejectedValue(new Error('network failed'));
      const tokenEvent = createFetchEvent(
        {
          method: 'GET',
          url: `${ORIGIN}${tokenPath}`,
          mode: 'navigate',
        },
        [],
      );
      const fetchHandler = harness.listeners.fetch;
      if (fetchHandler === undefined) {
        throw new Error('sw.js did not register a fetch listener');
      }

      fetchHandler(tokenEvent);

      const response = await tokenEvent.respondWith.mock.calls[0][0];
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe(`${ORIGIN}${path}`);
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
      await expect(
        Promise.all(
          tokenEvent.waitUntil.mock.calls.map(
            (call: [Promise<unknown>]) => call[0],
          ),
        ),
      ).resolves.toEqual([undefined]);
    },
  );

  it.each(navigationCases)(
    '$name returns the network response when no shell is saved',
    async ({ tokenPath }) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      const networkResponse = new UndiciResponse('authenticated-network');
      harness.mockFetch.mockResolvedValue(networkResponse);
      const tokenEvent = createFetchEvent(
        {
          method: 'GET',
          url: `${ORIGIN}${tokenPath}`,
          mode: 'navigate',
        },
        [],
      );
      const fetchHandler = harness.listeners.fetch;
      if (fetchHandler === undefined) {
        throw new Error('sw.js did not register a fetch listener');
      }

      fetchHandler(tokenEvent);

      await expect(tokenEvent.respondWith.mock.calls[0][0]).resolves.toBe(
        networkResponse,
      );
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
      expect(harness.mockFetch).toHaveBeenCalledWith(
        expect.objectContaining({ url: `${ORIGIN}${tokenPath}` }),
      );
    },
  );

  it('leaves a token-bearing root navigation unanswered without the feature flag', async () => {
    jest.useFakeTimers();
    try {
      const harness = createSwHarness();
      harness.seedCacheEntry(
        SHELL_CACHE_NAME,
        '/',
        new UndiciResponse('cached-shell'),
      );
      harness.mockFetch.mockImplementation(() => new Promise(() => {}));

      const tokenEvent = createFetchEvent(
        {
          method: 'GET',
          url: `${ORIGIN}/?k=token`,
          mode: 'navigate',
        },
        [],
      );
      const fetchHandler = harness.listeners.fetch;
      if (fetchHandler === undefined) {
        throw new Error('sw.js did not register a fetch listener');
      }
      fetchHandler(tokenEvent);
      const responsePromise = tokenEvent.respondWith.mock
        .calls[0][0] as Promise<unknown>;
      const timeoutMarker = Symbol('network-timeout');
      const afterBoundWait = new Promise<symbol>((resolve) =>
        setTimeout(() => resolve(timeoutMarker), 1500),
      );

      await jest.advanceTimersByTimeAsync(1500);

      await expect(
        Promise.race([responsePromise, afterBoundWait]),
      ).resolves.toBe(timeoutMarker);
    } finally {
      jest.useRealTimers();
    }
  });
});
