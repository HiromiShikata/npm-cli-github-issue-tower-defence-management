import { MessageChannel, MessagePort } from 'node:worker_threads';
import type {
  FakeFetchRequest,
  SwHarness,
} from './sw.cachedFirstNavigation.testHarness';
import {
  createFetchEvent,
  createSwHarness,
  dispatchFetchEvent,
  flushMicrotasks,
  ORIGIN,
  SHELL_CACHE_NAME,
} from './sw.cachedFirstNavigation.testHarness';

Object.assign(globalThis, { MessageChannel, MessagePort });
const { Response: UndiciResponse } =
  require('undici') as typeof import('undici');
type UndiciResponse = import('undici').Response;

describe('sw.js cached-first navigation contract', () => {
  const navigationCases: { name: string; path: string }[] = [
    { name: 'the root route', path: '/' },
    { name: 'a project route', path: '/projects/some-project' },
  ];

  it.each(navigationCases)(
    '$name returns the cached shell without waiting for an unanswered network request',
    async ({ path: navigationPath }) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      const cachedShellResponse = new UndiciResponse('cached-shell');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', cachedShellResponse);
      harness.mockFetch.mockImplementation(() => new Promise(() => {}));
      const event = createFetchEvent(
        {
          method: 'GET',
          url: `${ORIGIN}${navigationPath}`,
          mode: 'navigate',
        },
        [],
      );
      const handler = harness.listeners.fetch;
      if (handler === undefined) {
        throw new Error('sw.js did not register a fetch listener');
      }
      handler(event);

      const responsePromise = event.respondWith.mock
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

  const bundleRefreshCases: {
    name: string;
    failedBundlePath: string | null;
    expectedShellBody: string;
  }[] = [
    {
      name: 'all referenced bundles are fetched successfully',
      failedBundlePath: null,
      expectedShellBody:
        '<!doctype html><script src="/assets/index-NEWHASH1.js"></script><script src="/assets/index-NEWHASH2.js"></script>',
    },
    {
      name: 'one referenced bundle fails to fetch',
      failedBundlePath: '/assets/index-NEWHASH2.js',
      expectedShellBody: 'previous-shell',
    },
  ];

  it.each(bundleRefreshCases)(
    'updates the shell atomically when $name',
    async ({ failedBundlePath, expectedShellBody }) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      const previousShell = new UndiciResponse('previous-shell');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', previousShell);
      harness.seedCacheEntry(
        SHELL_CACHE_NAME,
        '/assets/previous.js',
        new UndiciResponse('previous-bundle'),
      );
      const refreshedShellBody =
        '<!doctype html><script src="/assets/index-NEWHASH1.js"></script><script src="/assets/index-NEWHASH2.js"></script>';
      const bundleResponses = new Map<string, UndiciResponse>([
        [`${ORIGIN}/assets/index-NEWHASH1.js`, new UndiciResponse('new-a')],
        [`${ORIGIN}/assets/index-NEWHASH2.js`, new UndiciResponse('new-b')],
      ]);
      harness.mockFetch.mockImplementation((input: unknown) => {
        const requestUrl = String(input);
        if (
          requestUrl === `${ORIGIN}/assets/index-NEWHASH2.js` &&
          failedBundlePath !== null
        ) {
          return Promise.reject(new Error('bundle fetch failed'));
        }
        const bundleResponse = bundleResponses.get(requestUrl);
        if (bundleResponse !== undefined) {
          return Promise.resolve(bundleResponse);
        }
        return Promise.resolve(
          new UndiciResponse(refreshedShellBody, { status: 200 }),
        );
      });

      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}/projects/some-project`,
        mode: 'navigate',
      });
      await event.respondWith.mock.calls[0][0];
      await Promise.allSettled(
        event.waitUntil.mock.calls.map((call: unknown[]) => call[0]),
      );
      await flushMicrotasks();

      const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME).store;
      const storedShell = shellCache.get('/') as UndiciResponse | undefined;
      expect(storedShell).toBeDefined();
      await expect(storedShell?.text()).resolves.toBe(expectedShellBody);
      if (failedBundlePath === null) {
        expect(shellCache.has('/assets/index-NEWHASH1.js')).toBe(true);
        expect(shellCache.has('/assets/index-NEWHASH2.js')).toBe(true);
      } else {
        expect(shellCache.has('/assets/previous.js')).toBe(true);
        expect(shellCache.has('/assets/index-NEWHASH1.js')).toBe(false);
        expect(shellCache.has('/assets/index-NEWHASH2.js')).toBe(false);
      }
    },
  );

  it.each([401, 503])(
    'does not store a non-ok navigation response with status %s as the shell',
    async (status) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      const networkResponse = new UndiciResponse('not-shell', { status });
      harness.mockFetch.mockResolvedValue(networkResponse);

      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}/projects/some-project`,
        mode: 'navigate',
      });

      await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
        networkResponse,
      );
      await flushMicrotasks();
      expect(harness.getCacheEntry(SHELL_CACHE_NAME).store.has('/')).toBe(
        false,
      );
    },
  );

  it('returns the network response on the first visit when no shell is cached', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    const networkResponse = new UndiciResponse('first-network-shell');
    harness.mockFetch.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(networkResponse), 25),
        ),
    );

    const event = dispatchFetchEvent(harness, {
      method: 'GET',
      url: `${ORIGIN}/`,
      mode: 'navigate',
    });

    await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
      networkResponse,
    );
  });
});

