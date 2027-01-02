import { MessageChannel, MessagePort } from 'node:worker_threads';
import type { SwHarness } from './sw.cachedFirstNavigation.testHarness';
import {
  createSwHarness,
  SHELL_CACHE_NAME,
} from './sw.cachedFirstNavigation.testHarness';

Object.assign(globalThis, { MessageChannel, MessagePort });
const { Response: UndiciResponse } =
  require('undici') as typeof import('undici');

describe('sw.js install precache ordering', () => {
  const bundlePath = '/assets/precache-new.js';
  const shellDocument = `<!doctype html><script src="${bundlePath}"></script>`;

  const runInstall = async (harness: SwHarness) => {
    harness.mockFetch.mockImplementation((input: unknown) =>
      Promise.resolve(
        new UndiciResponse(
          String(input) === '/' ? shellDocument : 'precache bundle',
          { status: 200 },
        ),
      ),
    );
    const installHandler = harness.listeners.install;
    if (installHandler === undefined) {
      throw new Error('sw.js did not register an install listener');
    }
    const waitUntilPromises: Promise<unknown>[] = [];
    installHandler({
      waitUntil: jest.fn((promise: Promise<unknown>) => {
        waitUntilPromises.push(promise);
      }),
    });
    await Promise.all(waitUntilPromises);
  };

  it.each([
    { name: 'the flag is absent', consoleCachedFirstNavigation: undefined },
    { name: 'the flag is false', consoleCachedFirstNavigation: false },
  ])(
    'stores the shell before bundles and pruning when $name',
    async ({ consoleCachedFirstNavigation }) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation });
      harness.seedCacheEntry(
        SHELL_CACHE_NAME,
        '/assets/index-OLDHASH1.js',
        new UndiciResponse('old bundle'),
      );
      const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME);
      const operationOrder: string[] = [];
      shellCache.put.mockImplementation(
        async (key: string, response: unknown) => {
          operationOrder.push(`put:${key}`);
          shellCache.store.set(key, response);
        },
      );
      shellCache.delete.mockImplementation(async (key: unknown) => {
        const cacheKey =
          typeof key === 'string' ? key : (key as { url: string }).url;
        operationOrder.push(`delete:${cacheKey}`);
        return shellCache.store.delete(cacheKey);
      });

      await runInstall(harness);

      expect(operationOrder).toEqual([
        'put:/',
        `put:${bundlePath}`,
        'delete:http://localhost/assets/index-OLDHASH1.js',
      ]);
    },
  );

  it('stores bundles before the shell when the flag is true', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      '/assets/index-OLDHASH1.js',
      new UndiciResponse('old bundle'),
    );
    const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME);
    const operationOrder: string[] = [];
    shellCache.put.mockImplementation(
      async (key: string, response: unknown) => {
        operationOrder.push(`put:${key}`);
        shellCache.store.set(key, response);
      },
    );
    shellCache.delete.mockImplementation(async (key: unknown) => {
      const cacheKey =
        typeof key === 'string' ? key : (key as { url: string }).url;
      operationOrder.push(`delete:${cacheKey}`);
      return shellCache.store.delete(cacheKey);
    });

    await runInstall(harness);

    expect(operationOrder).toEqual([
      `put:${bundlePath}`,
      'put:/',
      'delete:http://localhost/assets/index-OLDHASH1.js',
    ]);
  });
});
