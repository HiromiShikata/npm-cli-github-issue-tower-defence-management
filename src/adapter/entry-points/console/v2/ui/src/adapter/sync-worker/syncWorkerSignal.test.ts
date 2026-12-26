import { describe, expect, it } from 'vitest';
import type { SyncWorkerSignal } from './syncWorkerSignal';
import {
  combineSyncWorkerSignalSources,
  createScopeSyncWorkerSignalSource,
  forwardVisibleAgainToSyncWorker,
  parseSyncWorkerSignal,
} from './syncWorkerSignal';

describe('parseSyncWorkerSignal', () => {
  it.each([
    { input: null, expected: null },
    { input: undefined, expected: null },
    { input: 'online', expected: null },
    { input: 1, expected: null },
    { input: { kind: 'unknown' }, expected: null },
    { input: { kind: 'online', extra: true }, expected: { kind: 'online' } },
    {
      input: { kind: 'visibleAgain', extra: true },
      expected: { kind: 'visibleAgain' },
    },
    { input: { kind: 'online' }, expected: { kind: 'online' } },
    { input: { kind: 'visibleAgain' }, expected: { kind: 'visibleAgain' } },
  ])('parses $input', ({ input, expected }) => {
    expect(parseSyncWorkerSignal(input)).toEqual(expected);
  });
});

type ScopeEvent = { data?: unknown };

const createScope = () => {
  const handlers = new Map<
    'online' | 'message',
    Set<(event: ScopeEvent) => void>
  >();
  const scope = {
    addEventListener: (
      type: 'online' | 'message',
      handler: (event: ScopeEvent) => void,
    ) => {
      const typeHandlers = handlers.get(type) ?? new Set();
      typeHandlers.add(handler);
      handlers.set(type, typeHandlers);
    },
    removeEventListener: (
      type: 'online' | 'message',
      handler: (event: ScopeEvent) => void,
    ) => {
      handlers.get(type)?.delete(handler);
    },
    emit: (type: 'online' | 'message', event: ScopeEvent = {}) => {
      for (const handler of [...(handlers.get(type) ?? [])]) handler(event);
    },
    listenerCount: (type: 'online' | 'message') =>
      handlers.get(type)?.size ?? 0,
  };
  return scope;
};

describe('createScopeSyncWorkerSignalSource', () => {
  it('delivers online and parsed message signals and removes listeners on unsubscribe', () => {
    const scope = createScope();
    const source = createScopeSyncWorkerSignalSource(scope);
    const signals: SyncWorkerSignal[] = [];
    const unsubscribe = source.subscribe((signal) => signals.push(signal));
    scope.emit('online');
    scope.emit('message', { data: { kind: 'visibleAgain' } });
    scope.emit('message', { data: { kind: 'other' } });
    expect(signals).toEqual([{ kind: 'online' }, { kind: 'visibleAgain' }]);
    unsubscribe();
    expect(scope.listenerCount('online')).toBe(0);
    expect(scope.listenerCount('message')).toBe(0);
    scope.emit('online');
    expect(signals).toEqual([{ kind: 'online' }, { kind: 'visibleAgain' }]);
  });
});

describe('combineSyncWorkerSignalSources', () => {
  it('forwards signals from every source and unsubscribes all sources', () => {
    const handlers: Array<(signal: SyncWorkerSignal) => void> = [];
    const unsubscribed: number[] = [];
    const source = combineSyncWorkerSignalSources(
      [0, 1].map((sourceIndex) => ({
        subscribe: (handler: (signal: SyncWorkerSignal) => void) => {
          handlers.push(handler);
          return () => unsubscribed.push(sourceIndex);
        },
      })),
    );
    const signals: SyncWorkerSignal[] = [];
    const unsubscribe = source.subscribe((signal) => signals.push(signal));
    handlers[0]?.({ kind: 'online' });
    handlers[1]?.({ kind: 'operationQueued' });
    expect(signals).toEqual([{ kind: 'online' }, { kind: 'operationQueued' }]);
    unsubscribe();
    expect(unsubscribed).toEqual([0, 1]);
  });
});

describe('forwardVisibleAgainToSyncWorker', () => {
  it.each([
    {
      visibilityState: 'visible',
      expected: [{ kind: 'visibleAgain' as const }],
    },
    { visibilityState: 'hidden', expected: [] },
  ])(
    'forwards only a visible transition for $visibilityState',
    ({ visibilityState, expected }) => {
      const handlers = new Set<() => void>();
      const documentLike = {
        visibilityState,
        addEventListener: (_type: 'visibilitychange', handler: () => void) => {
          handlers.add(handler);
        },
      };
      const messages: SyncWorkerSignal[] = [];
      forwardVisibleAgainToSyncWorker(documentLike, {
        postMessage: (message) => messages.push(message),
      });
      for (const handler of handlers) handler();
      expect(messages).toEqual(expected);
    },
  );
});