describe('sw.js shell replacement ordering', () => {
  const OLD_BUNDLE = '/assets/old.js';
  const NEW_BUNDLE = '/assets/new.js';
  const shellDocumentHtml = (bundlePath: string): string =>
    `<!doctype html><script src="${bundlePath}"></script>`;

  const sendRefreshMessage = async (harness: SwHarness) => {
    const messageHandler = harness.listeners.message;
    if (messageHandler === undefined) {
      throw new Error('sw.js did not register a message listener');
    }
    const channel = new MessageChannel();
    const reply = new Promise<unknown>((resolve) => {
      channel.port2.once('message', resolve);
    });
    channel.port2.start();
    const waitUntilPromises: Promise<unknown>[] = [];
    messageHandler({
      data: { type: 'refresh-console-shell' },
      ports: [channel.port1],
      waitUntil: jest.fn((promise: Promise<unknown>) => {
        waitUntilPromises.push(promise);
      }),
    });
    await Promise.all(waitUntilPromises);
    const result = await reply;
    channel.port1.close();
    channel.port2.close();
    return result;
  };

  it('stores the refreshed shell only after every refreshed bundle is stored', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      '/',
      new UndiciResponse(shellDocumentHtml(OLD_BUNDLE)),
    );
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      OLD_BUNDLE,
      new UndiciResponse('old bundle'),
    );
    harness.mockFetch.mockImplementation((input: unknown) =>
      Promise.resolve(
        new UndiciResponse(
          String(input).endsWith('/')
            ? shellDocumentHtml(NEW_BUNDLE)
            : 'new bundle',
          { status: 200 },
        ),
      ),
    );
    const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME);
    const putOrder: string[] = [];
    shellCache.put.mockImplementation(
      async (key: string, response: unknown) => {
        putOrder.push(key);
        shellCache.store.set(key, response);
      },
    );

    await sendRefreshMessage(harness);

    expect(putOrder).toEqual([NEW_BUNDLE, '/']);
  });

  it('keeps the previous shell when storing a refreshed bundle rejects', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    const previousShell = new UndiciResponse(shellDocumentHtml(OLD_BUNDLE));
    harness.seedCacheEntry(SHELL_CACHE_NAME, '/', previousShell);
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      OLD_BUNDLE,
      new UndiciResponse('old bundle'),
    );
    harness.mockFetch.mockImplementation((input: unknown) =>
      Promise.resolve(
        new UndiciResponse(
          String(input).endsWith('/')
            ? shellDocumentHtml(NEW_BUNDLE)
            : 'new bundle',
          { status: 200 },
        ),
      ),
    );
    const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME);
    shellCache.put.mockImplementation(
      async (key: string, response: unknown) => {
        if (key === NEW_BUNDLE) {
          throw new Error('bundle storage failed');
        }
        shellCache.store.set(key, response);
      },
    );

    await expect(sendRefreshMessage(harness)).resolves.toEqual({
      updated: false,
      current: false,
    });
    expect(shellCache.store.get('/')).toBe(previousShell);
  });
});

