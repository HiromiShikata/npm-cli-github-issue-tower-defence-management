import { Readable } from 'node:stream';
import {
  CLIENT_DIAGNOSTICS_LOG_TAG,
  configureClientDiagnosticsMediaFailureReporter,
  handleClientDiagnosticsPost,
  parseClientDiagnosticBatch,
} from './clientDiagnostics';
import {
  CLIENT_DIAGNOSTIC_MEDIA_LOAD_FAILURE_CAUSES,
  type ClientDiagnosticMediaLoadFailureCause,
} from './ui/src/features/console/logic/clientDiagnosticsContract';

const baseEvent = {
  type: 'media_load_failed',
  at: '2026-11-30T02:00:00.000Z',
  pageLoadId: 'page-1',
  bundleVersion: 'v1',
  mediaKind: 'image',
  attempts: 5,
  httpStatus: 404,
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
      response.body = JSON.parse(text);
    },
  };
  return response;
};

const fakeRequest = (text: string) =>
  Object.assign(Readable.from([Buffer.from(text, 'utf-8')]), { headers: {} });

const receiverWithReporter = (
  request: Parameters<typeof handleClientDiagnosticsPost>[0],
  response: Parameters<typeof handleClientDiagnosticsPost>[1],
  writeLogLine: (line: string) => void,
  now: () => Date,
  reportMediaFailure: (event: Record<string, unknown>) => Promise<void>,
): Promise<void> =>
  handleClientDiagnosticsPost(
    request,
    response,
    writeLogLine,
    now,
    reportMediaFailure,
  );

describe('media_load_failed client diagnostics', () => {
  test.each(CLIENT_DIAGNOSTIC_MEDIA_LOAD_FAILURE_CAUSES)(
    'accepts the %s failure cause',
    (cause) => {
      const result = parseClientDiagnosticBatch({
        events: [{ ...baseEvent, cause }],
      });

      expect(result.ok).toBe(true);
    },
  );

  test.each([
    ['unknown cause', { ...baseEvent, cause: 'not-a-real-cause' }],
    [
      'http status over the declared maximum',
      { ...baseEvent, cause: 'not_found', httpStatus: 1000 },
    ],
  ] as const)('rejects %s', (_label, event) => {
    expect(parseClientDiagnosticBatch({ events: [event] }).ok).toBe(false);
  });

  test.each([
    ['not_found', true, true],
    ['unsupported_format', true, true],
    ['forbidden', true, true],
    ['authentication', true, true],
    ['client_error', true, false],
    ['upstream_error', true, false],
    ['timeout', true, false],
    ['network_unreachable', true, false],
    ['not_found', false, false],
  ] as const)(
    'reports %s as a task only when the failure is reportable and online is %s',
    async (
      cause: ClientDiagnosticMediaLoadFailureCause,
      online,
      shouldReport,
    ) => {
      const reportMediaFailure = jest
        .fn<Promise<void>, [Record<string, unknown>]>()
        .mockResolvedValue(undefined);
      const response = fakeResponse();
      const lines: string[] = [];

      await receiverWithReporter(
        fakeRequest(
          JSON.stringify({
            events: [{ ...baseEvent, cause, ...(online ? { online } : {}) }],
          }),
        ),
        response,
        (line) => lines.push(line),
        () => new Date('2026-11-30T02:05:00.000Z'),
        reportMediaFailure,
      );

      expect(response.statusCode).toBe(200);
      expect(lines[0]).toContain(CLIENT_DIAGNOSTICS_LOG_TAG);
      expect(reportMediaFailure).toHaveBeenCalledTimes(shouldReport ? 1 : 0);
    },
  );

  test('reports a persistent connected transient failure after ten minutes', async () => {
    const reportMediaFailure = jest.fn<
      Promise<void>,
      [Record<string, unknown>]
    >();
    configureClientDiagnosticsMediaFailureReporter(reportMediaFailure);
    const response = fakeResponse();

    await handleClientDiagnosticsPost(
      fakeRequest(
        JSON.stringify({
          events: [
            {
              ...baseEvent,
              cause: 'upstream_error',
              online: true,
              failureDurationMs: 600000,
            },
          ],
        }),
      ),
      response,
      undefined,
      () => new Date('2026-11-30T02:00:00.001Z'),
    );

    expect(response.statusCode).toBe(200);
    expect(reportMediaFailure).toHaveBeenCalledTimes(1);
    configureClientDiagnosticsMediaFailureReporter(null);
  });

  test.each(['client_error', null])(
    'reports a persistent connected %s failure after ten minutes',
    async (cause) => {
      const reportMediaFailure = jest
        .fn<Promise<void>, [Record<string, unknown>]>()
        .mockResolvedValue(undefined);
      const response = fakeResponse();

      await receiverWithReporter(
        fakeRequest(
          JSON.stringify({
            events: [
              {
                ...baseEvent,
                cause,
                online: true,
                failureDurationMs: 600000,
              },
            ],
          }),
        ),
        response,
        () => undefined,
        () => new Date('2026-11-30T02:00:00.001Z'),
        reportMediaFailure,
      );

      expect(response.statusCode).toBe(200);
      expect(reportMediaFailure).toHaveBeenCalledTimes(1);
    },
  );

  test.each([599999, undefined])(
    'does not report a persistent cause when failure duration is %s',
    async (failureDurationMs) => {
      const reportMediaFailure = jest
        .fn<Promise<void>, [Record<string, unknown>]>()
        .mockResolvedValue(undefined);
      const response = fakeResponse();

      await receiverWithReporter(
        fakeRequest(
          JSON.stringify({
            events: [
              {
                ...baseEvent,
                cause: 'upstream_error',
                online: true,
                ...(failureDurationMs === undefined
                  ? {}
                  : { failureDurationMs }),
              },
            ],
          }),
        ),
        response,
        () => undefined,
        () => new Date('2026-11-30T02:00:00.001Z'),
        reportMediaFailure,
      );

      expect(response.statusCode).toBe(200);
      expect(reportMediaFailure).not.toHaveBeenCalled();
    },
  );

  test('keeps diagnostics successful when task creation fails', async () => {
    const reportMediaFailure = jest
      .fn<Promise<void>, [Record<string, unknown>]>()
      .mockRejectedValue(new Error('GitHub unavailable'));
    const response = fakeResponse();

    await receiverWithReporter(
      fakeRequest(
        JSON.stringify({
          events: [{ ...baseEvent, cause: 'not_found', online: true }],
        }),
      ),
      response,
      () => undefined,
      () => new Date('2026-11-30T02:05:00.000Z'),
      reportMediaFailure,
    );

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ ok: true, accepted: 1 });
  });
});
