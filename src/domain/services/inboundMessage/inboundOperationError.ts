export class InboundOperationError extends Error {
  readonly operation: string;
  readonly messageId: string | null;
  readonly original: unknown;

  constructor(
    operation: string,
    messageId: string | null,
    original: unknown,
    messageOverride?: string,
  ) {
    const originalMessage =
      original instanceof Error ? original.message : String(original);
    super(
      messageOverride ??
        (messageId === null
          ? `${operation} failed: ${originalMessage}`
          : `${operation} (message ${messageId}) failed: ${originalMessage}`),
    );
    this.name = 'InboundOperationError';
    this.operation = operation;
    this.messageId = messageId;
    this.original = original;
  }
}

export const inboundOperationCause = (error: unknown): unknown =>
  error instanceof InboundOperationError ? error.original : error;

export const withInboundOperation = async <T>(
  operation: string,
  messageId: string | null,
  run: () => Promise<T>,
): Promise<T> => {
  try {
    return await run();
  } catch (error: unknown) {
    throw new InboundOperationError(operation, messageId, error);
  }
};

export const withInboundOperationSync = <T>(
  operation: string,
  messageId: string | null,
  run: () => T,
): T => {
  try {
    return run();
  } catch (error: unknown) {
    throw new InboundOperationError(operation, messageId, error);
  }
};
