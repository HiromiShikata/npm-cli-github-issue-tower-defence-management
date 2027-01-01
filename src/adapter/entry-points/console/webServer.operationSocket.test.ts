import { request as httpsRequest } from 'node:https';
import type { ClientRequest, IncomingMessage } from 'node:http';

const WebSocket = require('ws') as new (url: string, options: { rejectUnauthorized: boolean; headers: Record<string, string> }) => { on(event: 'unexpected-response', listener: (request: ClientRequest, response: IncomingMessage) => void): void; on(event: 'open', listener: () => void): void; on(event: 'message', listener: (data: Buffer) => void): void; on(event: 'error', listener: (error: Error) => void): void; close(): void; send(data: string): void };
import { CONSOLE_E2E_TOKEN, startConsoleE2eHarness } from './ui/e2e/consoleTestHarness';

const authCookie = `pv_token=${CONSOLE_E2E_TOKEN}`;

describe('operation WebSocket endpoint', () => {
  it('enforces upgrade authentication and same-origin and matches POST validation', async () => {
    const harness = await startConsoleE2eHarness({ https: true });
    const base = new URL(harness.appRootUrl);
    const socketUrl = `wss://${base.host}/api/operations/ws`;
    const upgradeStatus = (headers: Record<string, string>): Promise<number> => new Promise((resolve, reject) => {
      const socket = new WebSocket(socketUrl, { rejectUnauthorized: false, headers });
      socket.on('unexpected-response', (_request, response) => { resolve(response.statusCode ?? 0); response.resume(); });
      socket.on('open', () => { socket.close(); resolve(101); });
      socket.on('error', reject);
    });
    const postInvalid = (): Promise<{ statusCode: number; payload: unknown }> => new Promise((resolve, reject) => {
      const body = JSON.stringify({});
      const request = httpsRequest({ hostname: base.hostname, port: base.port, path: '/api/triage', method: 'POST', rejectUnauthorized: false, headers: { Cookie: authCookie, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve({ statusCode: response.statusCode ?? 0, payload: JSON.parse(Buffer.concat(chunks).toString()) as unknown }));
      });
      request.on('error', reject);
      request.end(body);
    });
    const socketInvalid = (): Promise<{ statusCode: number; payload: unknown }> => new Promise((resolve, reject) => {
      const socket = new WebSocket(socketUrl, { rejectUnauthorized: false, headers: { Cookie: authCookie, Origin: base.origin } });
      socket.on('open', () => socket.send(JSON.stringify({ apiPath: '/api/triage', body: {} })));
      socket.on('message', (data) => resolve(JSON.parse(data.toString()) as { statusCode: number; payload: unknown }));
      socket.on('error', reject);
    });
    try {
      expect(await upgradeStatus({})).toBe(401);
      expect(await upgradeStatus({ Cookie: authCookie, Origin: 'https://other.example' })).toBe(403);
      expect(await socketInvalid()).toEqual(await postInvalid());
    } finally {
      await harness.stop();
    }
  });
});
