import type { InboundProcessedStateRepository } from '../../domain/usecases/adapter-interfaces/InboundProcessedStateRepository';

export class DeferredInboundProcessedStateRepository implements InboundProcessedStateRepository {
  private readonly bufferedKeys: string[] = [];

  constructor(private readonly real: InboundProcessedStateRepository) {}

  async isProcessed(messageKey: string): Promise<boolean> {
    return (
      this.bufferedKeys.includes(messageKey) ||
      (await this.real.isProcessed(messageKey))
    );
  }

  async markProcessed(messageKeys: string[]): Promise<void> {
    for (const messageKey of messageKeys) {
      if (!this.bufferedKeys.includes(messageKey))
        this.bufferedKeys.push(messageKey);
    }
  }

  async flush(): Promise<void> {
    if (this.bufferedKeys.length === 0) return;
    await this.real.markProcessed([...this.bufferedKeys]);
    this.bufferedKeys.length = 0;
  }
}
