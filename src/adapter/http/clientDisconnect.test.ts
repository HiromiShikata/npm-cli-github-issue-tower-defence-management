import { isClientDisconnect } from './clientDisconnect';

type Case = {
  name: string;
  error: unknown;
  request: { readableEnded: boolean; aborted: boolean };
  expected: boolean;
};

const withCode = (code: string, message: string): Error =>
  Object.assign(new Error(message), { code });

const cases: Case[] = [
  {
    name: 'HTTP/1.1 client reset mid body (ECONNRESET, aborted)',
    error: withCode('ECONNRESET', 'aborted'),
    request: { readableEnded: false, aborted: true },
    expected: true,
  },
  {
    name: 'HTTP/2 client cut mid body (ERR_STREAM_PREMATURE_CLOSE, aborted)',
    error: withCode('ERR_STREAM_PREMATURE_CLOSE', 'Premature close'),
    request: { readableEnded: false, aborted: true },
    expected: true,
  },
  {
    name: 'legacy aborted message while the body is incomplete',
    error: new Error('aborted'),
    request: { readableEnded: false, aborted: false },
    expected: true,
  },
  {
    name: 'ERR_STREAM_PREMATURE_CLOSE from the server while the client is still connected',
    error: withCode('ERR_STREAM_PREMATURE_CLOSE', 'Premature close'),
    request: { readableEnded: false, aborted: false },
    expected: false,
  },
  {
    name: 'ERR_STREAM_PREMATURE_CLOSE after the whole body was read, client still connected',
    error: withCode('ERR_STREAM_PREMATURE_CLOSE', 'Premature close'),
    request: { readableEnded: true, aborted: false },
    expected: false,
  },
  {
    name: 'ERR_STREAM_PREMATURE_CLOSE on an aborted request whose readableEnded Node set on close',
    error: withCode('ERR_STREAM_PREMATURE_CLOSE', 'Premature close'),
    request: { readableEnded: true, aborted: true },
    expected: true,
  },
  {
    name: 'ECONNRESET from an upstream call while the client is still connected',
    error: withCode('ECONNRESET', 'read ECONNRESET'),
    request: { readableEnded: true, aborted: false },
    expected: false,
  },
  {
    name: 'ECONNRESET from an upstream call on a request with no body read',
    error: withCode('ECONNRESET', 'read ECONNRESET'),
    request: { readableEnded: false, aborted: false },
    expected: false,
  },
  {
    name: 'an ordinary failure while the client aborted',
    error: new Error('boom'),
    request: { readableEnded: false, aborted: true },
    expected: false,
  },
  {
    name: 'a non-Error value carrying the aborted text',
    error: 'aborted',
    request: { readableEnded: false, aborted: false },
    expected: false,
  },
];

describe('isClientDisconnect', () => {
  it.each(cases)('$name', ({ error, request, expected }) => {
    expect(isClientDisconnect(error, request)).toBe(expected);
  });
});
