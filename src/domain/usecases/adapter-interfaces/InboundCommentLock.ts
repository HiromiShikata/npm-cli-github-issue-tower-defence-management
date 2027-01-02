export interface InboundCommentLock {
  withLock<T>(lockKey: string, action: () => Promise<T>): Promise<T>;
}
