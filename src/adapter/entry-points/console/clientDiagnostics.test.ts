import { Readable } from 'node:stream';
import {
  CLIENT_DIAGNOSTIC_MAX_BODY_BYTES,
  CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST,
  CLIENT_DIAGNOSTICS_LOG_TAG,
  handleClientDiagnosticsPost,
  parseClientDiagnosticBatch,
} from './clientDiagnostics';
import { createClientDiagnosticEvent } from './ui/src/features/console/logic/clientDiagnosticEventWriter';
import {
  CLIENT_DIAGNOSTIC_EVENT_TYPES,
  CLIENT_DIAGNOSTIC_SOURCES,
} from './ui/src/features/console/logic/clientDiagnosticsContract';

const baseEvent = {
  type: 'submit_persisted',
  at: '2026-11-30T02:00:00.000Z',
  pageLoadId: 'page-1',
  bundleVersion: 'v1',
};

type FakeResponse = {
  statusCode: number;
  body: unknown;
  writeHead: (statusCode: number) => void;
  end: (text: string) => void;
};

const fakeResponse = (): FakeResponse => {
  const response: FakeResponse = {
    statusCode: 0,
    body: undefined,
    writeHead(statusCode: number) {
      response.statusCode = statusCode;
    },
    end(text: string) {
      const parsed: unknown = JSON.parse(text);
      response.body = parsed;
    },
  };
  return response;
};

const fakeRequest = (text: string, userAgent?: string) =>
  Object.assign(Readable.from([Buffer.from(text, 'utf-8')]), {
    headers: userAgent === undefined ? {} : { 'user-agent': userAgent },
  });

const payloadOf = (line: string): unknown => {
  const parsed: unknown = JSON.parse(
    line.slice(CLIENT_DIAGNOSTICS_LOG_TAG.length + 1),
  );
  return parsed;
};

describe('parseClientDiagnosticBatch', () => {
  test('accepts resend failure attachment diagnostics without file names or text', () => {
    const result = parseClientDiagnosticBatch({
      events: [
        {
          ...baseEvent,
          type: 'submit_resend_failed',
          failedStage: 'attachment_upload',
          attachmentByteSize: 524288,
          attachmentReceivedBytes: 262144,
          attachmentsSentCount: 1,
          attachmentsTotalCount: 3,
        },
      ],
    });

    expect(result.ok).toBe(true);
  });

  test.each([
    ['accepts a minimal event', { events: [baseEvent] }, true],
    [
      'accepts a media_shown event with its media fields',
      {
        events: [
          {
            ...baseEvent,
            type: 'media_shown',
            mediaKind: 'video',
            cacheHit: true,
            elapsedMs: 42,
          },
        ],
      },
      true,
    ],
    [
      'rejects a media_shown event whose elapsedMs is not an integer',
      {
        events: [
          {
            ...baseEvent,
            type: 'media_shown',
            mediaKind: 'image',
            cacheHit: false,
            elapsedMs: 1.5,
          },
        ],
      },
      false,
    ],
    [
      'accepts every optional field',
      {
        events: [
          {
            ...baseEvent,
            type: 'submit_removed',
            actionId: 'a1',
            apiPath: '/api/comment',
            projectItemId: 'PVTI_1',
            issueNumber: 720,
            pendingCount: 1,
            failedCount: 0,
            legacyCount: 0,
            presentInQueue: false,
            source: 'queued_action',
            reason: 'delivered',
            errorName: 'TypeError',
            errorMessage: 'Failed to fetch',
            actionIds: ['a1', 'a2'],
          },
        ],
      },
      true,
    ],
    ['rejects a non-object body', 'x', false],
    [
      'rejects an extra top-level field',
      { events: [baseEvent], body: 'comment text' },
      false,
    ],
    ['rejects an empty events array', { events: [] }, false],
    ['rejects missing events', {}, false],
    [
      'rejects more events than the per-request limit',
      {
        events: Array.from(
          { length: CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST + 1 },
          () => baseEvent,
        ),
      },
      false,
    ],
    [
      'rejects an unknown event type',
      { events: [{ ...baseEvent, type: 'something_else' }] },
      false,
    ],
    [
      'rejects an unknown event field',
      { events: [{ ...baseEvent, commentBody: 'hello' }] },
      false,
    ],
    [
      'rejects a missing required field',
      { events: [{ type: 'submit_persisted', at: baseEvent.at }] },
      false,
    ],
    [
      'rejects an over-long string field',
      { events: [{ ...baseEvent, errorMessage: 'x'.repeat(301) }] },
      false,
    ],
    [
      'rejects an empty string field',
      { events: [{ ...baseEvent, actionId: '' }] },
      false,
    ],
    [
      'rejects a negative count',
      { events: [{ ...baseEvent, pendingCount: -1 }] },
      false,
    ],
    [
      'rejects a fractional count',
      { events: [{ ...baseEvent, issueNumber: 1.5 }] },
      false,
    ],
    [
      'rejects a non-enumerated source',
      { events: [{ ...baseEvent, source: 'other' }] },
      false,
    ],
    [
      'rejects too many action ids',
      {
        events: [
          {
            ...baseEvent,
            actionIds: Array.from({ length: 21 }, (_, i) => `a${i}`),
          },
        ],
      },
      false,
    ],
    [
      'accepts a boolean presentInQueue on a removal',
      {
        events: [
          {
            ...baseEvent,
            type: 'submit_removed',
            actionId: 'a1',
            presentInQueue: false,
          },
        ],
      },
      true,
    ],
    [
      'rejects a non-boolean presentInQueue',
      { events: [{ ...baseEvent, presentInQueue: 'no' }] },
      false,
    ],
    [
      'rejects a non-string action id',
      { events: [{ ...baseEvent, actionIds: [1] }] },
      false,
    ],
    [
      'rejects an inherited object property name as a field',
      { events: [{ ...baseEvent, constructor: 'x' }] },
      false,
    ],
    [
      'rejects another inherited property name as a field',
      { events: [{ ...baseEvent, toString: 'x' }] },
      false,
    ],
  ])('%s', (_name, body, accepted) => {
    expect(parseClientDiagnosticBatch(body).ok).toBe(accepted);
  });
});

