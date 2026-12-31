import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { startWebServer, stopWebServer } from './webServer';
import { startConsoleWebPushPolling } from './webPush/consoleWebPushPolling';

jest.mock(
  'web-push',
  () => ({
    setVapidDetails: jest.fn(),
    sendNotification: jest.fn().mockResolvedValue(undefined),
  }),
  { virtual: true },
);

const webPush = jest.mocked(
  jest.requireMock<typeof import('web-push')>('web-push'),
);

describe('console web push polling', () => {
  it('reports a revision read failure without sending a push', async () => {
    jest.useFakeTimers();
    const readError = new Error('revision read failed');
    const record = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/subscription',
      keys: { p256dh: 'key', auth: 'auth' },
      lastSentOwnerActedFingerprint: null,
      lastSentOtherFingerprint: null,
      lastSentAt: null,
    };
    const store = {
      list: jest.fn().mockResolvedValue([record]),
      save: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    const onError = jest.fn();
    webPush.sendNotification.mockClear();
    const timer = startConsoleWebPushPolling({
      options: {
        vapidPublicKey: 'fake-public-key',
        vapidPrivateKey: 'fake-private-key',
        vapidSubject: 'mailto:test@example.com',
      },
      store,
      dataDirectory: 'data',
      projectCodes: ['acme'],
      readLists: () => {
        throw readError;
      },
      now: () => 1_000,
      onError,
    });

    try {
      await jest.advanceTimersByTimeAsync(5_000);

      expect(onError).toHaveBeenCalledWith(readError);
      expect(webPush.sendNotification).not.toHaveBeenCalled();
      expect(store.save).not.toHaveBeenCalled();
    } finally {
      clearInterval(timer);
      jest.useRealTimers();
    }
  });

  it('sends the owner-acted content fingerprint to a stored subscription after a list change', async () => {
    jest.useFakeTimers();
    webPush.sendNotification.mockClear();
    const dataDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-push-polling-'),
    );
    const subscriptionDirectory = path.join(dataDirectory, 'console-web-push');
    fs.mkdirSync(subscriptionDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(subscriptionDirectory, 'subscriptions.json'),
      JSON.stringify([
        {
          endpoint: 'https://fcm.googleapis.com/fcm/send/subscription',
          keys: { p256dh: 'key', auth: 'auth' },
          lastSentOwnerActedFingerprint: null,
          lastSentOtherFingerprint: null,
          lastSentAt: null,
        },
      ]),
    );
    for (const tab of [
      'todo-by-human',
      'workflow-blocker',
      'prs',
      'failed-preparation',
      'queued',
      'stories',
    ]) {
      const listPath = path.join(dataDirectory, 'acme', tab, 'list.json');
      fs.mkdirSync(path.dirname(listPath), { recursive: true });
      fs.writeFileSync(listPath, JSON.stringify({ items: [] }));
      const future = new Date(Date.now() + 2_000);
      fs.utimesSync(listPath, future, future);
    }
    const server = await startWebServer({
      accessToken: 'console-token',
      repositoryNameWithOwner: 'test-owner/test-repo',
      consoleWebPush: {
        vapidPublicKey: 'fake-public-key',
        vapidPrivateKey: 'fake-private-key',
        vapidSubject: 'mailto:test@example.com',
      },
      uiDistDir: path.join(dataDirectory, 'ui-dist'),
      consoleDataOutputDir: dataDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['acme'],
      issueRepository: mock<IssueRepository>(),
      resolveProject: async () => null,
      isPjcodeConfigured: () => false,
      port: 0,
    });

    try {
      await jest.advanceTimersByTimeAsync(5000);
      await jest.runOnlyPendingTimersAsync();
      const realTimers =
        jest.requireActual<typeof import('node:timers')>('node:timers');
      for (
        let attempt = 0;
        attempt < 500 && webPush.sendNotification.mock.calls.length === 0;
        attempt++
      ) {
        await new Promise<void>((resolve) => {
          realTimers.setTimeout(resolve, 10);
        });
      }
      expect(webPush.sendNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          endpoint: 'https://fcm.googleapis.com/fcm/send/subscription',
        }),
        expect.stringMatching(/^[0-9a-f]{64}$/),
        expect.anything(),
      );
    } finally {
      await stopWebServer(server);
      fs.rmSync(dataDirectory, { recursive: true, force: true });
      jest.useRealTimers();
    }
  });
});
