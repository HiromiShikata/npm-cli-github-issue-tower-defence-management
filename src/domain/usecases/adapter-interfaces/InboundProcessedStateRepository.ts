export interface InboundProcessedStateRepository {
  isProcessed(messageKey: string): Promise<boolean>;
  markProcessed(messageKeys: string[]): Promise<void>;
}