describe('sw.js install precache ordering', () => {
  const bundlePath = '/assets/precache-new.js';
  const shellDocument = `<!doctype html><script src="${bundlePath}"></script>`;

  const runInstall = async (
    harness: SwHarness,
    responseForBundle: unknown = 'precache bundle',
  ) => {
    harness.mockFetch.mockImplementation((input: unknown) =>
      Promise.resolve(
        new UndiciResponse(
          String(input) === '/' ? shellDocument : String(responseForBundle),
          {
            status: 200,
          },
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
    return Promise.all(waitUntilPromises);
  };

  it('stores every precached bundle before storing the shell document', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME);
    const putOrder: string[] = [];
    shellCache.put.mockImplementation(
      async (key: string, response: unknown) => {
        putOrder.push(key);
        shellCache.store.set(key, response);
      },
    );

    await runInstall(harness);

    expect(putOrder).toEqual([bundlePath, '/']);
  });

  it('keeps the previous shell when storing a precached bundle rejects', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    const previousShell = new UndiciResponse('previous shell');
    harness.seedCacheEntry(SHELL_CACHE_NAME, '/', previousShell);
    const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME);
    shellCache.put.mockImplementation(
      async (key: string, response: unknown) => {
        if (key === bundlePath) {
          throw new Error('bundle storage failed');
        }
        shellCache.store.set(key, response);
      },
    );

    await expect(runInstall(harness)).rejects.toThrow('bundle storage failed');
    expect(shellCache.store.get('/')).toBe(previousShell);
  });
});

describe('sw.js consoleCachedFirstNavigation feature flag', () => {
  const navigationCases: { name: string; path: string }[] = [
    { name: 'the root route', path: '/' },
    { name: 'a project route', path: '/projects/some-project' },
  ];

  it.each(navigationCases)(
    '$name remains network-first when consoleCachedFirstNavigation is off',
    async ({ path: navigationPath }) => {
      const harness = createSwHarness({
        consoleCachedFirstNavigation: false,
      });
      const cachedShellResponse = new UndiciResponse('cached-shell');
      const networkResponse = new UndiciResponse('network-shell');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', cachedShellResponse);
      harness.mockFetch.mockResolvedValue(networkResponse);

      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}${navigationPath}`,
        mode: 'navigate',
      });

      await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
        networkResponse,
      );
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each(navigationCases)(
    '$name serves the cached shell first when consoleCachedFirstNavigation is on',
    async ({ path: navigationPath }) => {
      const harness = createSwHarness({
        consoleCachedFirstNavigation: true,
      });
      const cachedShellResponse = new UndiciResponse('cached-shell');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', cachedShellResponse);
      harness.mockFetch.mockReturnValue(new Promise(() => undefined));

      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}${navigationPath}`,
        mode: 'navigate',
      });

      await expect(
        Promise.race([
          event.respondWith.mock.calls[0][0],
          new Promise((resolve) => setTimeout(() => resolve('timeout'), 100)),
        ]),
      ).resolves.toBe(cachedShellResponse);
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each(navigationCases)(
    '$name serves the cached shell first when consoleCachedFirstNavigation is on',
    async ({ path: navigationPath }) => {
      const harness = createSwHarness({
        consoleCachedFirstNavigation: true,
      });
      const cachedShellResponse = new UndiciResponse('cached-shell');
      harness.seedCacheEntry(SHELL_CACHE_NAME, '/', cachedShellResponse);
      harness.mockFetch.mockReturnValue(new Promise(() => undefined));

      const event = dispatchFetchEvent(harness, {
        method: 'GET',
        url: `${ORIGIN}${navigationPath}`,
        mode: 'navigate',
      });

      await expect(
        Promise.race([
          event.respondWith.mock.calls[0][0],
          new Promise((resolve) => setTimeout(() => resolve('timeout'), 100)),
        ]),
      ).resolves.toBe(cachedShellResponse);
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
    },
  );
});

