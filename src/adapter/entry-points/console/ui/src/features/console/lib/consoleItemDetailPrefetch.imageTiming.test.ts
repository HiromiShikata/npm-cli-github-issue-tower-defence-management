import type { ConsoleApiClient } from './consoleApi';

const SIMULATED_LATENCY_MS = 100;
const ITEM_COUNT = 40;
const PRIORITY_ORDER_ITEM_COUNT = 60;
const REPOSITORY_URL = 'https://github.com/o/r';

type ImageSource = 'body' | 'comment';

const itemUrlAt = (index: number): string =>
  `${REPOSITORY_URL}/issues/${index}`;
const imageUrlAt = (index: number): string =>
  `https://github.com/user-attachments/assets/00000000-0000-0000-0000-${String(index).padStart(12, '0')}`;
const proxyUrlAt = (index: number): string =>
  `/api/img?url=${encodeURIComponent(imageUrlAt(index))}&itemUrl=${encodeURIComponent(itemUrlAt(index))}`;

const delayed = <T>(value: T): Promise<T> =>
  new Promise<T>((resolve) => {
    setTimeout(() => resolve(value), SIMULATED_LATENCY_MS);
  });

const loadSharedPrefetchWiring = (
  imageSource: ImageSource,
  stateRequestedUrls: string[],
) => {
  let enqueue: (listPayload: unknown, tab: 'todo-by-human') => void = () =>
    undefined;
  jest.isolateModules(() => {
    jest.doMock('./consoleApi', () => ({
      ...jest.requireActual('./consoleApi'),
      hasLocalItemDetailCopy: async () => false,
      readLocalItemMarkdownSources: async () => null,
      createConsoleApiClient: (): ConsoleApiClient =>
        ({
          fetchItemBody: (url: string) => {
            const index = Number(url.split('/').pop());
            return delayed(
              imageSource === 'body' ? `![x](${imageUrlAt(index)})` : 'text',
            );
          },
          fetchCrossReferences: async () => [],
          fetchComments: (url: string) => {
            const index = Number(url.split('/').pop());
            return delayed(
              imageSource === 'comment'
                ? [{ body: `![x](${imageUrlAt(index)})` }]
                : [],
            );
          },
          fetchIssueState: (url: string) => {
            stateRequestedUrls.push(url);
            return delayed({
              state: 'open',
              merged: false,
              isPullRequest: false,
              title: null,
              stateReason: null,
            });
          },
          fetchPrFiles: () => delayed([]),
          fetchPrCommits: () => delayed([]),
          fetchPullRequestStatus: () => delayed({ found: true }),
          fetchRelatedPrs: () => delayed([]),
        }) as unknown as ConsoleApiClient,
    }));
    const module: typeof import('./consoleItemDetailPrefetch') =
      jest.requireActual('./consoleItemDetailPrefetch');
    enqueue = module.enqueueConsoleItemDetailPrefetch;
  });
  return enqueue;
};

describe('item image prefetch timing through the shared prefetch wiring', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.dontMock('./consoleApi');
    jest.restoreAllMocks();
  });

  it.each<{ imageSource: ImageSource }>([
    { imageSource: 'body' },
    { imageSource: 'comment' },
  ])(
    'requests the $imageSource image of the first item before the detail prefetch of the other items has drained',
    async ({ imageSource }) => {
      const fetchMock = jest.fn(async () => ({
        ok: true,
        blob: async () => new Blob(),
      }));
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        writable: true,
        value: fetchMock,
      });
      const stateRequestedUrls: string[] = [];
      const enqueue = loadSharedPrefetchWiring(imageSource, stateRequestedUrls);

      enqueue(
        {
          items: Array.from({ length: ITEM_COUNT }, (_, index) => ({
            url: itemUrlAt(index),
            isPr: false,
            updatedAt: '2026-12-08T00:00:00Z',
          })),
        },
        'todo-by-human',
      );
      await jest.advanceTimersByTimeAsync(SIMULATED_LATENCY_MS * 3);

      const requestedUrls = fetchMock.mock.calls.map(
        (call) => (call as unknown[])[0],
      );
      expect({
        firstItemImageRequested: requestedUrls.includes(proxyUrlAt(0)),
        laterItemStateRequested: stateRequestedUrls.includes(
          itemUrlAt(ITEM_COUNT - 1),
        ),
      }).toEqual({
        firstItemImageRequested: true,
        laterItemStateRequested: false,
      });
    },
  );

  it('preloads the priority-ordered image beyond the first 50 entries before selection', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      blob: async () => new Blob(),
    }));
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fetchMock,
    });
    const stateRequestedUrls: string[] = [];
    const enqueue = loadSharedPrefetchWiring('body', stateRequestedUrls);

    enqueue(
      {
        items: Array.from(
          { length: PRIORITY_ORDER_ITEM_COUNT },
          (_, index) => ({
            url: itemUrlAt(index),
            isPr: false,
            updatedAt: '2026-12-08T00:00:00Z',
          }),
        ),
      },
      'todo-by-human',
    );
    await jest.advanceTimersByTimeAsync(SIMULATED_LATENCY_MS * 100);

    const requestedUrls = fetchMock.mock.calls.map(
      (call) => (call as unknown[])[0],
    );
    expect(requestedUrls).toContain(
      proxyUrlAt(PRIORITY_ORDER_ITEM_COUNT - 1),
    );
  });
});
