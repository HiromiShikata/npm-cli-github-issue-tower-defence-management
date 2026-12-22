import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { MessagePort?: unknown }).MessagePort = MessagePort;
(globalThis as { MessageChannel?: unknown }).MessageChannel = MessageChannel;

import { Headers as UndiciHeaders, Response as UndiciResponse } from 'undici';

class TestResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: UndiciHeaders;

  constructor(body: string, status: number) {
    void body;
    this.status = status;
    this.ok = status >= 200 && status < 300;
    this.headers = new UndiciHeaders({ 'content-type': 'image/png' });
  }

  clone(): TestResponse {
    return new TestResponse('', this.status);
  }
}

describe('service worker range requests', () => {
  it('passes a Range request to the network instead of returning a full cached response', async () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../public/sw.js'),
      'utf8',
    );
    const listeners: Record<string, (event: unknown) => void> = {};
    const cache = new Map<string, unknown>();
    const imageUrl =
      'https://user-images.githubusercontent.com/owner/image.png';
    const requestUrl = `http://localhost/api/img?url=${encodeURIComponent(imageUrl)}&itemUrl=${encodeURIComponent('https://github.com/owner/repo/issues/1')}`;
    const cacheKey = `http://localhost/api/img?url=${encodeURIComponent(imageUrl)}&repo=owner%2Frepo`;
    cache.set(cacheKey, new TestResponse('full cached body', 200));
    const mockFetch = jest.fn(
      async () => new TestResponse('partial network body', 206),
    );
    const cachePut = jest.fn();
    const cacheStorage = {
      open: jest.fn(async () => ({
        match: jest.fn(async (key: string | { url: string }) =>
          cache.get(typeof key === 'string' ? key : key.url),
        ),
        put: cachePut,
        keys: jest.fn(async () => []),
        delete: jest.fn(),
      })),
      match: jest.fn(async (key: string | { url: string }) =>
        cache.get(typeof key === 'string' ? key : key.url),
      ),
    };
    const context = vm.createContext({
      self: {
        location: { origin: 'http://localhost' },
        addEventListener: (
          name: string,
          listener: (event: unknown) => void,
        ) => {
          listeners[name] = listener;
        },
        clients: { matchAll: jest.fn(async () => []) },
      },
      caches: cacheStorage,
      fetch: mockFetch,
      URL,
      Headers: UndiciHeaders,
      Response: UndiciResponse,
      AbortController,
      setTimeout,
      clearTimeout,
      console,
    });
    vm.runInContext(source, context);
    const event = {
      request: {
        method: 'GET',
        mode: 'cors',
        url: requestUrl,
        headers: new UndiciHeaders({ Range: 'bytes=0-10' }),
      },
      respondWith: jest.fn(),
      waitUntil: jest.fn(),
    };

    listeners.fetch(event);
    const response = await event.respondWith.mock.calls[0][0];

    expect(mockFetch).toHaveBeenCalledWith(event.request, expect.anything());
    expect(response.status).toBe(206);
    expect(cachePut).not.toHaveBeenCalled();
  });

  it('rejects an offline Range request instead of returning a cached response', async () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../public/sw.js'),
      'utf8',
    );
    const listeners: Record<string, (event: unknown) => void> = {};
    const mockFetch = jest.fn(async () => {
      throw new TypeError('network unavailable');
    });
    const cacheMatch = jest.fn(async () => new UndiciResponse('cached'));
    const context = vm.createContext({
      self: {
        location: { origin: 'http://localhost' },
        addEventListener: (
          name: string,
          listener: (event: unknown) => void,
        ) => {
          listeners[name] = listener;
        },
        clients: { matchAll: jest.fn(async () => []) },
      },
      caches: {
        open: jest.fn(async () => ({
          match: cacheMatch,
        })),
        match: cacheMatch,
      },
      fetch: mockFetch,
      URL,
      Headers: UndiciHeaders,
      Response: UndiciResponse,
      AbortController,
      setTimeout,
      clearTimeout,
      console,
    });
    vm.runInContext(source, context);
    const event = {
      request: {
        method: 'GET',
        mode: 'cors',
        url: 'http://localhost/api/video.mp4',
        headers: new UndiciHeaders({ Range: 'bytes=0-10' }),
      },
      respondWith: jest.fn(),
      waitUntil: jest.fn(),
    };

    listeners.fetch(event);
    await expect(event.respondWith.mock.calls[0][0]).rejects.toThrow(
      'network unavailable',
    );
    expect(mockFetch).toHaveBeenCalled();
    expect(cacheMatch).not.toHaveBeenCalled();
  });
});
