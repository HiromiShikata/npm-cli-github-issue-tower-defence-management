import { EventEmitter } from 'node:events';
import {
  actionIdOfRequestBody,
  CONSOLE_ACTION_RECEIPT_LOG_TAG,
  formatConsoleActionReceiptLine,
  startConsoleActionReceipt,
} from './consoleActionReceiptLog';

class FakeResponse extends EventEmitter {
  writableEnded = false;
  writableFinished = false;
  statusCode = 200;

  end(statusCode: number): void {
    this.statusCode = statusCode;
    this.writableEnded = true;
    this.writableFinished = true;
    this.emit('finish');
    this.emit('close');
  }

  closeByClient(): void {
    this.emit('close');
  }
}

const receiptLinesOf = (
  response: FakeResponse,
  finish: (response: FakeResponse) => void,
  now: () => Date = () => new Date('2026-12-27T10:00:00.000Z'),
): string[] => {
  const lines: string[] = [];
  const tracker = startConsoleActionReceipt({
    actionId: 'action-1',
    route: '/api/createissue',
    response,
    write: (line) => lines.push(line),
    now,
  });
  finish(response);
  tracker.finish();
  return lines;
};

const payloadOf = (line: string): unknown =>
  JSON.parse(line.slice(CONSOLE_ACTION_RECEIPT_LOG_TAG.length + 1));

describe('consoleActionReceiptLog', () => {
  it.each([
    [
      'responded: the response ended before the handler finished',
      (response: FakeResponse) => response.end(201),
      { outcome: 'responded', statusCode: 201 },
    ],
    [
      'client_aborted: the client closed before the response ended',
      (response: FakeResponse) => response.closeByClient(),
      { outcome: 'client_aborted', statusCode: null },
    ],
    [
      'unanswered: the handler finished without ending the response',
      () => undefined,
      { outcome: 'unanswered', statusCode: null },
    ],
  ])('logs received and outcome receipts for %s', (_name, finish, expected) => {
    const lines = receiptLinesOf(new FakeResponse(), finish);
    expect(lines).toHaveLength(2);
    expect(payloadOf(lines[0])).toMatchObject({
      outcome: 'received',
      statusCode: null,
      durationMs: null,
    });
    expect(payloadOf(lines[1])).toMatchObject(expected);
  });

  it('writes the received receipt before the handler settles', () => {
    const response = new FakeResponse();
    const lines: string[] = [];
    const tracker = startConsoleActionReceipt({
      actionId: 'action-in-flight',
      route: '/api/comment',
      response,
      write: (line) => lines.push(line),
      now: () => new Date('2026-12-27T10:00:00.000Z'),
    });

    expect(lines).toHaveLength(1);
    expect(payloadOf(lines[0])).toMatchObject({
      actionId: 'action-in-flight',
      outcome: 'received',
      statusCode: null,
      durationMs: null,
    });

    response.end(200);
    tracker.finish();
    expect(lines).toHaveLength(2);
    expect(payloadOf(lines[1])).toMatchObject({
      outcome: 'responded',
      statusCode: 200,
    });
  });

  it('writes the receipt line with the actionId, route, server time and duration', () => {
    const response = new FakeResponse();
    const lines: string[] = [];
    const tracker = startConsoleActionReceipt({
      actionId: 'action-9',
      route: '/api/triage',
      response,
      write: (line) => lines.push(line),
      now: () => new Date('2026-12-27T10:00:00.000Z'),
    });
    response.end(200);
    tracker.finish();
    expect(lines).toEqual([
      `${CONSOLE_ACTION_RECEIPT_LOG_TAG} {"receivedAt":"2026-12-27T10:00:00.000Z","actionId":"action-9","route":"/api/triage","outcome":"received","statusCode":null,"durationMs":null}`,
      `${CONSOLE_ACTION_RECEIPT_LOG_TAG} {"receivedAt":"2026-12-27T10:00:00.000Z","actionId":"action-9","route":"/api/triage","outcome":"responded","statusCode":200,"durationMs":0}`,
    ]);
  });

  it('writes a receipt only once even when finish is called twice', () => {
    const response = new FakeResponse();
    const lines: string[] = [];
    const tracker = startConsoleActionReceipt({
      actionId: 'action-2',
      route: '/api/comment',
      response,
      write: (line) => lines.push(line),
      now: () => new Date('2026-12-27T10:00:00.000Z'),
    });
    response.end(200);
    tracker.finish();
    tracker.finish();
    expect(lines).toHaveLength(2);
  });

  it.each([
    [{ actionId: 'action-1' }, 'action-1'],
    [{ actionId: '' }, null],
    [{ actionId: 7 }, null],
    [{}, null],
  ])('reads the actionId of the request body %j as %s', (body, expected) => {
    expect(actionIdOfRequestBody(body)).toBe(expected);
  });

  it('formats a receipt line with the log tag before the JSON payload', () => {
    expect(
      formatConsoleActionReceiptLine({
        receivedAt: '2026-12-27T10:00:00.000Z',
        actionId: 'a',
        route: '/api/x',
        outcome: 'unanswered',
        statusCode: null,
        durationMs: 3,
      }),
    ).toBe(
      `${CONSOLE_ACTION_RECEIPT_LOG_TAG} {"receivedAt":"2026-12-27T10:00:00.000Z","actionId":"a","route":"/api/x","outcome":"unanswered","statusCode":null,"durationMs":3}`,
    );
  });
});
