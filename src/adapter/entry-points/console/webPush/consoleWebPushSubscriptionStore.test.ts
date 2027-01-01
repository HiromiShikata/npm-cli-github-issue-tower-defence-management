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
      endpoint: 'https://fcm.googleapis.com/fcm/send/one',
      keys: { p256dh: 'first', auth: 'first' },
      lastSentOwnerActedFingerprint: 'owner-1',
      lastSentOtherFingerprint: 'other-1',
      lastSentAt: null,
    });
    await store.save({
      endpoint: 'https://fcm.googleapis.com/fcm/send/one',
      keys: { p256dh: 'second', auth: 'second' },
      lastSentOwnerActedFingerprint: 'owner-2',
      lastSentOtherFingerprint: 'other-2',
      lastSentAt: 100,
    });

    await expect(store.list()).resolves.toEqual([
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/one',
        keys: { p256dh: 'second', auth: 'second' },
        lastSentOwnerActedFingerprint: 'owner-2',
        lastSentOtherFingerprint: 'other-2',
        lastSentAt: 100,
      },
    ]);
  });

  it('reads a file written by the previous version without failing or dropping its records', async () => {
    const filePath = path.join(directory, 'subscriptions.json');
    fs.writeFileSync(
      filePath,
      JSON.stringify([
        {
          endpoint: 'https://fcm.googleapis.com/fcm/send/legacy',
          keys: { p256dh: 'legacy-p256dh', auth: 'legacy-auth' },
          lastSentRevision: 7,
          lastSentAt: 500,
        },
        {
          endpoint: 'https://fcm.googleapis.com/fcm/send/current',
          keys: { p256dh: 'key', auth: 'auth' },
          lastSentOwnerActedFingerprint: 'owner-1',
          lastSentOtherFingerprint: 'other-1',
          lastSentAt: null,
        },
      ]),
    );
    const store = new FileSystemConsoleWebPushSubscriptionStore(filePath);

    await expect(store.list()).resolves.toEqual([
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/legacy',
        keys: { p256dh: 'legacy-p256dh', auth: 'legacy-auth' },
        lastSentOwnerActedFingerprint: null,
        lastSentOtherFingerprint: null,
        lastSentAt: 500,
      },
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/current',
        keys: { p256dh: 'key', auth: 'auth' },
        lastSentOwnerActedFingerprint: 'owner-1',
        lastSentOtherFingerprint: 'other-1',
        lastSentAt: null,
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
      lastSentOwnerActedFingerprint: 'owner-1',
      lastSentOtherFingerprint: 'other-1',
      lastSentAt: null,
    });
    await store.save(record('https://fcm.googleapis.com/fcm/send/one'));
    await store.save(record('https://fcm.googleapis.com/fcm/send/two'));

    await store.delete('https://fcm.googleapis.com/fcm/send/one');

    await expect(store.list()).resolves.toEqual([
      record('https://fcm.googleapis.com/fcm/send/two'),
    ]);
  });

  it('preserves concurrent saves and a concurrent delete', async () => {
    const store = new FileSystemConsoleWebPushSubscriptionStore(
      path.join(directory, 'subscriptions.json'),
    );
    const record = (endpoint: string) => ({
      endpoint,
      keys: { p256dh: 'key', auth: 'auth' },
      lastSentOwnerActedFingerprint: 'owner-1',
      lastSentOtherFingerprint: 'other-1',
      lastSentAt: null,
    });
    await store.save(record('https://fcm.googleapis.com/fcm/send/remove'));

    await Promise.all([
      store.save(record('https://fcm.googleapis.com/fcm/send/one')),
      store.save(record('https://fcm.googleapis.com/fcm/send/two')),
      store.save(record('https://fcm.googleapis.com/fcm/send/three')),
      store.delete('https://fcm.googleapis.com/fcm/send/remove'),
    ]);

    await expect(store.list()).resolves.toEqual(
      expect.arrayContaining([
        record('https://fcm.googleapis.com/fcm/send/one'),
        record('https://fcm.googleapis.com/fcm/send/two'),
        record('https://fcm.googleapis.com/fcm/send/three'),
      ]),
    );
    await expect(store.list()).resolves.not.toEqual(
      expect.arrayContaining([
        record('https://fcm.googleapis.com/fcm/send/remove'),
      ]),
    );
  });
});
