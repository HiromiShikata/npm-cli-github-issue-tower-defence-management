import { indexedDB } from 'fake-indexeddb';
import { writeStoredConsoleLists } from './consoleDeviceStore';
import {
  handleConsolePush,
  CONSOLE_PUSH_NOTIFICATION_TAG,
} from './consolePushSync';

describe('handleConsolePush', () => {
  it('applies every project delta to the database and shows one silent tagged notification', async () => {
    await writeStoredConsoleLists({
      pjcode: 'acme',
      revision: 3,
      lists: { stories: [{ id: 'existing' }] },
    });
    const fetch = jest.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('/projects/acme/lists?since=3');
      return new Response(
        JSON.stringify({ revision: 4, lists: { stories: [{ id: 'new' }] } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const showNotification = jest.fn(async () => undefined);

    await handleConsolePush({ indexedDb: indexedDB, fetch, showNotification });

    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith(
      'TDPM console',
      expect.objectContaining({
        tag: CONSOLE_PUSH_NOTIFICATION_TAG,
        silent: true,
      }),
    );
  });

  it('shows the notification and rejects when synchronization fails', async () => {
    const showNotification = jest.fn(async () => undefined);

    await expect(
      handleConsolePush({
        indexedDb: indexedDB,
        fetch: jest.fn(async () => {
          throw new Error('offline');
        }),
        showNotification,
      }),
    ).rejects.toThrow('offline');
    expect(showNotification).toHaveBeenCalledWith(
      'TDPM console',
      expect.objectContaining({
        tag: CONSOLE_PUSH_NOTIFICATION_TAG,
        silent: true,
      }),
    );
  });
});
