import { expect, jest } from '@jest/globals';

import {
  formatConsoleRequestLogLine,
  redactConsoleRequestLogPathname,
  type ConsoleRequestLogRecord,
} from './consoleRequestLog';

describe('console request log formatter', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each<{
    name: string;
    record: ConsoleRequestLogRecord;
    expected: string;
  }>([
    {
      name: 'formats a completed GET request with a remote address',
      record: {
        startedAt: new Date('2026-12-25T01:02:03.456Z'),
        method: 'GET',
        pathname: '/tdpm.txt',
        statusCode: 200,
        bytesSent: 1234,
        durationMs: 12,
        remoteAddress: '203.0.113.7',
        outcome: 'completed',
      },
      expected:
        '2026-12-25T01:02:03.456Z consoleRequest: method=GET path=/tdpm.txt status=200 bytes=1234 durationMs=12 remote=203.0.113.7 outcome=completed',
    },
    {
      name: 'formats a POST request with zero bytes and no remote address',
      record: {
        startedAt: new Date('2026-12-25T12:34:56.789Z'),
        method: 'POST',
        pathname: '/api/review',
        statusCode: 401,
        bytesSent: 0,
        durationMs: 0,
        remoteAddress: undefined,
        outcome: 'completed',
      },
      expected:
        '2026-12-25T12:34:56.789Z consoleRequest: method=POST path=/api/review status=401 bytes=0 durationMs=0 remote=- outcome=completed',
    },
    {
      name: 'formats a deleted request with the supplied partial progress',
      record: {
        startedAt: new Date('2026-12-25T23:59:59.999Z'),
        method: 'DELETE',
        pathname: '/projects/umino/lists',
        statusCode: 500,
        bytesSent: 17,
        durationMs: 304,
        remoteAddress: '198.51.100.8',
        outcome: 'aborted',
      },
      expected:
        '2026-12-25T23:59:59.999Z consoleRequest: method=DELETE path=/projects/umino/lists status=500 bytes=17 durationMs=304 remote=198.51.100.8 outcome=aborted',
    },
  ])('$name', ({ record, expected }) => {
    process.env.TZ = 'Pacific/Honolulu';
    expect(formatConsoleRequestLogLine(record)).toBe(expected);
  });

  it('formats a request without a response status', () => {
    const record: ConsoleRequestLogRecord = {
      startedAt: new Date('2026-12-25T23:59:59.999Z'),
      method: 'GET',
      pathname: '/tdpm.txt',
      statusCode: 200,
      bytesSent: 0,
      durationMs: 1,
      remoteAddress: '203.0.113.9',
      outcome: 'aborted',
    };
    Object.assign(record, { statusCode: null });

    expect(formatConsoleRequestLogLine(record)).toBe(
      '2026-12-25T23:59:59.999Z consoleRequest: method=GET path=/tdpm.txt status=- bytes=0 durationMs=1 remote=203.0.113.9 outcome=aborted',
    );
  });

  it('uses the exact UTC ISO timestamp supplied by the record', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-25T01:02:03.456Z'));
    process.env.TZ = 'Asia/Tokyo';
    const record: ConsoleRequestLogRecord = {
      startedAt: new Date(),
      method: 'HEAD',
      pathname: '/tdpm.txt',
      statusCode: 204,
      bytesSent: 0,
      durationMs: 3,
      remoteAddress: undefined,
      outcome: 'completed',
    };

    expect(formatConsoleRequestLogLine(record)).toMatch(
      /^2026-12-25T01:02:03\.456Z consoleRequest:/,
    );
  });

  it.each([
    { pathname: '/tdpm.txt', expected: '/tdpm.txt' },
    { pathname: '/projects/umino/lists', expected: '/projects/umino/lists' },
    {
      pathname: '/api/ABCDEFGHIJKLMNOPQRST',
      expected: '/api/:redacted',
    },
    {
      pathname: '/api/ABCDEFGHIJKLMNOPQRSTUV/short-token',
      expected: '/api/:redacted/short-token',
    },
  ])('redacts credential-like pathname segments', ({ pathname, expected }) => {
    expect(redactConsoleRequestLogPathname(pathname)).toBe(expected);
  });

  it('formats the pathname exactly as supplied by the caller', () => {
    const record: ConsoleRequestLogRecord = {
      startedAt: new Date('2026-12-25T01:02:03.456Z'),
      method: 'GET',
      pathname: '/api/:redacted',
      statusCode: 200,
      bytesSent: 1,
      durationMs: 1,
      remoteAddress: undefined,
      outcome: 'completed',
    };

    expect(formatConsoleRequestLogLine(record)).toContain(
      'path=/api/:redacted',
    );
  });
});
