import type { InboundChatSpaceRepository } from '../../domain/usecases/adapter-interfaces/InboundChatSpaceRepository';

type Space = {
  spaceType?: string | null;
};
type ChatSpacesClient = {
  spaces: {
    get(input: { name: string }): Promise<{ data: Space }>;
  };
};

const DIRECT_MESSAGE_SPACE_TYPE = 'DIRECT_MESSAGE';

export class GoogleChatSpaceApi implements InboundChatSpaceRepository {
  private readonly directMessageByName = new Map<string, boolean>();

  constructor(
    private readonly client: ChatSpacesClient,
    _auth: unknown,
  ) {}

  async isDirectMessageSpace(spaceName: string): Promise<boolean> {
    const memoized = this.directMessageByName.get(spaceName);
    if (memoized !== undefined) return memoized;
    let response: { data: Space };
    try {
      response = await this.client.spaces.get({ name: spaceName });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Chat spaces.get failed for ${spaceName}: ${reason}`, {
        cause: error,
      });
    }
    const isDirectMessage =
      response.data.spaceType === DIRECT_MESSAGE_SPACE_TYPE;
    this.directMessageByName.set(spaceName, isDirectMessage);
    return isDirectMessage;
  }
}
