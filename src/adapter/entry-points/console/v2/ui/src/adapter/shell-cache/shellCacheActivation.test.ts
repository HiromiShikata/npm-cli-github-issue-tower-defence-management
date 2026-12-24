import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const activationScriptPath = fileURLToPath(
  new URL('../../../public/shell-cache-activation.js', import.meta.url),
);

describe('shell-cache-activation.js', () => {
  it.each([
    {
      name: 'only the requester is listed',
      requesterId: 'requester',
      clients: [{ id: 'requester', type: 'window' }],
      expectedSkipWaitingCalls: 1,
      expectedMatchAllOptions: { type: 'window', includeUncontrolled: true },
    },
    {
      name: 'the requester and another window client are listed',
      requesterId: 'requester',
      clients: [
        { id: 'requester', type: 'window' },
        { id: 'other-window', type: 'window' },
      ],
      expectedSkipWaitingCalls: 0,
      expectedMatchAllOptions: { type: 'window', includeUncontrolled: true },
    },
    {
      name: 'another window client only is listed',
      requesterId: 'requester',
      clients: [{ id: 'other-window', type: 'window' }],
      expectedSkipWaitingCalls: 0,
      expectedMatchAllOptions: { type: 'window', includeUncontrolled: true },
    },
    {
      name: 'a non-window client only is listed',
      requesterId: 'requester',
      clients: [{ id: 'worker-client', type: 'worker' }],
      expectedSkipWaitingCalls: 1,
      expectedMatchAllOptions: { type: 'window', includeUncontrolled: true },
    },
    {
      name: 'an unrelated message is received',
      requesterId: 'requester',
      clients: [],
      messageType: 'OTHER',
      expectedSkipWaitingCalls: 0,
      expectedMatchAllCalls: 0,
      expectedMatchAllOptions: undefined,
      expectedWaitUntilCalls: 0,
    },
  ])(
    'handles $name',
    async ({
      requesterId,
      clients,
      messageType = 'ACTIVATE_WAITING_WORKER_IF_NO_OPEN_PAGE',
      expectedSkipWaitingCalls,
      expectedMatchAllCalls = 1,
      expectedMatchAllOptions,
      expectedWaitUntilCalls = 1,
    }) => {
      const listeners: Record<string, (event: unknown) => void> = {};
      const skipWaiting = vi.fn();
      const matchAll = vi.fn().mockResolvedValue(clients);
      const self = {
        addEventListener: vi.fn(
          (type: string, handler: (event: unknown) => void) => {
            listeners[type] = handler;
          },
        ),
        skipWaiting,
        clients: { matchAll },
      };
      const script = await readFile(activationScriptPath, 'utf8');

      const context = createContext({ self });
      runInContext(script, context);
      const waitUntil = vi.fn();
      listeners.message({
        data: { type: messageType },
        source: { id: requesterId },
        waitUntil,
      });

      await waitUntil.mock.calls[0]?.[0];

      expect(waitUntil).toHaveBeenCalledTimes(expectedWaitUntilCalls);
      expect(matchAll).toHaveBeenCalledTimes(expectedMatchAllCalls);
      expect(matchAll.mock.calls[0]?.[0]).toEqual(expectedMatchAllOptions);
      expect(skipWaiting).toHaveBeenCalledTimes(expectedSkipWaitingCalls);
    },
  );
});
