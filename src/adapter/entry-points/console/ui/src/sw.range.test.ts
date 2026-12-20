import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

class TestResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: Headers;

  constructor(body: string, status: number) {
    void body;
    this.status = status;
    this.ok = status >= 200 && status < 300;
    this.headers = new Headers({ 'content-type': 'image/png' });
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
    const cacheStorage = {
      open: jest.fn(async () => ({
        match: jest.fn(async (key: string | { url: string }) =>
          cache.get(typeof key === 'string' ? key : key.url),
        ),
        put: jest.fn(),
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
      Headers,
      Response: TestResponse,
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
        headers: new Headers({ Range: 'bytes=0-10' }),
      },
      respondWith: jest.fn(),
      waitUntil: jest.fn(),
    };

    listeners.fetch(event);
    const response = await event.respondWith.mock.calls[0][0];

    expect(mockFetch).toHaveBeenCalledWith(event.request, expect.anything());
    expect(response.status).toBe(206);
  });
});