describe('handleClientDiagnosticsPost', () => {
  const now = () => new Date('2026-11-30T02:05:00.000Z');

  test('logs one tagged line per accepted event with the user agent and no request text beyond the event fields', async () => {
    const lines: string[] = [];
    const response = fakeResponse();
    await handleClientDiagnosticsPost(
      fakeRequest(
        JSON.stringify({
          events: [
            baseEvent,
            {
              ...baseEvent,
              type: 'persist_threw',
              errorName: 'QuotaExceededError',
              errorMessage: 'quota',
            },
          ],
        }),
        'Mozilla/5.0 (Linux; Android 14)',
      ),
      response,
      (line) => lines.push(line),
      now,
    );
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ ok: true, accepted: 2 });
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line.startsWith(`${CLIENT_DIAGNOSTICS_LOG_TAG} `)).toBe(true);
      expect(payloadOf(line)).toMatchObject({
        receivedAt: '2026-11-30T02:05:00.000Z',
        userAgent: 'Mozilla/5.0 (Linux; Android 14)',
        pageLoadId: 'page-1',
      });
    }
    expect(payloadOf(lines[1])).toMatchObject({ errorMessage: 'quota' });
  });

  test.each([
    ['invalid JSON', 'not json'],
    [
      'an invalid batch',
      JSON.stringify({ events: [{ ...baseEvent, type: 'nope' }] }),
    ],
    ['an oversized body', 'x'.repeat(CLIENT_DIAGNOSTIC_MAX_BODY_BYTES + 1)],
  ])('answers 400 and logs nothing for %s', async (_name, text) => {
    const lines: string[] = [];
    const response = fakeResponse();
    await handleClientDiagnosticsPost(
      fakeRequest(text),
      response,
      (line) => lines.push(line),
      now,
    );
    expect(response.statusCode).toBe(400);
    expect(lines).toEqual([]);
  });

  test('logs a null user agent when the request has none', async () => {
    const lines: string[] = [];
    await handleClientDiagnosticsPost(
      fakeRequest(JSON.stringify({ events: [baseEvent] })),
      fakeResponse(),
      (line) => lines.push(line),
      now,
    );
    expect(payloadOf(lines[0])).toMatchObject({ userAgent: null });
  });
});

describe('the client writer and the server reader share one contract', () => {
  const combinations = CLIENT_DIAGNOSTIC_EVENT_TYPES.flatMap((type) =>
    CLIENT_DIAGNOSTIC_SOURCES.map((source) => [type, source] as const),
  );
  const context = {
    pageLoadId: 'sample-load',
    bundleVersion: 'sample-bundle',
    now: () => new Date('2026-11-30T03:30:00.000Z'),
    createId: () => 'local-id',
  };

  test.each(combinations)(
    'an event the client writes for %s from source %s is accepted by the server',
    (type, source) => {
      const oversized = 'x'.repeat(1000);
      const written = createClientDiagnosticEvent(
        {
          type,
          source,
          actionId: oversized,
          apiPath: oversized,
          projectItemId: oversized,
          reason: oversized,
          errorName: oversized,
          errorMessage: oversized,
          actionIds: Array.from({ length: 30 }, () => oversized),
          issueNumber: 720,
          pendingCount: 1,
          failedCount: 0,
          legacyCount: 0,
          presentInQueue: true,
        },
        context,
      );
      const wire = Object.fromEntries(
        Object.entries(written).filter(([key]) => key !== 'id'),
      );
      expect(parseClientDiagnosticBatch({ events: [wire] }).ok).toBe(true);
    },
  );

  test('clamps envelope and count fields so the server accepts the written event', () => {
    const written = createClientDiagnosticEvent(
      {
        type: 'mount_snapshot',
        issueNumber: 20_000_000,
        pendingCount: 200_000,
        failedCount: 200_000,
        legacyCount: 200_000,
      },
      {
        ...context,
        bundleVersion: 'b'.repeat(100),
      },
    );
    const wire = Object.fromEntries(
      Object.entries(written).filter(([key]) => key !== 'id'),
    );

    expect(parseClientDiagnosticBatch({ events: [wire] }).ok).toBe(true);
    expect(written.bundleVersion).toHaveLength(64);
    expect(written.issueNumber).toBe(10_000_000);
    expect(written.pendingCount).toBe(100_000);
    expect(written.failedCount).toBe(100_000);
    expect(written.legacyCount).toBe(100_000);
  });
});
