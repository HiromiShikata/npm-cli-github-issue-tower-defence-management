import { Readable } from 'node:stream';
import {
  CLIENT_DIAGNOSTIC_MAX_BODY_BYTES,
  CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES,
  CLIENT_DIAGNOSTICS_LOG_TAG,
  handleClientDiagnosticsPost,
} from './clientDiagnostics';

type FakeResponse = {
  statusCode: number;
  body: unknown;
  writeHead: (statusCode: number) => void;
  end: (text: string) => void;
};

const response = (): FakeResponse => {
  const result: FakeResponse = {
    statusCode: 0,
    body: undefined,
    writeHead(statusCode) {
      result.statusCode = statusCode;
    },
    end(text) {
      result.body = JSON.parse(text);
    },
  };
  return result;
};

const request = (body: unknown) =>
  Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    headers: {},
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const loggedPayload = (line: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(
    line.slice(CLIENT_DIAGNOSTICS_LOG_TAG.length + 1),
  );
  if (!isRecord(parsed)) throw new Error('expected a logged object');
  return parsed;
};

const baseEvent = {
  type: 'submit_persisted',
  at: '2026-11-30T02:00:00.000Z',
  pageLoadId: 'page-1',
  bundleVersion: 'v1',
  actionId: 'action-1',
  apiPath: '/api/comment',
};

describe('client diagnostics requestBody server contract', () => {
  test('accepts and logs the full requestBody JSON', async () => {
    const requestBody = {
      comment: 'hello',
      statusName: 'Done',
      refs: ['a', 'b'],
    };
    const lines: string[] = [];
    const result = response();

    await handleClientDiagnosticsPost(
      request({ events: [{ ...baseEvent, requestBody }] }),
      result,
      (line) => lines.push(line),
    );

    expect(result.statusCode).toBe(200);
    expect(result.body).toEqual({ ok: true, accepted: 1 });
    expect(lines).toHaveLength(1);
    expect(loggedPayload(lines[0]).requestBody).toEqual(requestBody);
  });

  test.each([
    ['array', []],
    ['string', 'not an object'],
    ['number', 7],
    ['null', null],
  ])('rejects requestBody %s without logging', async (_name, requestBody) => {
    const lines: string[] = [];
    const result = response();

    await handleClientDiagnosticsPost(
      request({ events: [{ ...baseEvent, requestBody }] }),
      result,
      (line) => lines.push(line),
    );

    expect(result.statusCode).toBe(400);
    expect(lines).toEqual([]);
  });

  test('rejects an oversized request body without logging', async () => {
    const lines: string[] = [];
    const result = response();
    const oversized = {
      events: [
        {
          ...baseEvent,
          requestBody: {
            content: 'x'.repeat(CLIENT_DIAGNOSTIC_MAX_BODY_BYTES),
          },
        },
      ],
    };

    await handleClientDiagnosticsPost(request(oversized), result, (line) =>
      lines.push(line),
    );

    expect(result.statusCode).toBe(400);
    expect(lines).toEqual([]);
  });

  test('accepts an event at the requestBody boundary under the total body limit', async () => {
    const lines: string[] = [];
    const result = response();
    const requestBody = {
      content: 'x'.repeat(CLIENT_DIAGNOSTIC_MAX_REQUEST_BODY_BYTES - 14),
    };

    await handleClientDiagnosticsPost(
      request({ events: [{ ...baseEvent, requestBody }] }),
      result,
      (line) => lines.push(line),
    );

    expect(result.statusCode).toBe(200);
    expect(result.body).toEqual({ ok: true, accepted: 1 });
    expect(loggedPayload(lines[0]).requestBody).toEqual(requestBody);
  });
});
