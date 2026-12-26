import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { startWebServer, stopWebServer } from './webServer';

jest.mock(
  'web-push',
  () => ({
    setVapidDetails: jest.fn(),
    sendNotification: jest.fn().mockResolvedValue(undefined),
  }),
  { virtual: true },
);

const webPush = jest.mocked(jest.requireMock<typeof import('web-push')>('web-push'));

describe('console web push polling', () => {
  it('sends the current list revision to a stored subscription after a list change', async () => {
    jest.useFakeTimers();
    const dataDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-push-polling-'),
    );
    const subscriptionDirectory = path.join(
      dataDirectory,
      'console-web-push',
    );
    fs.mkdirSync(subscriptionDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(subscriptionDirectory, 'subscriptions.json'),
      JSON.stringify([
        {
          endpoint: 'https://push.example/subscription',
          keys: { p256dh: 'key', auth: 'auth' },
          lastSentRevision: 0,
          lastSentAt: null,
        },
      ]),
    );
    const server = await startWebServer({
      accessToken: 'console-token',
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
      expect(webPush.sendNotification).toHaveBeenCalledWith(
        expect.objectContaining({ endpoint: 'https://push.example/subscription' }),
        '1',
        expect.anything(),
      );
    } finally {
      await stopWebServer(server);
      fs.rmSync(dataDirectory, { recursive: true, force: true });
      jest.useRealTimers();
    }
  });
});
