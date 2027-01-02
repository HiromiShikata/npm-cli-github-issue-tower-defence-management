import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { startWebServer, stopWebServer } from './webServer';

const token = 'console-web-push-test-token';

const request = (
  server: http.Server,
  method: string,
  requestPath: string,
  body?: unknown,
): Promise<{ statusCode: number; body: Record<string, unknown> | string }> => {
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server is not listening');
  const payload = body === undefined ? '' : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: `${requestPath}?k=${token}`,
        method,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        response.on('end', () => {
          const rawBody = Buffer.concat(chunks).toString('utf8');
          try {
            const parsed: unknown = JSON.parse(rawBody);
            if (isRecord(parsed)) {
              resolve({ statusCode: response.statusCode ?? 0, body: parsed });
              return;
            }
          } catch {
            resolve({ statusCode: response.statusCode ?? 0, body: rawBody });
            return;
          }
          resolve({ statusCode: response.statusCode ?? 0, body: rawBody });
        });
      },
    );
    request.on('error', reject);
    request.end(payload);
  });
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

describe('console web push HTTP contract', () => {
  let dataDirectory: string;
  let server: http.Server;

  beforeEach(async () => {
    dataDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-web-push-http-'),
    );
    server = await startWebServer({
      accessToken: token,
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
      dashboardProjectNames: [],
      issueRepository: mock<IssueRepository>(),
      resolveProject: async () => null,
      isPjcodeConfigured: () => false,
      port: 0,
    });
  });

  afterEach(async () => {
    await stopWebServer(server);
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });

  it.each([
    {},
    {
      endpoint: 'http://push.example/subscription',
      keys: { p256dh: 'key', auth: 'auth' },
    },
    {
      endpoint: 'https://fcm.googleapis.com/fcm/send/subscription',
      keys: { p256dh: 'key' },
    },
  ])('rejects an invalid subscription with HTTP 400', async (body) => {
    await expect(
      request(server, 'PUT', '/api/web-push-subscriptions', body),
    ).resolves.toEqual(expect.objectContaining({ statusCode: 400 }));
  });

  it('stores a valid subscription idempotently', async () => {
    const body = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/subscription',
      keys: { p256dh: 'key', auth: 'auth' },
      expirationTime: 123,
    };
    await expect(
      request(server, 'PUT', '/api/web-push-subscriptions', body),
    ).resolves.toEqual(
      expect.objectContaining({ statusCode: 200, body: { ok: true } }),
    );
    await expect(
      request(server, 'PUT', '/api/web-push-subscriptions', body),
    ).resolves.toEqual(
      expect.objectContaining({ statusCode: 200, body: { ok: true } }),
    );
  });

  it('rejects a subscription body larger than 16384 bytes with HTTP 413', async () => {
    const body = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/large-subscription',
      keys: { p256dh: 'x'.repeat(16385), auth: 'auth' },
    };

    await expect(
      request(server, 'PUT', '/api/web-push-subscriptions', body),
    ).resolves.toEqual(expect.objectContaining({ statusCode: 413 }));
    expect(
      fs.existsSync(
        path.join(dataDirectory, 'console-web-push', 'subscriptions.json'),
      ),
    ).toBe(false);
  });

  it('returns the VAPID public key from the enabled projects endpoint', async () => {
    const response = await request(server, 'GET', '/api/projects');

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual(
      expect.objectContaining({ webPushVapidPublicKey: 'fake-public-key' }),
    );
  });

  it('keeps the projects response and subscription route unchanged when disabled', async () => {
    const disabledServer = await startWebServer({
      accessToken: token,
      repositoryNameWithOwner: 'test-owner/test-repo',
      uiDistDir: path.join(dataDirectory, 'ui-dist-disabled'),
      consoleDataOutputDir: dataDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository: mock<IssueRepository>(),
      resolveProject: async () => null,
      isPjcodeConfigured: () => false,
      port: 0,
    });

    try {
      const projects = await request(disabledServer, 'GET', '/api/projects');
      expect(projects.statusCode).toBe(200);
      expect(projects.body).not.toHaveProperty('webPushVapidPublicKey');

      const subscription = await request(
        disabledServer,
        'PUT',
        '/api/web-push-subscriptions',
        {
          endpoint: 'https://fcm.googleapis.com/fcm/send/subscription',
          keys: { p256dh: 'key', auth: 'auth' },
        },
      );
      expect(subscription.statusCode).toBe(404);
      expect(subscription.body).toBe('Not Found');
    } finally {
      await stopWebServer(disabledServer);
    }
  });
});
