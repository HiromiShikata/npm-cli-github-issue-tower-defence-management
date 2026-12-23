import { Readable } from 'node:stream';

import {
  CLIENT_DIAGNOSTICS_LOG_TAG,
  handleClientDiagnosticsPost,
} from './clientDiagnostics';

const request = (body: unknown) =>
  Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    headers: {},
  });

const response = () => {
  const result: {
    statusCode: number;
    body: unknown;
    writeHead(statusCode: number): void;
    end(text: string): void;
  } = {
    statusCode: 0,
    body: undefined,
    writeHead(statusCode: number) {
      result.statusCode = statusCode;
    },
    end(text: string) {
      result.body = JSON.parse(text);
    },
  };
  return result;
};

describe('server client diagnostics mount snapshot contract', () => {
  test('accepts and logs origin and queue storage state', async () => {
    const lines: string[] = [];
    const result = response();

    await handleClientDiagnosticsPost(
      request({
        events: [
          {
            type: 'mount_snapshot',
            at: '2026-11-30T02:00:00.000Z',
            pageLoadId: 'page-1',
            bundleVersion: 'v1',
            origin: 'https://console.example.test',
            storageCreated: true,
            storagePersisted: false,
          },
        ],
      }),
      result,
      (line) => lines.push(line),
    );

    expect(result.statusCode).toBe(200);
    expect(lines).toHaveLength(1);
    expect(
      JSON.parse(lines[0].slice(CLIENT_DIAGNOSTICS_LOG_TAG.length + 1)),
    ).toEqual(
      expect.objectContaining({
        origin: 'https://console.example.test',
        storageCreated: true,
        storagePersisted: false,
      }),
    );
  });
});
