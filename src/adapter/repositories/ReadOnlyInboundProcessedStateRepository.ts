import type { InboundProcessedStateRepository } from '../../domain/usecases/adapter-interfaces/InboundProcessedStateRepository';
export class ReadOnlyInboundProcessedStateRepository implements InboundProcessedStateRepository {
  constructor(private readonly reader: InboundProcessedStateRepository) {}
  isProcessed(messageKey: string): Promise<boolean> {
    return this.reader.isProcessed(messageKey);
  }
  async markProcessed(_messageKeys: string[]): Promise<void> {}
}
