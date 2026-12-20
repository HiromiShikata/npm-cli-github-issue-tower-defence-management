export interface InboundChatSpaceRepository {
  isDirectMessageSpace(spaceName: string): Promise<boolean>;
}
