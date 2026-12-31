import { indexedDB } from 'fake-indexeddb';
import { readLocalItemDetailCopies } from './consoleApi';
import { writeStoredConsoleLists } from './consoleDeviceStore';
import {
  CONSOLE_PUSH_NOTIFICATION_TAG,
  handleConsolePush,
} from './consolePushSync';

Object.defineProperty(globalThis, 'indexedDB', {
  configurable: true,
  value: indexedDB,
});

type Item = {
  id: number;
  itemUrl: string;
  title: string;
  body: string;
  commentBody: string;
};

const installFakeCaches = () => {
  const entries = new Map<string, string>();
  const cache = {
    match: async (url: string) => {
      const body = entries.get(url);
      return body === undefined ? undefined : new Response(body);
    },
    put: async (url: string, response: Response) => {
      entries.set(url, await response.text());
    },
  };
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { open: async () => cache },
  });
  return entries;
};

const removeFakeCaches = (): void => {
  Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
};

const listResponse = (items: Item[]) =>
  new Response(
    JSON.stringify({
      revision: 4,
      mode: 'delta',
      tabs: {
        prs: {
          document: {},
          order: items.map((item) => String(item.id)),
          upserts: items.map((item) => ({
            id: item.id,
            row: {
              projectItemId: `project-item-${item.id}`,
              itemId: item.id,
              url: item.itemUrl,
              title: item.title,
              updatedAt: '2026-12-27T16:46:26Z',
            },
          })),
        },
      },
      removedTabs: [],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );

const storedLists = (projectCode: string, revision: number, items: Item[]) => ({
  pjcode: projectCode,
  revision,
  tabs: {
    prs: {
      document: { statusOptions: [] },
      hasItems: items.length > 0,
      order: items.map((item) => String(item.id)),
      rows: Object.fromEntries(
        items.map((item) => [
          String(item.id),
          {
            projectItemId: `project-item-${item.id}`,
            itemId: item.id,
            url: item.itemUrl,
            title: item.title,
            updatedAt: '2026-12-26T16:46:26Z',
          },
        ]),
      ),
    },
  },
});

const itemResponse = (item: Item, requestUrl: string) => {
  if (requestUrl.startsWith('/api/itembody?url=')) {
    return new Response(JSON.stringify({ body: item.body }), { status: 200 });
  }
  return new Response(
    JSON.stringify({
      comments: [
        {
          id: item.id,
          author: 'author',
          body: item.commentBody,
          createdAt: '2026-12-27T16:46:26Z',
        },
      ],
    }),
    { status: 200 },
  );
};

describe('handleConsolePush updated item detail copies', () => {
  afterEach(() => {
    removeFakeCaches();
  });

  it('stores the body and comments for every upserted item only', async () => {
    const projectCode = 'push-item-detail-success';
    const updatedItems: Item[] = [
      {
        id: 101,
        itemUrl: 'https://github.com/example/repo/issues/101',
        title: 'Updated item 101',
        body: 'Body 101',
        commentBody: 'Comment 101',
      },
      {
        id: 102,
        itemUrl: 'https://github.com/example/repo/issues/102',
        title: 'Updated item 102',
        body: 'Body 102',
        commentBody: 'Comment 102',
      },
    ];
    const notUpdatedItemUrl = 'https://github.com/example/repo/issues/999';
    await writeStoredConsoleLists(storedLists(projectCode, 3, updatedItems));
    const itemUrlsRequested: string[] = [];
    const fetch = jest.fn(async (input: RequestInfo | URL) => {
      const requestUrl = String(input);
      if (requestUrl.startsWith(`/projects/${projectCode}/lists?since=`)) {
        return listResponse(updatedItems);
      }
      const item = updatedItems.find((candidate) =>
        requestUrl.endsWith(encodeURIComponent(candidate.itemUrl)),
      );
      if (item === undefined)
        throw new Error(`unexpected request: ${requestUrl}`);
      itemUrlsRequested.push(item.itemUrl);
      return itemResponse(item, requestUrl);
    });
    const showNotification = jest.fn(async () => undefined);
    installFakeCaches();

    await handleConsolePush({ indexedDb: indexedDB, fetch, showNotification });

    expect(fetch).toHaveBeenCalledWith(
      `/projects/${projectCode}/lists?since=3`,
      expect.objectContaining({ credentials: 'same-origin' }),
    );
    for (const item of updatedItems) {
      await expect(readLocalItemDetailCopies(item.itemUrl)).resolves.toEqual({
        body: item.body,
        comments: [
          {
            id: item.id,
            author: 'author',
            body: item.commentBody,
            createdAt: '2026-12-27T16:46:26Z',
          },
        ],
      });
    }
    expect(itemUrlsRequested).toEqual(
      expect.arrayContaining(
        updatedItems.flatMap((item) => [item.itemUrl, item.itemUrl]),
      ),
    );
    expect(itemUrlsRequested).not.toContain(notUpdatedItemUrl);
    expect(showNotification).toHaveBeenCalledWith(
      'TDPM console',
      expect.objectContaining({
        tag: CONSOLE_PUSH_NOTIFICATION_TAG,
        silent: true,
      }),
    );
  });

  it('fetches the body and comments only for items changed in a tab the owner acts on', async () => {
    const projectCode = 'push-item-detail-owner-tabs-only';
    const ownerActedItem: Item = {
      id: 301,
      itemUrl: 'https://github.com/example/repo/issues/301',
      title: 'Owner acted item',
      body: 'Body 301',
      commentBody: 'Comment 301',
    };
    const otherTabItem: Item = {
      id: 302,
      itemUrl: 'https://github.com/example/repo/issues/302',
      title: 'Agent queued item',
      body: 'Body 302',
      commentBody: 'Comment 302',
    };
    await writeStoredConsoleLists(storedLists(projectCode, 3, []));
    const itemUrlsRequested: string[] = [];
    const fetch = jest.fn(async (input: RequestInfo | URL) => {
      const requestUrl = String(input);
      if (requestUrl.startsWith(`/projects/${projectCode}/lists?since=`)) {
        return new Response(
          JSON.stringify({
            revision: 4,
            mode: 'delta',
            tabs: {
              prs: {
                document: {},
                order: [String(ownerActedItem.id)],
                upserts: [
                  {
                    id: ownerActedItem.id,
                    row: { url: ownerActedItem.itemUrl },
                  },
                ],
              },
              queued: {
                document: {},
                order: [String(otherTabItem.id)],
                upserts: [
                  {
                    id: otherTabItem.id,
                    row: { url: otherTabItem.itemUrl },
                  },
                ],
              },
            },
            removedTabs: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const item = [ownerActedItem, otherTabItem].find((candidate) =>
        requestUrl.endsWith(encodeURIComponent(candidate.itemUrl)),
      );
      if (item === undefined)
        throw new Error(`unexpected request: ${requestUrl}`);
      itemUrlsRequested.push(item.itemUrl);
      return itemResponse(item, requestUrl);
    });
    const showNotification = jest.fn(async () => undefined);
    installFakeCaches();

    await handleConsolePush({ indexedDb: indexedDB, fetch, showNotification });

    expect(itemUrlsRequested).toContain(ownerActedItem.itemUrl);
    expect(itemUrlsRequested).not.toContain(otherTabItem.itemUrl);
    await expect(
      readLocalItemDetailCopies(otherTabItem.itemUrl),
    ).resolves.toBeNull();
  });

  it('fetches an owner-acted item only when its stored row changed apart from createdAt, or it is new', async () => {
    const projectCode = 'push-item-detail-changed-rows-only';
    const row = (number: number, title: string, createdAt: string) => ({
      projectItemId: `project-item-${number}`,
      itemId: number,
      url: `https://github.com/example/repo/issues/${number}`,
      title,
      createdAt,
      updatedAt: '2026-12-27T16:46:26Z',
    });
    const stored = {
      pjcode: projectCode,
      revision: 3,
      tabs: {
        prs: {
          document: { statusOptions: [] },
          hasItems: true,
          order: ['401', '402'],
          rows: {
            '401': row(401, 'Unchanged', '2026-12-20T00:00:00Z'),
            '402': row(402, 'Old title', '2026-12-21T00:00:00Z'),
          },
        },
      },
    };
    await writeStoredConsoleLists(stored);
    const fetch = jest.fn(async (input: RequestInfo | URL) => {
      const requestUrl = String(input);
      if (requestUrl.startsWith(`/projects/${projectCode}/lists?since=`)) {
        return new Response(
          JSON.stringify({
            revision: 4,
            mode: 'delta',
            tabs: {
              prs: {
                document: {},
                order: ['401', '402', '403'],
                upserts: [
                  // Same content, but the server recreated the createdAt value.
                  {
                    id: '401',
                    row: row(401, 'Unchanged', '2026-12-31T22:48:53.165Z'),
                  },
                  {
                    id: '402',
                    row: row(402, 'New title', '2026-12-21T00:00:00Z'),
                  },
                  {
                    id: '403',
                    row: row(403, 'New item', '2026-12-30T00:00:00Z'),
                  },
                ],
              },
            },
            removedTabs: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const number = Number(
        requestUrl.match(/issues%2F(\d+)/)?.[1] ?? Number.NaN,
      );
      const url = `https://github.com/example/repo/issues/${number}`;
      if (!requestUrl.endsWith(encodeURIComponent(url)))
        throw new Error(`unexpected request: ${requestUrl}`);
      return itemResponse(
        {
          id: number,
          itemUrl: url,
          title: '',
          body: `Body ${number}`,
          commentBody: `Comment ${number}`,
        },
        requestUrl,
      );
    });
    const requestedItemNumbers = new Set<string>();
    const countingFetch = jest.fn(async (input: RequestInfo | URL) => {
      const requestUrl = String(input);
      const match = requestUrl.match(/issues%2F(\d+)/);
      if (match) requestedItemNumbers.add(match[1]);
      return fetch(input);
    });
    installFakeCaches();

    await handleConsolePush({
      indexedDb: indexedDB,
      fetch: countingFetch,
      showNotification: jest.fn(async () => undefined),
    });

    expect([...requestedItemNumbers].sort()).toEqual(['402', '403']);
  });

  it('stores no failed item copy, stores other items, shows the notification, and rejects', async () => {
    const projectCode = 'push-item-detail-failure';
    const items: Item[] = [
      {
        id: 201,
        itemUrl: 'https://github.com/example/repo/issues/201',
        title: 'Successful item',
        body: 'Body 201',
        commentBody: 'Comment 201',
      },
      {
        id: 202,
        itemUrl: 'https://github.com/example/repo/issues/202',
        title: 'Failed item',
        body: 'Body 202',
        commentBody: 'Comment 202',
      },
    ];
    await writeStoredConsoleLists(storedLists(projectCode, 3, items));
    installFakeCaches();
    const fetch = jest.fn(async (input: RequestInfo | URL) => {
      const requestUrl = String(input);
      if (requestUrl.startsWith(`/projects/${projectCode}/lists?since=`)) {
        return listResponse(items);
      }
      const item = items.find((candidate) =>
        requestUrl.endsWith(encodeURIComponent(candidate.itemUrl)),
      );
      if (item === undefined)
        throw new Error(`unexpected request: ${requestUrl}`);
      if (item.id === 202 && requestUrl.startsWith('/api/comments?')) {
        return new Response('failure', { status: 500 });
      }
      return itemResponse(item, requestUrl);
    });
    const showNotification = jest.fn(async () => undefined);

    await expect(
      handleConsolePush({ indexedDb: indexedDB, fetch, showNotification }),
    ).rejects.toThrow();

    await expect(readLocalItemDetailCopies(items[0].itemUrl)).resolves.toEqual(
      expect.objectContaining({ body: items[0].body }),
    );
    await expect(
      readLocalItemDetailCopies(items[1].itemUrl),
    ).resolves.toBeNull();
    expect(showNotification).toHaveBeenCalledWith(
      'TDPM console',
      expect.objectContaining({ tag: CONSOLE_PUSH_NOTIFICATION_TAG }),
    );
  });

  it('fetches no more than four updated items concurrently', async () => {
    const projectCode = 'push-item-detail-concurrency';
    const items = Array.from({ length: 8 }, (_, index) => ({
      id: 301 + index,
      itemUrl: `https://github.com/example/repo/issues/${301 + index}`,
      title: `Updated item ${301 + index}`,
      body: `Body ${301 + index}`,
      commentBody: `Comment ${301 + index}`,
    }));
    await writeStoredConsoleLists(storedLists(projectCode, 3, items));
    installFakeCaches();
    const requestCounts = new Map<string, number>();
    let activeItems = 0;
    let maximumActiveItems = 0;
    const fetch = jest.fn(async (input: RequestInfo | URL) => {
      const requestUrl = String(input);
      if (requestUrl.startsWith(`/projects/${projectCode}/lists?since=`)) {
        return listResponse(items);
      }
      const item = items.find((candidate) =>
        requestUrl.endsWith(encodeURIComponent(candidate.itemUrl)),
      );
      if (item === undefined)
        throw new Error(`unexpected request: ${requestUrl}`);
      const requestCount = requestCounts.get(item.itemUrl) ?? 0;
      if (requestCount === 0) {
        activeItems += 1;
        maximumActiveItems = Math.max(maximumActiveItems, activeItems);
      }
      requestCounts.set(item.itemUrl, requestCount + 1);
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (requestCount === 1) activeItems -= 1;
      return itemResponse(item, requestUrl);
    });

    await handleConsolePush({
      indexedDb: indexedDB,
      fetch,
      showNotification: jest.fn(async () => undefined),
    });

    expect(maximumActiveItems).toBeLessThanOrEqual(4);
    expect(fetch).toHaveBeenCalledTimes(1 + items.length * 2);
  });
});