it('serves the saved / screen immediately and does not wait for the network', async () => {
  const harness = createSwHarness({ consoleCachedFirstNavigation: true });
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  };
  const savedScreen = new UndiciResponse('saved-screen-body');
  harness.seedCacheEntry(SHELL_CACHE_NAME, '/', savedScreen);
  harness.mockFetch.mockReturnValue(new Promise(() => undefined));

  const event = dispatchFetchEvent(harness, request);

  expect(event.respondWith).toHaveBeenCalledTimes(1);
  const resolvedResponse = await event.respondWith.mock.calls[0][0];
  expect(resolvedResponse).toBe(savedScreen);
  await flushMicrotasks();
  expect(harness.mockFetch).toHaveBeenCalledTimes(1);
});
it('keeps a non-hashed asset while pruning an old hashed bundle on shell refresh', async () => {
  const harness = createSwHarness({ consoleCachedFirstNavigation: true });
  const shellDocument =
    '<!doctype html><html><head><script type="module" src="/assets/index-NEWHASH1.js"></script></head><body></body></html>';
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/index-OLDHASH1.js',
    new UndiciResponse('old'),
  );
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/mermaid-frame.js',
    new UndiciResponse('mermaid'),
  );
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/assets/index-NEWHASH1.js',
    new UndiciResponse('new'),
  );
  harness.mockFetch.mockResolvedValue(
    new UndiciResponse(shellDocument, { status: 200 }),
  );

  const event = dispatchFetchEvent(harness, {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  });
  await event.respondWith.mock.calls[0][0];
  await Promise.all(event.waitUntil.mock.calls.map(([promise]) => promise));
  await flushMicrotasks();

  const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME).store;
  expect(shellCache.has('/assets/index-OLDHASH1.js')).toBe(false);
  expect(shellCache.has('/assets/mermaid-frame.js')).toBe(true);
});
it('clones a first-visit network response before its body is read', async () => {
  const harness = createSwHarness({ consoleCachedFirstNavigation: true });
  const request: FakeFetchRequest = {
    method: 'GET',
    url: `${ORIGIN}/`,
    mode: 'navigate',
  };
  const operationOrder: string[] = [];
  const mockResponse = {
    ok: true,
    clone: jest.fn(() => {
      operationOrder.push('clone');
      return { text: jest.fn(() => operationOrder.push('body-read')) };
    }),
  };
  harness.mockFetch.mockImplementation(() => Promise.resolve(mockResponse));
  harness.mockCacheStorage.open.mockImplementation(() => {
    operationOrder.push('cache-open');
    return Promise.resolve(harness.getCacheEntry(SHELL_CACHE_NAME));
  });

  const event = createFetchEvent(request, []);
  harness.listeners.fetch?.(event);
  const resolvedResponse = await event.respondWith.mock.calls[0][0];

  expect(resolvedResponse).toBe(mockResponse);
  expect(mockResponse.clone).toHaveBeenCalled();
  expect(operationOrder.slice(0, 4)).toEqual([
    'cache-open',
    'clone',
    'clone',
    'clone',
  ]);
  expect(operationOrder).not.toContain('body-read');
});
it('serves the saved screen while a never-answering connection refresh remains pending', async () => {
  const harness = createSwHarness({ consoleCachedFirstNavigation: true });
  const documentReferencing = (hash: string): string =>
    `<!doctype html><script src="/assets/index-${hash}.js"></script>`;
  harness.seedCacheEntry(
    SHELL_CACHE_NAME,
    '/',
    new UndiciResponse(documentReferencing('NEWHASH1')),
  );
  harness.mockFetch.mockReturnValue(new Promise(() => undefined));

  const event = createFetchEvent(
    {
      method: 'GET',
      url: `${ORIGIN}/projects/umino/queued`,
      mode: 'navigate',
    },
    [],
  );
  harness.listeners.fetch?.(event);
  const served: UndiciResponse = await event.respondWith.mock.calls[0][0];
  await flushMicrotasks();

  expect(await served.text()).toContain('/assets/index-NEWHASH1.js');
  expect(harness.mockFetch).toHaveBeenCalledTimes(1);
  expect(event.waitUntil).toHaveBeenCalledTimes(1);
});

