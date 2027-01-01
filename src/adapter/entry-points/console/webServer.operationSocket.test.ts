import fs from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { WebSocket } from 'ws';
import {
  CONSOLE_E2E_TOKEN,
  startConsoleE2eHarness,
} from './ui/e2e/consoleTestHarness';

const authCookie = `pv_token=${CONSOLE_E2E_TOKEN}`;

const isSocketReply = (
  value: unknown,
): value is { statusCode: number; payload: unknown } =>
  typeof value === 'object' &&
  value !== null &&
  'statusCode' in value &&
  typeof value.statusCode === 'number' &&
  'payload' in value;

describe('operation WebSocket endpoint', () => {
  const originalReadFileSync = fs.readFileSync;
  beforeEach(() => {
    jest
      .spyOn(fs, 'readFileSync')
      .mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
        const [file] = args;
        if (
          typeof file === 'string' &&
          /ui-dist\/(mermaid-frame\.html|assets\/mermaid-frame\.js)$/.test(
            file,
          ) &&
          !fs.existsSync(file)
        )
          return Buffer.alloc(0);
        return originalReadFileSync(...args);
      });
  });
  afterEach(() => jest.restoreAllMocks());
  it.each([false, true])(
    'upgrades the operation WebSocket at the console origin (https: %s)',
    async (https) => {
      const harness = await startConsoleE2eHarness({ https });
      const base = new URL(harness.appRootUrl);
      const socketUrl = `${https ? 'wss' : 'ws'}://${base.host}/api/operations/ws`;
      try {
        const status = await new Promise<number>((resolve, reject) => {
          const socket = new WebSocket(socketUrl, {
            ca: harness.certificatePem ?? undefined,
            headers: { Cookie: authCookie, Origin: base.origin },
          });
          socket.on('open', () => {
            socket.close();
            resolve(101);
          });
          socket.on('unexpected-response', (_request, response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          });
          socket.on('error', reject);
        });
        expect(status).toBe(101);
      } finally {
        await harness.stop();
      }
    },
  );

  it('logs a received receipt for a WebSocket operation', async () => {
    const harness = await startConsoleE2eHarness();
    const base = new URL(harness.appRootUrl);
    const log = jest.spyOn(console, 'log');
    const socket = new WebSocket(`ws://${base.host}/api/operations/ws`, {
      headers: { Cookie: authCookie, Origin: base.origin },
    });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.on('open', () =>
          socket.send(
            JSON.stringify({
              apiPath: '/api/triage',
              body: { actionId: 'receipt-socket-action' },
            }),
          ),
        );
        socket.on('message', () => resolve());
        socket.on('error', reject);
      });
      const receipt = log.mock.calls
        .map((call) => String(call[0]))
        .find(
          (line) =>
            line.startsWith('[console-action-receipt] ') &&
            line.includes('receipt-socket-action'),
        );
      expect(receipt).toEqual(
        expect.stringMatching(
          /^\[console-action-receipt\] \{"receivedAt":"[^"]+","actionId":"receipt-socket-action","route":"\/api\/triage","outcome":"received","statusCode":null,"durationMs":null\}$/,
        ),
      );
    } finally {
      socket.close();
      await harness.stop();
    }
  });

  it('enforces upgrade authentication and same-origin and matches POST validation', async () => {
    const harness = await startConsoleE2eHarness({ https: true });
    const base = new URL(harness.appRootUrl);
    const socketUrl = `wss://${base.host}/api/operations/ws`;
    const upgradeStatus = (headers: Record<string, string>): Promise<number> =>
      new Promise((resolve, reject) => {
        const socket = new WebSocket(socketUrl, {
          ca: harness.certificatePem ?? undefined,
          headers,
        });
        socket.on('unexpected-response', (_request, response) => {
          resolve(response.statusCode ?? 0);
          response.resume();
        });
        socket.on('open', () => {
          socket.close();
          resolve(101);
        });
        socket.on('error', reject);
      });
    const postInvalid = (): Promise<{ statusCode: number; payload: unknown }> =>
      new Promise((resolve, reject) => {
        const body = JSON.stringify({});
        const request = httpsRequest(
          {
            hostname: base.hostname,
            port: base.port,
            path: '/api/triage',
            method: 'POST',
            ca: harness.certificatePem ?? undefined,
            headers: {
              Cookie: authCookie,
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body),
            },
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('end', () =>
              resolve({
                statusCode: response.statusCode ?? 0,
                payload: JSON.parse(Buffer.concat(chunks).toString()),
              }),
            );
          },
        );
        request.on('error', reject);
        request.end(body);
      });
    const socketInvalid = (): Promise<{
      statusCode: number;
      payload: unknown;
    }> =>
      new Promise((resolve, reject) => {
        const socket = new WebSocket(socketUrl, {
          ca: harness.certificatePem ?? undefined,
          headers: { Cookie: authCookie, Origin: base.origin },
        });
        socket.on('open', () =>
          socket.send(JSON.stringify({ apiPath: '/api/triage', body: {} })),
        );
        socket.on('message', (data) => {
          const reply: unknown = JSON.parse(data.toString());
          if (!isSocketReply(reply)) {
            reject(new Error('Invalid WebSocket reply'));
            return;
          }
          resolve(reply);
        });
        socket.on('error', reject);
      });
    try {
      expect(await upgradeStatus({})).toBe(401);
      expect(
        await upgradeStatus({
          Cookie: authCookie,
          Origin: 'https://other.example',
        }),
      ).toBe(403);
      expect(await socketInvalid()).toEqual(await postInvalid());
    } finally {
      await harness.stop();
    }
  });
});
