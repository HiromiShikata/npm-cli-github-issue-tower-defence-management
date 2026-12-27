import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueuedPendingOperationSignalSource } from './queuedPendingOperationSignalSource';

const subscriptions: Array<{
  next: (operations: readonly { operationId: string; state: string }[]) => void;
  error: (error: unknown) => void;
  unsubscribe: ReturnType<typeof vi.fn>;
}> = [];

vi.mock('dexie', () => ({
  liveQuery: (query: () => Promise<unknown>) => ({
    subscribe: (observer: {
      next: (
        operations: readonly { operationId: string; state: string }[],
      ) => void;
      error: (error: unknown) => void;
    }) => {
      void query().then((operations) => {
        observer.next(
          operations as readonly { operationId: string; state: string }[],
        );
      });
      const subscription = { ...observer, unsubscribe: vi.fn() };
      subscriptions.push(subscription);
      return subscription;
    },
  }),
}));

afterEach(() => {
  subscriptions.length = 0;
  vi.restoreAllMocks();
});

describe('createQueuedPendingOperationSignalSource', () => {
  it('emits for a queued operation already present at subscribe time', async () => {
    const source = createQueuedPendingOperationSignalSource(async () => [
      { operationId: 'operation-a', state: 'Queued' },
    ]);
    const signals: string[] = [];
    source.subscribe(() => signals.push('operationQueued'));
    await Promise.resolve();
    expect(signals).toEqual(['operationQueued']);
  });

  it('emits once for each newly observed queued operation and stops after unsubscribe', () => {
    const listPendingOperations = vi.fn(async () => []);
    const signals: string[] = [];
    const unsubscribe = createQueuedPendingOperationSignalSource(
      listPendingOperations,
    ).subscribe(() => signals.push('operationQueued'));
    const subscription = subscriptions[0];
    subscription?.next([{ operationId: 'operation-a', state: 'Queued' }]);
    subscription?.next([{ operationId: 'operation-a', state: 'Queued' }]);
    subscription?.next([
      { operationId: 'operation-a', state: 'Queued' },
      { operationId: 'operation-b', state: 'Sending' },
      { operationId: 'operation-c', state: 'Queued' },
    ]);
    subscription?.next([{ operationId: 'operation-a', state: 'Queued' }]);
    expect(signals).toEqual(['operationQueued', 'operationQueued']);
    unsubscribe();
    expect(subscription?.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('reports live query errors without swallowing them', () => {
    const error = new Error('database unavailable');
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    createQueuedPendingOperationSignalSource(async () => []).subscribe(
      () => undefined,
    );
    subscriptions[0]?.error(error);
    expect(consoleError).toHaveBeenCalledWith(error);
  });
});