describe('sw.js cached-first navigation refresh (design N1)', () => {
  const OLD_BUNDLE = '/assets/old.js';
  const NEW_BUNDLE = '/assets/new.js';
  const SHARED_BUNDLE = '/assets/shared.js';
  const STALE_BUNDLE = '/assets/stale-Ab12Cd34.js';

  const shellDocumentHtml = (bundlePaths: string[]): string =>
    `<!doctype html><html><head>${bundlePaths
      .map(
        (bundlePath) => `<script type="module" src="${bundlePath}"></script>`,
      )
      .join('')}</head><body></body></html>`;

  const htmlResponse = (body: string, status = 200): UndiciResponse =>
    new UndiciResponse(body, {
      status,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });

  const requestedUrl = (input: unknown): string =>
    typeof input === 'string' ? input : (input as { url: string }).url;

  const requestedPaths = (harness: SwHarness): string[] =>
    harness.mockFetch.mock.calls.map(
      ([input]) => new URL(requestedUrl(input), ORIGIN).pathname,
    );

  const navigationRequest = (path: string): FakeFetchRequest => ({
    method: 'GET',
    url: `${ORIGIN}${path}`,
    mode: 'navigate',
  });

  function seedShell(
    harness: SwHarness,
    bundlePaths: string[],
  ): UndiciResponse {
    const savedShell = htmlResponse(shellDocumentHtml(bundlePaths));
    harness.seedCacheEntry(SHELL_CACHE_NAME, '/', savedShell);
    for (const bundlePath of bundlePaths) {
      harness.seedCacheEntry(
        SHELL_CACHE_NAME,
        bundlePath,
        new UndiciResponse(`saved ${bundlePath}`),
      );
    }
    return savedShell;
  }

  function routeShellFetch(
    harness: SwHarness,
    shell: () => Promise<UndiciResponse>,
  ): void {
    harness.mockFetch.mockImplementation((input: unknown) => {
      const requestPath = new URL(requestedUrl(input), ORIGIN).pathname;
      if (requestPath === '/') {
        return shell();
      }
      return Promise.resolve(new UndiciResponse(`network ${requestPath}`));
    });
  }

  it.each(['/', '/projects/some-project'])(
    'redirects %s to the URL without the token query while fetching the token URL',
    async (pagePath) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      seedShell(harness, [OLD_BUNDLE]);
      harness.mockFetch.mockReturnValue(new Promise(() => undefined));

      const event = createFetchEvent(
        {
          method: 'GET',
          url: `${ORIGIN}${pagePath}?k=token-value`,
          mode: 'navigate',
        },
        [],
      );
      const handler = harness.listeners.fetch;
      if (handler === undefined) {
        throw new Error('sw.js did not register a fetch listener');
      }
      handler(event);

      const timeoutMarker = Symbol('network-timeout');
      const response = await Promise.race([
        event.respondWith.mock.calls[0][0] as Promise<UndiciResponse>,
        new Promise<symbol>((resolve) =>
          setTimeout(() => resolve(timeoutMarker), 100),
        ),
      ]);
      expect(response).not.toBe(timeoutMarker);
      const redirectResponse = response as UndiciResponse;
      expect(redirectResponse.status).toBe(302);
      expect(redirectResponse.headers.get('location')).toBe(
        `${ORIGIN}${pagePath}`,
      );
      expect(harness.mockFetch).toHaveBeenCalledTimes(1);
      const requested = new URL(
        requestedUrl(harness.mockFetch.mock.calls[0][0]),
        ORIGIN,
      );
      expect(requested.searchParams.get('k')).toBe('token-value');
      expect(requested.href).toBe(`${ORIGIN}${pagePath}?k=token-value`);
    },
  );

  it('does not fetch any bundle when the refreshed shell HTML equals the saved one', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    const savedShellHtml = shellDocumentHtml([OLD_BUNDLE]);
    harness.seedCacheEntry(SHELL_CACHE_NAME, '/', htmlResponse(savedShellHtml));
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      OLD_BUNDLE,
      new UndiciResponse('saved old'),
    );
    routeShellFetch(harness, () =>
      Promise.resolve(htmlResponse(savedShellHtml)),
    );

    const event = dispatchFetchEvent(
      harness,
      navigationRequest('/projects/some-project'),
    );
    await event.respondWith.mock.calls[0][0];

    expect(requestedPaths(harness)).toEqual(['/']);
  });

  it('keeps the parts the returned old screen references and removes only parts neither screen references', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    seedShell(harness, [OLD_BUNDLE, SHARED_BUNDLE]);
    harness.seedCacheEntry(
      SHELL_CACHE_NAME,
      STALE_BUNDLE,
      new UndiciResponse('saved stale'),
    );
    routeShellFetch(harness, () =>
      Promise.resolve(
        htmlResponse(shellDocumentHtml([NEW_BUNDLE, SHARED_BUNDLE])),
      ),
    );

    const event = dispatchFetchEvent(
      harness,
      navigationRequest('/projects/some-project'),
    );
    await event.respondWith.mock.calls[0][0];

    const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME).store;
    const storedShell = shellCache.get('/') as UndiciResponse | undefined;
    await expect(storedShell?.text()).resolves.toContain(NEW_BUNDLE);
    expect(shellCache.has(NEW_BUNDLE)).toBe(true);
    expect(shellCache.has(SHARED_BUNDLE)).toBe(true);
    expect(shellCache.has(OLD_BUNDLE)).toBe(true);
    expect(shellCache.has(STALE_BUNDLE)).toBe(false);
  });

  const failedRefreshCases: {
    name: string;
    serverShell: () => Promise<UndiciResponse>;
  }[] = [
    {
      name: 'a 401 response',
      serverShell: () => Promise.resolve(htmlResponse('unauthorized', 401)),
    },
    {
      name: 'a 500 response',
      serverShell: () => Promise.resolve(htmlResponse('server error', 500)),
    },
    {
      name: 'a rejected request',
      serverShell: () => Promise.reject(new Error('shell fetch failed')),
    },
  ];

  it.each(failedRefreshCases)(
    'changes nothing and logs a warning when the refresh fails with $name',
    async ({ serverShell }) => {
      const warnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      const savedShell = seedShell(harness, [OLD_BUNDLE]);
      harness.seedCacheEntry(
        SHELL_CACHE_NAME,
        STALE_BUNDLE,
        new UndiciResponse('saved stale'),
      );
      routeShellFetch(harness, serverShell);

      const event = dispatchFetchEvent(
        harness,
        navigationRequest('/projects/some-project'),
      );
      await event.respondWith.mock.calls[0][0];
      await flushMicrotasks();

      const shellCache = harness.getCacheEntry(SHELL_CACHE_NAME).store;
      expect(shellCache.get('/')).toBe(savedShell);
      expect(shellCache.has(OLD_BUNDLE)).toBe(true);
      expect(shellCache.has(STALE_BUNDLE)).toBe(true);
      expect(requestedPaths(harness)).toEqual(['/']);
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    },
  );

  it('runs one background refresh at a time while navigations are answered from the saved shell', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    const savedShell = seedShell(harness, [OLD_BUNDLE]);
    let resolveRefresh: (response: UndiciResponse) => void = () => undefined;
    routeShellFetch(
      harness,
      () =>
        new Promise<UndiciResponse>((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    const handler = harness.listeners.fetch;
    if (handler === undefined) {
      throw new Error('sw.js did not register a fetch listener');
    }
    const waitUntilPromises: Promise<unknown>[] = [];
    const firstEvent = createFetchEvent(
      navigationRequest('/projects/first'),
      waitUntilPromises,
    );
    const secondEvent = createFetchEvent(
      navigationRequest('/projects/second'),
      waitUntilPromises,
    );
    handler(firstEvent);
    handler(secondEvent);

    await expect(firstEvent.respondWith.mock.calls[0][0]).resolves.toBe(
      savedShell,
    );
    await expect(secondEvent.respondWith.mock.calls[0][0]).resolves.toBe(
      savedShell,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(requestedPaths(harness).filter((path) => path === '/')).toHaveLength(
      1,
    );

    resolveRefresh(htmlResponse(shellDocumentHtml([OLD_BUNDLE])));
    await Promise.all(waitUntilPromises);
  });

  const refreshMessageCases: {
    name: string;
    serverShell: () => Promise<UndiciResponse>;
    expected: { updated: boolean; current: boolean };
  }[] = [
    {
      name: 'the refreshed shell replaces the saved one',
      serverShell: () =>
        Promise.resolve(htmlResponse(shellDocumentHtml([NEW_BUNDLE]))),
      expected: { updated: true, current: true },
    },
    {
      name: 'the saved shell already equals the server HTML',
      serverShell: () =>
        Promise.resolve(htmlResponse(shellDocumentHtml([OLD_BUNDLE]))),
      expected: { updated: false, current: true },
    },
    {
      name: 'the refresh fails with a 500 response',
      serverShell: () => Promise.resolve(htmlResponse('server error', 500)),
      expected: { updated: false, current: false },
    },
  ];

  it.each(refreshMessageCases)(
    'replies with the refresh outcome when $name',
    async ({ serverShell, expected }) => {
      const warnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const harness = createSwHarness({ consoleCachedFirstNavigation: true });
      seedShell(harness, [OLD_BUNDLE]);
      routeShellFetch(harness, serverShell);
      const messageHandler = harness.listeners.message;
      if (messageHandler === undefined) {
        throw new Error('sw.js did not register a message listener');
      }
      const channel = new MessageChannel();
      const replyTimeoutMarker = null;
      let replyTimeoutId: ReturnType<typeof setTimeout> | undefined;
      const reply = Promise.race<unknown>([
        new Promise<unknown>((resolve) => {
          channel.port2.once('message', resolve);
        }),
        new Promise<unknown>((resolve) => {
          replyTimeoutId = setTimeout(() => resolve(replyTimeoutMarker), 200);
        }),
      ]);
      const waitUntilPromises: Promise<unknown>[] = [];
      messageHandler({
        data: { type: 'refresh-console-shell' },
        ports: [channel.port1],
        waitUntil: jest.fn((promise: Promise<unknown>) => {
          waitUntilPromises.push(promise);
        }),
      });

      await expect(reply).resolves.toEqual(expected);
      if (replyTimeoutId !== undefined) clearTimeout(replyTimeoutId);
      await Promise.all(waitUntilPromises);
      channel.port1.close();
      channel.port2.close();
      warnSpy.mockRestore();
    },
  );

  it.each([
    { name: 'absent', consoleCachedFirstNavigation: undefined },
    { name: 'false', consoleCachedFirstNavigation: false },
  ])(
    'replies that the saved shell is current without fetching when the feature flag is $name',
    async ({ consoleCachedFirstNavigation }) => {
      const harness = createSwHarness({ consoleCachedFirstNavigation });
      harness.seedCacheEntry(
        SHELL_CACHE_NAME,
        '/',
        new UndiciResponse('cached-shell'),
      );
      const messageHandler = harness.listeners.message;
      if (messageHandler === undefined) {
        throw new Error('sw.js did not register a message listener');
      }
      const channel = new MessageChannel();
      const reply = new Promise<unknown>((resolve) => {
        channel.port2.once('message', resolve);
      });
      channel.port2.start();
      const timeoutMarker = Symbol('reply-timeout');

      messageHandler({
        data: { type: 'refresh-console-shell' },
        ports: [channel.port1],
        waitUntil: jest.fn(),
      });

      const result = await Promise.race([
        reply,
        new Promise<symbol>((resolve) =>
          setTimeout(() => resolve(timeoutMarker), 100),
        ),
      ]);
      expect(result).toEqual({ updated: false, current: true });
      expect(harness.mockFetch).not.toHaveBeenCalled();
      channel.port1.close();
      channel.port2.close();
    },
  );

  it('leaves a /v2/ navigation out of the service worker even when a shell is saved', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    seedShell(harness, [OLD_BUNDLE]);

    const event = dispatchFetchEvent(
      harness,
      navigationRequest('/v2/projects/acme/prs'),
    );

    expect(event.respondWith).not.toHaveBeenCalled();
    expect(requestedPaths(harness)).toEqual([]);
  });

  it('leaves the mermaid frame navigation to the network even when a shell is saved', async () => {
    const harness = createSwHarness({ consoleCachedFirstNavigation: true });
    seedShell(harness, [OLD_BUNDLE]);
    const networkResponse = new UndiciResponse('network-frame');
    harness.mockFetch.mockResolvedValue(networkResponse);

    const event = dispatchFetchEvent(
      harness,
      navigationRequest('/mermaid-frame.html'),
    );

    await expect(event.respondWith.mock.calls[0][0]).resolves.toBe(
      networkResponse,
    );
    expect(requestedPaths(harness)).toContain('/mermaid-frame.html');
  });
});

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const { Response } = require('undici') as typeof import('undici');

