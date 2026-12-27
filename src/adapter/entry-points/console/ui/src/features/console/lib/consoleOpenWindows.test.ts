import type { MessagePort } from 'node:worker_threads';

import { isOnlyConsoleWindowOpen } from './consoleOpenWindows';

type ServiceWorkerController = {
  postMessage: (message: unknown, transfer: Transferable[]) => void;
};

type ConsoleServiceWorkerContainer = {
  controller: ServiceWorkerController | null;
};

const createContainer = (
  postMessage: ServiceWorkerController['postMessage'],
): ConsoleServiceWorkerContainer => ({ controller: { postMessage } });

describe('isOnlyConsoleWindowOpen', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    ['without a service worker container', null],
    ['without a service worker controller', { controller: null }],
  ])('returns false %s', async (_description, container) => {
    await expect(
      isOnlyConsoleWindowOpen(
        container as ConsoleServiceWorkerContainer | null,
      ),
    ).resolves.toBe(false);
  });

  it('posts the window count request and resolves true for one window', async () => {
    const postMessage = jest.fn(
      (_message: unknown, transfer: Transferable[]) => {
        (transfer[0] as MessagePort).postMessage({ count: 1 });
      },
    );

    await expect(
      isOnlyConsoleWindowOpen(createContainer(postMessage)),
    ).resolves.toBe(true);

    expect(postMessage).toHaveBeenCalledWith(
      { type: 'console-window-count' },
      expect.any(Array),
    );
    expect(postMessage.mock.calls[0][1]).toHaveLength(1);
  });

  it.each([0, 2, '1', null])(
    'resolves false for a window-count reply of %p',
    async (count) => {
      const postMessage = jest.fn(
        (_message: unknown, transfer: Transferable[]) => {
          (transfer[0] as MessagePort).postMessage({ count });
        },
      );

      await expect(
        isOnlyConsoleWindowOpen(createContainer(postMessage)),
      ).resolves.toBe(false);
    },
  );

  it('resolves false when the service worker does not reply within three seconds', async () => {
    jest.useFakeTimers();
    const postMessage = jest.fn();
    const result = isOnlyConsoleWindowOpen(createContainer(postMessage));

    await jest.advanceTimersByTimeAsync(3000);

    await expect(result).resolves.toBe(false);
  });
});
