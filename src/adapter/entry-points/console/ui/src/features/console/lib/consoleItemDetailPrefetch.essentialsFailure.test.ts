import { createConsoleApiClient } from './consoleApi';
import {
  createItemDetailPrefetcher,
  itemDetailTargetsFromListPayload,
} from './consoleItemDetailPrefetch';

describe('prefetch preserves the device copy after an item-body HTTP failure', () => {
  it('keeps the item body available after /api/itembody returns 500 and the device goes offline', async () => {
    const entries = new Map<string, Response>();
    const cache = {
      match: async (url: string) => entries.get(url),
      put: async (url: string, value: Response) => {
        entries.set(url, value);
      },
    };
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: { open: async () => cache },
    });
    let offline = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (offline) throw new TypeError('offline');
      const url = String(input);
      if (url.startsWith('/api/itembody')) {
        return new Response(JSON.stringify({ body: 'cached body' }), {
          status: 500,
        });
      }
      return new Response(JSON.stringify({ comments: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = createConsoleApiClient();
    const prefetcher = createItemDetailPrefetcher({
      client,
      signatureStore: { load: () => ({}), save: () => undefined },
      hasLocalCopy: async () => false,
      concurrency: 1,
      onNetworkFailure: jest.fn(),
    } as never);
    await prefetcher.enqueue(
      itemDetailTargetsFromListPayload({
        items: [
          {
            url: 'https://github.com/o/r/issues/1',
            projectItemId: 'PVTI_1',
            isPr: false,
          },
        ],
      }),
    );
    offline = true;

    await expect(
      client.fetchItemBody('https://github.com/o/r/issues/1'),
    ).resolves.toBe('cached body');
  });
});
