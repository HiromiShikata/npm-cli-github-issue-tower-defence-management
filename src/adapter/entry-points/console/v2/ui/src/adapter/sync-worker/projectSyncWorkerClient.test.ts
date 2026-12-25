import { describe, expect, it } from 'vitest';
import { startProjectSyncWorkerClient } from './projectSyncWorkerClient';
import type {
  SyncWorkerSignal,
  SyncWorkerSignalSource,
} from './syncWorkerSignal';

const createSignalSource = () => {
  let handler: ((signal: SyncWorkerSignal) => void) | null = null;
  const source: SyncWorkerSignalSource & {
    emit: (signal: SyncWorkerSignal) => void;
    unsubscribed: boolean;
  } = {
    unsubscribed: false,
    subscribe: (next) => {
      handler = next;
      return () => {
        source.unsubscribed = true;
        handler = null;
      };
    },
    emit: (signal) => handler?.(signal),
  };
  return source;
};

describe('startProjectSyncWorkerClient', () => {
  it('starts one worker, forwards every signal, and stops it with the subscription', () => {
    const messages: unknown[] = [];
    let terminated = 0;
    const signalSource = createSignalSource();
    const client = startProjectSyncWorkerClient({
      pjcode: 'P',
      signalSource,
      createWorker: () => ({
        postMessage: (message: unknown) => messages.push(message),
        terminate: () => {
          terminated += 1;
        },
      }),
    });
    signalSource.emit({ kind: 'online' });
    signalSource.emit({ kind: 'visibleAgain' });
    expect(messages).toEqual([
      { kind: 'start', pjcode: 'P' },
      { kind: 'online' },
      { kind: 'visibleAgain' },
    ]);
    client.stop();
    expect(signalSource.unsubscribed).toBe(true);
    expect(terminated).toBe(1);
  });
});
