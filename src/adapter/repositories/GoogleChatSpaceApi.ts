import {
  InboundChatSpaceLookupError,
  type InboundChatSpaceRepository,
} from '../../domain/usecases/adapter-interfaces/InboundChatSpaceRepository';

type ChatSpacesClient = {
  spaces: {
    get(input: { name: string }): Promise<{
      data: { spaceType?: string | null };
    }>;
  };
};

const statusOf = (error: unknown): number | null => {
  if (typeof error !== 'object' || error === null) return null;
  const response = 'response' in error ? error.response : null;
  if (typeof response !== 'object' || response === null) return null;
  return 'status' in response && typeof response.status === 'number'
    ? response.status
    : null;
};

const retryableOf = (status: number | null): boolean =>
  status === null
    ? true
    : status === 401 ||
      status === 403 ||
      status === 408 ||
      status === 429 ||
      status >= 500;

export class GoogleChatSpaceApi implements InboundChatSpaceRepository {
  private readonly directMessageByName = new Map<string, boolean>();

  constructor(
    private readonly client: ChatSpacesClient,
    _auth?: unknown,
  ) {}

  async isDirectMessageSpace(spaceName: string): Promise<boolean> {
    const memoized = this.directMessageByName.get(spaceName);
    if (memoized !== undefined) return memoized;
    let response: { data: { spaceType?: string | null } };
    try {
      response = await this.client.spaces.get({ name: spaceName });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const status = statusOf(error);
      throw new InboundChatSpaceLookupError(
        spaceName,
        status,
        retryableOf(status),
        `Chat spaces.get failed for ${spaceName} with status ${status ?? 'unknown'}: ${reason}`,
        { cause: error },
      );
    }
    const isDirectMessage = response.data.spaceType === 'DIRECT_MESSAGE';
    this.directMessageByName.set(spaceName, isDirectMessage);
    return isDirectMessage;
  }
}
