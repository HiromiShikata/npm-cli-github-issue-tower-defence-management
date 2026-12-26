import { indexedDB } from 'fake-indexeddb';
import {
  readStoredConsoleLists,
  writeStoredConsoleLists,
} from './consoleDeviceStore';
import {
  handleConsolePush,
  CONSOLE_PUSH_NOTIFICATION_TAG,
} from './consolePushSync';

describe('handleConsolePush', () => {
  it('applies every project delta to the database and shows one silent tagged notification', async () => {
    const projectCode = 'push-success-project';
    await writeStoredConsoleLists({
      pjcode: projectCode,
      revision: 3,
      tabs: {},
    });
    const fetch = jest.fn(async () => {
      return new Response(
        JSON.stringify({
          revision: 4,
          mode: 'full',
          tabs: {},
          removedTabs: [],
        }),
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
    await writeStoredConsoleLists({
      pjcode: 'push-single-failure',
      revision: 3,
      tabs: {},
    });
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

  it('continues syncing later projects and reports failure without claiming success', async () => {
    const firstProjectCode = 'push-failure-first';
    const secondProjectCode = 'push-failure-second';
    await writeStoredConsoleLists({
      pjcode: firstProjectCode,
      revision: 3,
      tabs: {},
    });
    await writeStoredConsoleLists({
      pjcode: secondProjectCode,
      revision: 7,
      tabs: {},
    });
    const fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes(firstProjectCode)) throw new Error('offline');
      return new Response(
        JSON.stringify({
          revision: 8,
          mode: 'full',
          tabs: {},
          removedTabs: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const showNotification = jest.fn(async () => undefined);

    await expect(
      handleConsolePush({ indexedDb: indexedDB, fetch, showNotification }),
    ).rejects.toThrow('offline');

    await expect(
      readStoredConsoleLists(secondProjectCode, undefined, indexedDB),
    ).resolves.toEqual(expect.objectContaining({ revision: 8 }));
    expect(fetch).toHaveBeenCalledWith(
      `/projects/${secondProjectCode}/lists?since=7`,
      expect.objectContaining({ credentials: 'same-origin' }),
    );
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith(
      'TDPM console',
      expect.objectContaining({
        tag: CONSOLE_PUSH_NOTIFICATION_TAG,
        silent: true,
        body: expect.not.stringContaining('updated'),
      }),
    );
  });
});
