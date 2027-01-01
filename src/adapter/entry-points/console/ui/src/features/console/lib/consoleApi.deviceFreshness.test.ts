import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import type { ConsoleComment } from '../logic/types';
import {
  createConsoleApiClient,
  createConsoleLocalCopyReaders,
  readLocalItemBodyCopy,
  storeLocalItemDetailCopies,
} from './consoleApi';
import {
  readStoredConsoleDetail,
  writeConsoleDetails,
} from './consoleDeviceStore';
import { consoleStoredPayloadKey } from './consoleStoredItemDetail';

class StoredResponse {
  readonly ok = true;
  readonly status = 200;
  readonly headers: Headers;
  private readonly payload: string;

  constructor(payload: string, init?: ResponseInit) {
    this.payload = payload;
    this.headers = new Headers(init?.headers);
  }

  async json(): Promise<unknown> {
    return JSON.parse(this.payload);
  }
}

const itemUrl = 'https://github.com/example/repository/issues/1';
const oldComment: ConsoleComment = {
  id: 1,
  author: 'octocat',
  body: 'old comment',
  createdAt: '2027-01-01T00:00:00.000Z',
};
const newComment: ConsoleComment = { ...oldComment, body: 'new comment' };
const T0 = Date.parse('2027-01-01T00:00:00.000Z');
const T1 = Date.parse('2027-01-01T00:00:01.000Z');
const T2 = Date.parse('2027-01-01T00:00:02.000Z');

const installFakeCaches = (): void => {
  const entries = new Map<string, { payload: string; headers: Headers }>();
  const cache = {
    match: async (url: string) => {
      const entry = entries.get(url);
      return entry === undefined
        ? undefined
        : new StoredResponse(entry.payload, { headers: entry.headers });
    },
    put: async (url: string, response: StoredResponse) => {
      entries.set(url, {
        payload: JSON.stringify(await response.json()),
        headers: new Headers(response.headers),
      });
    },
  };
  Object.defineProperty(globalThis, 'caches', {
    value: { open: async () => cache },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Response', {
    value: StoredResponse,
    configurable: true,
    writable: true,
  });
};

const removeFakeCaches = (): void => {
  Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
};

const payloads = (body: string, comments: ConsoleComment[]) => ({
  [consoleStoredPayloadKey('/api/itembody', itemUrl)]: { body },
  [consoleStoredPayloadKey('/api/comments', itemUrl)]: { comments },
});

const writeNewerDeviceCopy = async (pjcode: string): Promise<void> => {
  await writeConsoleDetails(pjcode, [
    {
      projectItemId: 'PVTI_1',
      revision: 2,
      detail: {
        sourceUpdatedAt: new Date(T1).toISOString(),
        payloads: payloads('new body', [newComment]),
      },
    },
  ]);
  await expect(
    readStoredConsoleDetail(pjcode, 'PVTI_1'),
  ).resolves.toMatchObject({
    revision: 2,
  });
};

describe('console detail local-copy freshness', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    installFakeCaches();
    jest.spyOn(Date, 'now').mockReturnValue(T0);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    removeFakeCaches();
    jest.restoreAllMocks();
  });

  it('keeps synchronized comments newer when the old prefetch response arrives without an existing cache entry', async () => {
    let resolveResponse: (response: StoredResponse) => void = () => undefined;
    const pendingResponse = new Promise<StoredResponse>((resolve) => {
      resolveResponse = resolve;
    });
    globalThis.fetch = jest.fn(
      async () => pendingResponse,
    ) as unknown as typeof fetch;
    const client = createConsoleApiClient();

    const prefetch = client.fetchComments(itemUrl);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await writeNewerDeviceCopy('comments-no-cache');
    resolveResponse(
      new StoredResponse(JSON.stringify({ comments: [oldComment] })),
    );
    await expect(prefetch).resolves.toEqual([oldComment]);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const localReaders = createConsoleLocalCopyReaders();
    await expect(localReaders.readComments(itemUrl)).resolves.toEqual([
      newComment,
    ]);
    globalThis.fetch = jest.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    await expect(client.fetchComments(itemUrl)).resolves.toEqual([newComment]);
  });

  it('keeps synchronized body newer when the old prefetch response arrives without an existing cache entry', async () => {
    let resolveResponse: (response: StoredResponse) => void = () => undefined;
    const pendingResponse = new Promise<StoredResponse>((resolve) => {
      resolveResponse = resolve;
    });
    globalThis.fetch = jest.fn(
      async () => pendingResponse,
    ) as unknown as typeof fetch;
    const client = createConsoleApiClient();

    const prefetch = client.fetchItemBody(itemUrl);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await writeNewerDeviceCopy('body-no-cache');
    resolveResponse(new StoredResponse(JSON.stringify({ body: 'old body' })));
    await expect(prefetch).resolves.toBe('old body');
    await new Promise((resolve) => setTimeout(resolve, 0));

    await expect(
      createConsoleLocalCopyReaders().readItemBody(itemUrl),
    ).resolves.toBe('new body');
    await expect(readLocalItemBodyCopy(itemUrl)).resolves.toBe('new body');
  });

  it('does not replace an existing synchronized copy with an older response and lets a later network response win', async () => {
    await storeLocalItemDetailCopies(itemUrl, 'old body', [oldComment], T0);
    await writeNewerDeviceCopy('existing-cache');
    await storeLocalItemDetailCopies(itemUrl, 'old body', [oldComment], T0);
    await expect(
      createConsoleLocalCopyReaders().readComments(itemUrl),
    ).resolves.toEqual([newComment]);

    const client = createConsoleApiClient();
    globalThis.fetch = jest.fn(
      async () =>
        new StoredResponse(
          JSON.stringify({
            comments: [{ ...newComment, body: 'network comment' }],
          }),
        ),
    ) as unknown as typeof fetch;
    jest.spyOn(Date, 'now').mockReturnValue(T2);
    await expect(client.fetchComments(itemUrl)).resolves.toEqual([
      { ...newComment, body: 'network comment' },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(
      createConsoleLocalCopyReaders().readComments(itemUrl),
    ).resolves.toEqual([{ ...newComment, body: 'network comment' }]);
  });
});
