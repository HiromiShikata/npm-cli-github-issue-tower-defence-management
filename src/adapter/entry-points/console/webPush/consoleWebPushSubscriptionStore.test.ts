import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { FileSystemConsoleWebPushSubscriptionStore } from './consoleWebPushSubscriptionStore';

describe('FileSystemConsoleWebPushSubscriptionStore', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-push-store-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('treats a missing file as empty and upserts records by endpoint', async () => {
    const store = new FileSystemConsoleWebPushSubscriptionStore(
      path.join(directory, 'subscriptions.json'),
    );
    expect(await store.list()).toEqual([]);

    await store.save({
      endpoint: 'https://push.example/one',
      keys: { p256dh: 'first', auth: 'first' },
      lastSentRevision: 1,
      lastSentAt: null,
    });
    await store.save({
      endpoint: 'https://push.example/one',
      keys: { p256dh: 'second', auth: 'second' },
      lastSentRevision: 2,
      lastSentAt: 100,
    });

    await expect(store.list()).resolves.toEqual([
      {
        endpoint: 'https://push.example/one',
        keys: { p256dh: 'second', auth: 'second' },
        lastSentRevision: 2,
        lastSentAt: 100,
      },
    ]);
  });

  it('deletes only the requested endpoint', async () => {
    const store = new FileSystemConsoleWebPushSubscriptionStore(
      path.join(directory, 'subscriptions.json'),
    );
    const record = (endpoint: string) => ({
      endpoint,
      keys: { p256dh: 'key', auth: 'auth' },
      lastSentRevision: 1,
      lastSentAt: null,
    });
    await store.save(record('https://push.example/one'));
    await store.save(record('https://push.example/two'));

    await store.delete('https://push.example/one');

    await expect(store.list()).resolves.toEqual([
      record('https://push.example/two'),
    ]);
  });

  it('preserves concurrent saves and a concurrent delete', async () => {
    const store = new FileSystemConsoleWebPushSubscriptionStore(
      path.join(directory, 'subscriptions.json'),
    );
    const record = (endpoint: string) => ({
      endpoint,
      keys: { p256dh: 'key', auth: 'auth' },
      lastSentRevision: 1,
      lastSentAt: null,
    });
    await store.save(record('https://push.example/remove'));

    await Promise.all([
      store.save(record('https://push.example/one')),
      store.save(record('https://push.example/two')),
      store.save(record('https://push.example/three')),
      store.delete('https://push.example/remove'),
    ]);

    await expect(store.list()).resolves.toEqual(
      expect.arrayContaining([
        record('https://push.example/one'),
        record('https://push.example/two'),
        record('https://push.example/three'),
      ]),
    );
    await expect(store.list()).resolves.not.toEqual(
      expect.arrayContaining([record('https://push.example/remove')]),
    );
  });
});
