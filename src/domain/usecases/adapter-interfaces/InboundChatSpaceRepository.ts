export class InboundChatSpaceLookupError extends Error {
  readonly retryable: boolean;
  readonly spaceName: string;
  readonly status: number | null;

  constructor(
    spaceName: string,
    status: number | null,
    retryable: boolean,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'InboundChatSpaceLookupError';
    this.retryable = retryable;
    this.spaceName = spaceName;
    this.status = status;
  }
}

export interface InboundChatSpaceRepository {
  isDirectMessageSpace(spaceName: string): Promise<boolean>;
}
