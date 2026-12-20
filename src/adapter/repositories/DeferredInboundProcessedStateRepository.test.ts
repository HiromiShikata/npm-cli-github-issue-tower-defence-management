import type { InboundProcessedStateRepository } from '../../domain/usecases/adapter-interfaces/InboundProcessedStateRepository';
import { DeferredInboundProcessedStateRepository } from './DeferredInboundProcessedStateRepository';

class InMemoryInboundProcessedStateRepository implements InboundProcessedStateRepository {
  readonly processedKeys = new Set<string>();
  readonly markProcessedCalls: string[][] = [];
  markProcessedError: Error | null = null;

  async isProcessed(messageKey: string): Promise<boolean> {
    return this.processedKeys.has(messageKey);
  }

  async markProcessed(messageKeys: string[]): Promise<void> {
    if (this.markProcessedError !== null) throw this.markProcessedError;
    this.markProcessedCalls.push(messageKeys);
    for (const messageKey of messageKeys) this.processedKeys.add(messageKey);
  }
}

describe('DeferredInboundProcessedStateRepository', () => {
  it.each([
    { key: 'real-key', expected: true, marked: false },
    { key: 'session-key', expected: true, marked: true },
    { key: 'unknown-key', expected: false, marked: false },
  ])(
    'resolves processed status for $key',
    async ({ key, expected, marked }) => {
      const real = new InMemoryInboundProcessedStateRepository();
      real.processedKeys.add('real-key');
      const repository = new DeferredInboundProcessedStateRepository(real);
      if (marked) await repository.markProcessed([key]);

      await expect(repository.isProcessed(key)).resolves.toBe(expected);
    },
  );

  it('buffers unique keys and flushes them once in first-marked order', async () => {
    const real = new InMemoryInboundProcessedStateRepository();
    const repository = new DeferredInboundProcessedStateRepository(real);

    await repository.markProcessed(['first', 'second']);
    await repository.markProcessed(['second', 'third']);
    expect(real.markProcessedCalls).toEqual([]);

    await repository.flush();
    expect(real.markProcessedCalls).toEqual([['first', 'second', 'third']]);
    await repository.flush();
    expect(real.markProcessedCalls).toEqual([['first', 'second', 'third']]);
  });

  it('writes inbound keys immediately and buffers other keys until flush', async () => {
    const real = new InMemoryInboundProcessedStateRepository();
    const repository = new DeferredInboundProcessedStateRepository(real);

    await repository.markProcessed(['inbound-immediate', 'buffered']);

    expect(real.markProcessedCalls).toEqual([['inbound-immediate']]);
    await expect(repository.isProcessed('inbound-immediate')).resolves.toBe(
      true,
    );
    await expect(repository.isProcessed('buffered')).resolves.toBe(true);

    await repository.flush();

    expect(real.markProcessedCalls).toEqual([
      ['inbound-immediate'],
      ['buffered'],
    ]);
  });

  it('keeps buffered keys when the real repository rejects during flush', async () => {
    const real = new InMemoryInboundProcessedStateRepository();
    const failure = new Error('persist failed');
    real.markProcessedError = failure;
    const repository = new DeferredInboundProcessedStateRepository(real);
    await repository.markProcessed(['first', 'second']);

    await expect(repository.flush()).rejects.toBe(failure);
    real.markProcessedError = null;
    await repository.flush();

    expect(real.markProcessedCalls).toEqual([['first', 'second']]);
  });
});
