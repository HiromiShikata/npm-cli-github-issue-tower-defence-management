import { renderHook, waitFor } from '@testing-library/react';
import { openConsoleSyncDatabase } from '../lib/consoleSyncDatabase';
import { useConsoleTabData } from './useConsoleTabData';

const cachedProjectPayload = {
  pjcode: 'acme',
  generatedAt: '2026-01-01T00:00:00.000Z',
  statusOptions: [],
  storyColors: {},
  items: [{ itemId: 'cached', projectItemId: 'cached' }],
};

const clearDeviceStore = async (): Promise<void> => {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase('tdpm-console-sync');
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
};

const installDeviceStore = async (): Promise<void> => {
  await clearDeviceStore();
  const database = await openConsoleSyncDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('lists', 'readwrite');
    transaction.objectStore('lists').put({
      pjcode: 'acme',
      tab: 'prs',
      itemId: 'cached',
      projectItemId: 'cached',
      row: cachedProjectPayload.items[0],
    });
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
  database.close();
};

describe('production console list path', () => {
  beforeEach(async () => {
    await installDeviceStore();
  });

  afterEach(async () => {
    await clearDeviceStore();
  });

  it('renders device-stored lists before the pending network request resolves', async () => {
    global.fetch = jest.fn(
      () => new Promise<Response>(() => undefined),
    ) as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() =>
      expect(result.current.snapshots.prs?.items).toEqual([
        expect.objectContaining({ itemId: 'cached' }),
      ]),
    );
    expect(global.fetch).toHaveBeenCalled();
  });

  it('keeps device-stored lists visible after the network rejects and loading ends', async () => {
    global.fetch = jest
      .fn()
      .mockRejectedValue(new Error('offline')) as unknown as typeof fetch;
    const { result } = renderHook(() => useConsoleTabData('acme'));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.snapshots.prs?.items).toEqual([
      expect.objectContaining({ itemId: 'cached' }),
    ]);
    expect(result.current.error).toBeNull();
  });
});
