import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

type GlobalWithMessaging = {
  MessagePort?: unknown;
  MessageChannel?: unknown;
  caches?: unknown;
};

(globalThis as GlobalWithMessaging).MessagePort = MessagePort;
(globalThis as GlobalWithMessaging).MessageChannel = MessageChannel;

import { Response as UndiciResponse } from 'undici';

import {
  CONSOLE_IMAGE_CACHE_NAME,
  storedImageCacheKeyOf,
} from './consoleImagePrefetch';
import { buildImageProxyUrl } from './imageProxy';

const swSourceCode = fs.readFileSync(
  path.join(__dirname, '../../../../public/sw.js'),
  'utf-8',
);

const ORIGIN = 'http://localhost';
const IMAGE_URL = 'https://github.com/user-attachments/assets/abc';
const ITEM_URL = 'https://github.com/Acme/Repo/issues/7';

const installFakeCaches = (
  storedUrls: Set<string>,
): { open: jest.Mock; match: jest.Mock } => {
  const match = jest.fn((request: string) =>
    Promise.resolve(
      storedUrls.has(new URL(request, ORIGIN).href)
        ? new UndiciResponse('image')
        : undefined,
    ),
  );
  const open = jest.fn(() => Promise.resolve({ match }));
  (globalThis as GlobalWithMessaging).caches = { open };
  return { open, match };
};

const loadFreshHasStoredImageCopy =
  (): typeof import('./consoleImagePrefetch').hasStoredImageCopy => {
    let loaded:
      typeof import('./consoleImagePrefetch').hasStoredImageCopy | undefined;
    jest.isolateModules(() => {
      loaded = jest.requireActual<typeof import('./consoleImagePrefetch')>(
        './consoleImagePrefetch',
      ).hasStoredImageCopy;
    });
    if (loaded === undefined) throw new Error('module did not load');
    return loaded;
  };

describe('hasStoredImageCopy', () => {
  afterEach(() => {
    delete (globalThis as GlobalWithMessaging).caches;
    jest.restoreAllMocks();
  });

  it.each([
    {
      name: 'a stored copy under the service worker key',
      stored: [
        `${ORIGIN}/api/img?url=${encodeURIComponent(IMAGE_URL)}&repo=Acme%2FRepo`,
      ],
      expected: true,
    },
    {
      name: 'no stored copy',
      stored: [],
      expected: false,
    },
    {
      name: 'a stored copy of the same image for another repository',
      stored: [
        `${ORIGIN}/api/img?url=${encodeURIComponent(IMAGE_URL)}&repo=Acme%2FOther`,
      ],
      expected: false,
    },
  ])('returns $expected for $name', async ({ stored, expected }) => {
    const fake = installFakeCaches(new Set(stored));
    const result = await loadFreshHasStoredImageCopy()(
      buildImageProxyUrl(IMAGE_URL, ITEM_URL),
    );
    expect(result).toBe(expected);
    expect(fake.open).toHaveBeenCalledWith(CONSOLE_IMAGE_CACHE_NAME);
  });

  it('does not look up the cache for an item that is not a GitHub issue or pull request', async () => {
    const fake = installFakeCaches(new Set());
    const result = await loadFreshHasStoredImageCopy()(
      buildImageProxyUrl(IMAGE_URL, 'https://example.com/Acme/Repo/issues/7'),
    );
    expect(result).toBe(false);
    expect(fake.open).not.toHaveBeenCalled();
  });

  it('returns false and logs the error when the cache lookup throws', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    (globalThis as GlobalWithMessaging).caches = {
      open: jest.fn(() => Promise.reject(new Error('storage unavailable'))),
    };
    const result = await loadFreshHasStoredImageCopy()(
      buildImageProxyUrl(IMAGE_URL, ITEM_URL),
    );
    expect(result).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('returns false when the Cache API is not available', async () => {
    expect(
      await loadFreshHasStoredImageCopy()(
        buildImageProxyUrl(IMAGE_URL, ITEM_URL),
      ),
    ).toBe(false);
  });
});

describe('the stored copy key of the page and the key sw.js stores under', () => {
  it('is the key sw.js uses when it stores the image fetched through the same proxy URL', async () => {
    const listeners: Record<string, (event: unknown) => void> = {};
    const storedKeys: string[] = [];
    const imageCache = {
      match: jest.fn(() => Promise.resolve(undefined)),
      put: jest.fn((request: unknown) => {
        storedKeys.push(
          typeof request === 'string'
            ? request
            : (request as { url: string }).url,
        );
        return Promise.resolve();
      }),
      keys: jest.fn(() => Promise.resolve([])),
      delete: jest.fn(() => Promise.resolve(true)),
    };
    const sandbox = vm.createContext({
      self: {
        addEventListener: (type: string, handler: (event: unknown) => void) => {
          listeners[type] = handler;
        },
        location: { origin: ORIGIN },
        clients: {
          claim: jest.fn(),
          matchAll: jest.fn(() => Promise.resolve([])),
        },
        skipWaiting: jest.fn(),
      },
      caches: {
        open: jest.fn(() => Promise.resolve(imageCache)),
        match: jest.fn(() => Promise.resolve(undefined)),
        keys: jest.fn(() => Promise.resolve([])),
        delete: jest.fn(() => Promise.resolve(true)),
      },
      fetch: jest.fn(() =>
        Promise.resolve(
          new UndiciResponse('image', {
            headers: { 'content-type': 'image/png' },
          }),
        ),
      ),
      URL,
      Response: UndiciResponse,
      console,
      AbortController,
      setTimeout,
      clearTimeout,
    });
    vm.runInContext(swSourceCode, sandbox);

    const proxyUrl = buildImageProxyUrl(IMAGE_URL, ITEM_URL);
    const waitUntilPromises: Promise<unknown>[] = [];
    const respondWithPromises: Promise<unknown>[] = [];
    listeners.fetch({
      request: { method: 'GET', url: `${ORIGIN}${proxyUrl}`, mode: 'cors' },
      respondWith: (promise: Promise<unknown>) => {
        respondWithPromises.push(promise);
      },
      waitUntil: (promise: Promise<unknown>) => {
        waitUntilPromises.push(promise);
      },
    });
    await Promise.all(respondWithPromises);
    await Promise.allSettled(waitUntilPromises);

    expect(storedKeys).toHaveLength(1);
    expect(new URL(storedImageCacheKeyOf(proxyUrl) ?? '', ORIGIN).href).toBe(
      storedKeys[0],
    );
  });
});
