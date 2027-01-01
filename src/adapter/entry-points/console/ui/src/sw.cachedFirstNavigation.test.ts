import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

Object.assign(globalThis, { MessageChannel, MessagePort });

const { Response } = require('undici') as typeof import('undici');

const source = fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8');
type Request = { method: string; url: string; mode: string };
type Cache = { store: Map<string, unknown>; match: jest.Mock; put: jest.Mock; keys: jest.Mock };

type Harness = {
  fetch: jest.Mock;
  cache: Cache;
  event: { request: Request; respondWith: jest.Mock; waitUntil: jest.Mock };
};

const createHarness = (flag: boolean | undefined, cachedShell?: unknown): Harness => {
  const cache: Cache = {
    store: new Map(cachedShell === undefined ? [] : [['/', cachedShell]]),
    match: jest.fn((key: Request | string) => Promise.resolve(cache.store.get(typeof key === 'string' ? key : key.url))),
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
    __CONSOLE_FEATURE_FLAGS__: flag === undefined ? undefined : { consoleCachedFirstNavigation: flag },
  } as Record<string, unknown> & { fetchHandler?: (event: unknown) => void };
  const vmContext = vm.createContext({ self, caches: { open: jest.fn(async () => cache), match: cache.match }, fetch, Response, URL, console, setTimeout, clearTimeout });
  vm.runInContext(source, vmContext);
  vmContext.fetchHandler?.(event);
  return { fetch, cache, event };
};

describe('cached-first console navigation', () => {
  it.each([undefined, false])('uses the network first when the flag is %s', async (flag) => {
    const network = new Response('network response');
    const harness = createHarness(flag, new Response('saved shell'));
    harness.fetch.mockResolvedValue(network);
    const served = await harness.event.respondWith.mock.calls[0][0] as Response;
    await expect(served.text()).resolves.toBe('network response');
    expect(harness.cache.match).not.toHaveBeenCalledWith('/');
  });

  it('answers from the saved shell and starts a background refresh when enabled', async () => {
    const savedShell = new Response('saved shell');
    const harness = createHarness(true, savedShell);
    await expect(harness.event.respondWith.mock.calls[0][0]).resolves.toBe(savedShell);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(harness.event.waitUntil).toHaveBeenCalledTimes(1);
    expect(harness.fetch).toHaveBeenCalledWith('/', { cache: 'no-store' });
  });
});
