import { describe, expect, it, vi } from 'vitest';
import { createSyncWorkerMessageHandler } from './syncWorkerMessageHandle';
import type { SyncWorkerStartMessage } from './syncWorkerStartMessage';

const validMessage: SyncWorkerStartMessage = {
  kind: 'start',
  pjcode: 'demo',
  baseUrl: 'https://console.test',
};

describe('createSyncWorkerMessageHandler', () => {
  it.each([
    [validMessage, true],
    [{ kind: 'start', pjcode: '', baseUrl: validMessage.baseUrl }, false],
    [
      {
        kind: 'stop',
        pjcode: validMessage.pjcode,
        baseUrl: validMessage.baseUrl,
      },
      false,
    ],
    [undefined, false],
  ])('starts only for a valid start message: %j', (data, shouldStart) => {
    const startProjectSync = vi.fn<
      (message: SyncWorkerStartMessage) => Promise<void>
    >(() => Promise.resolve());
    const reportError = vi.fn();
    const handle = createSyncWorkerMessageHandler({
      startProjectSync,
      reportError,
    });

    handle({ data });

    expect(startProjectSync).toHaveBeenCalledTimes(shouldStart ? 1 : 0);
    if (shouldStart)
      expect(startProjectSync).toHaveBeenCalledWith(validMessage);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('reports a rejected start without throwing from the event handler', async () => {
    const failure = new Error('start failed');
    const startProjectSync = vi.fn(() => Promise.reject(failure));
    const reportError = vi.fn();
    const handle = createSyncWorkerMessageHandler({
      startProjectSync,
      reportError,
    });

    handle({ data: validMessage });
    await Promise.resolve();

    expect(reportError).toHaveBeenCalledWith(failure);
  });
});
