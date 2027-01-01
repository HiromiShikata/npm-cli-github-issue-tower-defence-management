import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { createConsoleLocalCopyReaders } from './consoleApi';
import {
  deleteConsoleDetails,
  writeConsoleDetails,
} from './consoleDeviceStore';
import { readStoredConsolePayload } from './consoleStoredDetailLookup';
import { consoleStoredPayloadKey } from './consoleStoredItemDetail';

const ITEM_URL = 'https://github.com/example/repository/issues/1';
const PAYLOAD_KEY = consoleStoredPayloadKey('/api/itembody', ITEM_URL);
const SECOND_PAYLOAD_KEY = consoleStoredPayloadKey('/api/comments', ITEM_URL);
const T0 = '2027-01-01T00:00:00.000Z';
const T1 = '2027-01-01T00:00:01.000Z';
const T2 = '2027-01-01T00:00:02.000Z';

class StoredResponse {
  readonly headers = new Headers();

  constructor(private readonly body: string) {}

  async json(): Promise<unknown> {
    return JSON.parse(this.body);
  }
}

describe('readStoredConsolePayload', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });

  it('does not rescan the store after a payload has been read', async () => {
    await writeConsoleDetails('project', [
      {
        projectItemId: 'item',
        revision: 1,
        detail: {
          sourceUpdatedAt: T0,
          payloads: { [PAYLOAD_KEY]: { body: 'stored body' } },
        },
      },
    ]);
    const getAll = jest.spyOn(IDBObjectStore.prototype, 'getAll');

    await expect(readStoredConsolePayload(PAYLOAD_KEY)).resolves.toEqual({
      payload: { body: 'stored body' },
      asOf: Date.parse(T0),
    });
    getAll.mockClear();

    await expect(readStoredConsolePayload(PAYLOAD_KEY)).resolves.toEqual({
      payload: { body: 'stored body' },
      asOf: Date.parse(T0),
    });
    expect(getAll).not.toHaveBeenCalled();
  });

  it('shares one store scan across concurrent first reads', async () => {
    await writeConsoleDetails('project', [
      {
        projectItemId: 'item',
        revision: 1,
        detail: {
          sourceUpdatedAt: T0,
          payloads: {
            [PAYLOAD_KEY]: { body: 'stored body' },
            [SECOND_PAYLOAD_KEY]: { comments: [] },
          },
        },
      },
    ]);
    const getAll = jest.spyOn(IDBObjectStore.prototype, 'getAll');

    await expect(
      Promise.all([
        readStoredConsolePayload(PAYLOAD_KEY),
        readStoredConsolePayload(SECOND_PAYLOAD_KEY),
      ]),
    ).resolves.toEqual([
      { payload: { body: 'stored body' }, asOf: Date.parse(T0) },
      { payload: { comments: [] }, asOf: Date.parse(T0) },
    ]);
    expect(getAll).toHaveBeenCalledTimes(1);
  });

  it('refreshes, discovers, deletes, and selects stored payload records by freshness', async () => {
    await writeConsoleDetails('project', [
      {
        projectItemId: 'item',
        revision: 1,
        detail: {
          sourceUpdatedAt: T0,
          payloads: { [PAYLOAD_KEY]: { body: 'old body' } },
        },
      },
    ]);
    await expect(readStoredConsolePayload(PAYLOAD_KEY)).resolves.toEqual({
      payload: { body: 'old body' },
      asOf: Date.parse(T0),
    });

    await writeConsoleDetails('project', [
      {
        projectItemId: 'item',
        revision: 2,
        detail: {
          sourceUpdatedAt: T1,
          payloads: {
            [PAYLOAD_KEY]: { body: 'new body' },
            [SECOND_PAYLOAD_KEY]: { comments: ['new comment'] },
          },
        },
      },
    ]);
    await expect(readStoredConsolePayload(PAYLOAD_KEY)).resolves.toEqual({
      payload: { body: 'new body' },
      asOf: Date.parse(T1),
    });
    await expect(readStoredConsolePayload(SECOND_PAYLOAD_KEY)).resolves.toEqual(
      {
        payload: { comments: ['new comment'] },
        asOf: Date.parse(T1),
      },
    );

    await deleteConsoleDetails('project', ['item']);
    await expect(
      readStoredConsolePayload(PAYLOAD_KEY),
    ).resolves.toBeUndefined();

    await writeConsoleDetails('older', [
      {
        projectItemId: 'item',
        revision: 1,
        detail: {
          sourceUpdatedAt: T1,
          payloads: { [PAYLOAD_KEY]: { body: 'older body' } },
        },
      },
    ]);
    await writeConsoleDetails('newer', [
      {
        projectItemId: 'item',
        revision: 1,
        detail: {
          sourceUpdatedAt: T2,
          payloads: { [PAYLOAD_KEY]: { body: 'newer body' } },
        },
      },
    ]);
    await expect(readStoredConsolePayload(PAYLOAD_KEY)).resolves.toEqual({
      payload: { body: 'newer body' },
      asOf: Date.parse(T2),
    });
  });

  it('returns a Cache API copy when the IndexedDB read rejects', async () => {
    const cache = {
      match: async (url: string) =>
        url === PAYLOAD_KEY
          ? new StoredResponse(JSON.stringify({ body: 'cache body' }))
          : undefined,
    };
    Object.defineProperty(globalThis, 'caches', {
      value: { open: async () => cache },
      configurable: true,
      writable: true,
    });
    jest.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(() => {
      throw new Error('IndexedDB unavailable');
    });

    await expect(
      createConsoleLocalCopyReaders().readItemBody(ITEM_URL),
    ).resolves.toBe('cache body');
    Reflect.deleteProperty(globalThis as Record<string, unknown>, 'caches');
  });
});
