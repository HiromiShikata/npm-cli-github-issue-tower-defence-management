import fs from 'node:fs';
import { request } from 'node:http';
import { WebSocket } from 'ws';
import * as receiptLog from './consoleActionReceiptLog';
import {
  CONSOLE_E2E_TOKEN,
  startConsoleE2eHarness,
} from './ui/e2e/consoleTestHarness';

type TransportInput = {
  receivedAt: string;
  actionId: string;
  route: string;
  transport: 'http' | 'websocket';
};

const isTransportFormatter = (
  value: unknown,
): value is (input: TransportInput) => string => typeof value === 'function';

describe('console action transport log', () => {
  it('formats the transport line with the specified keys in order', () => {
    const tag: unknown = Object.getOwnPropertyDescriptor(
      receiptLog,
      'CONSOLE_ACTION_TRANSPORT_LOG_TAG',
    )?.value;
    const formatter: unknown = Object.getOwnPropertyDescriptor(
      receiptLog,
      'formatConsoleActionTransportLine',
    )?.value;
    expect(tag).toBe('[console-action-transport]');
    if (!isTransportFormatter(formatter))
      throw new Error('Missing transport formatter');
    expect(
      formatter({
        receivedAt: '2026-01-01T00:00:00.000Z',
        actionId: 'action',
        route: '/api/triage',
        transport: 'websocket',
      }),
    ).toBe(
      '[console-action-transport] {"receivedAt":"2026-01-01T00:00:00.000Z","actionId":"action","route":"/api/triage","transport":"websocket"}',
    );
  });

  it.each(['http', 'websocket'] as const)(
    'logs one %s transport line immediately after the received receipt',
    async (transport) => {
      const originalRead = fs.readFileSync;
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
          return originalRead(...args);
        });
      const harness = await startConsoleE2eHarness();
      const base = new URL(harness.appRootUrl);
      const log = jest.spyOn(console, 'log').mockImplementation(() => {});
      const actionId = `transport-${transport}`;
      const body = { actionId };
      try {
        if (transport === 'http') {
          await new Promise<void>((resolve, reject) => {
            const data = JSON.stringify(body);
            const req = request(
              {
                hostname: base.hostname,
                port: base.port,
                path: '/api/triage',
                method: 'POST',
                headers: {
                  Cookie: `pv_token=${CONSOLE_E2E_TOKEN}`,
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(data),
                },
              },
              (res) => {
                res.resume();
                res.on('end', resolve);
              },
            );
            req.on('error', reject);
            req.end(data);
          });
        } else {
          await new Promise<void>((resolve, reject) => {
            const socket = new WebSocket(
              `ws://${base.host}/api/operations/ws`,
              {
                headers: {
                  Cookie: `pv_token=${CONSOLE_E2E_TOKEN}`,
                  Origin: base.origin,
                },
              },
            );
            socket.on('open', () =>
              socket.send(JSON.stringify({ apiPath: '/api/triage', body })),
            );
            socket.on('message', () => {
              socket.close();
              resolve();
            });
            socket.on('error', reject);
          });
        }
        const lines = log.mock.calls.map((call) => String(call[0]));
        const matches = lines.filter(
          (line) =>
            line.startsWith('[console-action-transport] ') &&
            line.includes(actionId),
        );
        expect(matches).toHaveLength(1);
        const index = lines.indexOf(matches[0]);
        const previous: unknown = JSON.parse(
          lines[index - 1].replace('[console-action-receipt] ', ''),
        );
        expect(previous).toMatchObject({
          actionId,
          route: '/api/triage',
          outcome: 'received',
        });
        if (
          typeof previous !== 'object' ||
          previous === null ||
          !('receivedAt' in previous) ||
          typeof previous.receivedAt !== 'string'
        )
          throw new Error('Invalid received receipt');
        expect(matches[0]).toBe(
          `[console-action-transport] ${JSON.stringify({ receivedAt: previous.receivedAt, actionId, route: '/api/triage', transport })}`,
        );
      } finally {
        await harness.stop();
        jest.restoreAllMocks();
      }
    },
  );
});
