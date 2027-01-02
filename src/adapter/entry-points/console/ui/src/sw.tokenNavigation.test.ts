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
    '$name goes to the network with k, then uses the saved shell without k',
    async ({ tokenPath, path }) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      const cachedShellResponse = new UndiciResponse('cached-shell');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', cachedShellResponse);
      const tokenResponse = new UndiciResponse('authenticated-network');
      harness.mockFetch.mockResolvedValueOnce(tokenResponse);

      const tokenRequest: FakeFetchRequest = {
        method: 'GET',
        url: `${ORIGIN}${tokenPath}`,
        mode: 'navigate',
      };
      const tokenEvent = createFetchEvent(tokenRequest, []);
      const fetchHandler = harness.listeners.fetch;
      if (fetchHandler === undefined) {
        throw new Error('sw.js did not register a fetch listener');
      }
      fetchHandler(tokenEvent);
      await expect(tokenEvent.respondWith.mock.calls[0][0]).resolves.toBe(
        tokenResponse,
      );
      expect(harness.mockFetch).toHaveBeenCalledWith(
        expect.objectContaining({ url: tokenRequest.url }),
      );

      harness.mockFetch.mockImplementation(() => new Promise(() => {}));
      const strippedEvent = createFetchEvent(
        {
          method: 'GET',
          url: `${ORIGIN}${path}`,
          mode: 'navigate',
        },
        [],
      );
      fetchHandler(strippedEvent);
      const responsePromise = strippedEvent.respondWith.mock
        .calls[0][0] as Promise<unknown>;
      const timeoutMarker = Symbol('network-timeout');
      const resolvedResponse = await Promise.race([
        responsePromise,
        new Promise<symbol>((resolve) =>
          setTimeout(() => resolve(timeoutMarker), 100),
        ),
      ]);

      expect(resolvedResponse).toBe(cachedShellResponse);
    },
  );
});
