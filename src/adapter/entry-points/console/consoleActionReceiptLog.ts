import type { EventEmitter } from 'node:events';

export const CONSOLE_ACTION_RECEIPT_LOG_TAG = '[console-action-receipt]';
export const CONSOLE_ACTION_TRANSPORT_LOG_TAG = '[console-action-transport]';

export const formatConsoleActionTransportLine = (input: {
  receivedAt: string;
  actionId: string;
  route: string;
  transport: 'http' | 'websocket';
}): string => `${CONSOLE_ACTION_TRANSPORT_LOG_TAG} ${JSON.stringify(input)}`;

export type ConsoleActionReceiptOutcome =
  | 'received'
  | 'responded'
  | 'client_aborted'
  | 'unanswered'
  | 'write_completed'
  | 'write_failed';

export type ConsoleActionReceipt = {
  receivedAt: string;
  actionId: string;
  route: string;
  outcome: ConsoleActionReceiptOutcome;
  statusCode: number | null;
  durationMs: number | null;
};

export const formatConsoleActionReceiptLine = (
  receipt: ConsoleActionReceipt,
): string => `${CONSOLE_ACTION_RECEIPT_LOG_TAG} ${JSON.stringify(receipt)}`;

export const actionIdOfRequestBody = (
  body: Record<string, unknown>,
): string | null =>
  typeof body.actionId === 'string' && body.actionId.length > 0
    ? body.actionId
    : null;

export type ConsoleActionReceiptResponse = EventEmitter & {
  readonly writableEnded: boolean;
  readonly writableFinished: boolean;
  readonly statusCode: number;
};

export type ConsoleActionReceiptTracker = {
  finish: () => void;
  writeCompleted: (statusCode: number, failed: boolean) => void;
};

export const startConsoleActionReceipt = (input: {
  actionId: string;
  route: string;
  response: ConsoleActionReceiptResponse;
  write: (line: string) => void;
  now: () => Date;
}): ConsoleActionReceiptTracker => {
  const receivedAtDate = input.now();
  const receivedAt = receivedAtDate.toISOString();
  const startedAt = receivedAtDate.getTime();
  let closedBeforeEnd = false;
  input.response.once('close', () => {
    if (!input.response.writableFinished) closedBeforeEnd = true;
  });
  input.write(
    formatConsoleActionReceiptLine({
      receivedAt,
      actionId: input.actionId,
      route: input.route,
      outcome: 'received',
      statusCode: null,
      durationMs: null,
    }),
  );
  let finished = false;
  let writeFinished = false;
  return {
    finish: (): void => {
      if (finished) return;
      finished = true;
      const outcome: ConsoleActionReceiptOutcome = closedBeforeEnd
        ? 'client_aborted'
        : input.response.writableEnded
          ? 'responded'
          : 'unanswered';
      input.write(
        formatConsoleActionReceiptLine({
          receivedAt,
          actionId: input.actionId,
          route: input.route,
          outcome,
          statusCode:
            outcome === 'responded' ? input.response.statusCode : null,
          durationMs: input.now().getTime() - startedAt,
        }),
      );
    },
    writeCompleted: (statusCode, failed): void => {
      if (writeFinished) return;
      writeFinished = true;
      input.write(
        formatConsoleActionReceiptLine({
          receivedAt,
          actionId: input.actionId,
          route: input.route,
          outcome: failed ? 'write_failed' : 'write_completed',
          statusCode,
          durationMs: input.now().getTime() - startedAt,
        }),
      );
    },
  };
};
