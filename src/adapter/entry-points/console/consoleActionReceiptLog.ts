import type { EventEmitter } from 'node:events';

export const CONSOLE_ACTION_RECEIPT_LOG_TAG = '[console-action-receipt]';

export type ConsoleActionReceiptOutcome =
  /** The response was ended with a status code. */
  | 'responded'
  /** The client closed the connection before the response was ended. */
  | 'client_aborted'
  /** The handler finished without ending the response. */
  | 'unanswered';

export type ConsoleActionReceipt = {
  receivedAt: string;
  actionId: string;
  route: string;
  outcome: ConsoleActionReceiptOutcome;
  statusCode: number | null;
  durationMs: number;
};

export const formatConsoleActionReceiptLine = (
  receipt: ConsoleActionReceipt,
): string => `${CONSOLE_ACTION_RECEIPT_LOG_TAG} ${JSON.stringify(receipt)}`;

/** The actionId a request body carries, or null for a request without one. */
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
  /** Writes the one receipt line for this request; call it once, when the request is done. */
  finish: () => void;
};

/**
 * Starts the receipt for one action request. Whether the client stayed
 * connected is recorded when the response closes, so a request whose client
 * aborted is logged with the outcome `client_aborted` rather than dropped.
 */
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
  let written = false;
  return {
    finish: (): void => {
      if (written) return;
      written = true;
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
  };
};