const source = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
type Request = { method: string; url: string; mode: string };
type Cache = {
  store: Map<string, unknown>;
  match: jest.Mock;
  put: jest.Mock;
  keys: jest.Mock;
};

type Harness = {
  fetch: jest.Mock;
  cache: Cache;
  event: { request: Request; respondWith: jest.Mock; waitUntil: jest.Mock };
};

const createHarness = (
  flag: boolean | undefined,
  cachedShell?: unknown,
): Harness => {
  const cache: Cache = {
    store: new Map(cachedShell === undefined ? [] : [['/', cachedShell]]),
    match: jest.fn((key: Request | string) =>
      Promise.resolve(cache.store.get(typeof key === 'string' ? key : key.url)),
    ),
    put: jest.fn((key: Request | string, response: Response) => {
      cache.store.set(typeof key === 'string' ? key : key.url, response);
      return Promise.resolve();
    }),
    keys: jest.fn(async () => []),
  };
  const fetch = jest.fn().mockResolvedValue(new Response('network response'));
  const event = {
    request: { method: 'GET', url: `http://localhost/`, mode: 'navigate' },
    respondWith: jest.fn(),
    waitUntil: jest.fn(),
  };
  const self = {
    location: { origin: 'http://localhost' },
    addEventListener: (name: string, handler: (event: unknown) => void) => {
      if (name === 'fetch') vmContext.fetchHandler = handler;
    },
    __CONSOLE_FEATURE_FLAGS__:
      flag === undefined ? undefined : { consoleCachedFirstNavigation: flag },
  } as Record<string, unknown> & { fetchHandler?: (event: unknown) => void };
  const vmContext = vm.createContext({
    self,
    caches: { open: jest.fn(async () => cache), match: cache.match },
    fetch,
    Response,
    URL,
    console,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(source, vmContext);
  vmContext.fetchHandler?.(event);
  return { fetch, cache, event };
};

describe('cached-first console navigation', () => {
  it.each([undefined, false])(
    'uses the network first when the flag is %s',
    async (flag) => {
      const network = new Response('network response');
      const harness = createHarness(flag, new Response('saved shell'));
      harness.fetch.mockResolvedValue(network);
      const served = (await harness.event.respondWith.mock
        .calls[0][0]) as Response;
      await expect(served.text()).resolves.toBe('network response');
      expect(harness.cache.match).not.toHaveBeenCalledWith('/');
    },
  );

  it('answers from the saved shell and starts a background refresh when enabled', async () => {
    const savedShell = new Response('saved shell');
    const harness = createHarness(true, savedShell);
    await expect(harness.event.respondWith.mock.calls[0][0]).resolves.toBe(
      savedShell,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(harness.event.waitUntil).toHaveBeenCalledTimes(1);
    expect(harness.fetch).toHaveBeenCalledWith('/', { cache: 'no-store' });
  });
});
