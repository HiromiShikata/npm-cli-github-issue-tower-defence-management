import {
  type MessagePort,
  MessageChannel as NodeMessageChannel,
} from 'node:worker_threads';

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

const originalMessageChannel = globalThis.MessageChannel;

describe('isOnlyConsoleWindowOpen', () => {
  beforeAll(() => {
    globalThis.MessageChannel =
      NodeMessageChannel as unknown as typeof MessageChannel;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(() => {
    globalThis.MessageChannel = originalMessageChannel;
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
        const replyPort = transfer[0] as MessagePort;
        replyPort.postMessage({ count: 1 });
        replyPort.close();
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
          const replyPort = transfer[0] as MessagePort;
          replyPort.postMessage({ count });
          replyPort.close();
        },
      );

      await expect(
        isOnlyConsoleWindowOpen(createContainer(postMessage)),
      ).resolves.toBe(false);
    },
  );

  it('resolves false when the service worker does not reply within three seconds', async () => {
    jest.useFakeTimers();
    let requestPort: MessagePort | null = null;
    const postMessage = jest.fn(
      (_message: unknown, transfer: Transferable[]) => {
        requestPort = transfer[0] as MessagePort;
      },
    );
    const result = isOnlyConsoleWindowOpen(createContainer(postMessage));

    await jest.advanceTimersByTimeAsync(3000);

    await expect(result).resolves.toBe(false);
    (requestPort as MessagePort | null)?.close();
  });

  it('resolves false and warns when posting the window count request throws', async () => {
    const cause = new Error('postMessage failed');
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    let requestPort: MessagePort | null = null;
    const postMessage = jest.fn(
      (_message: unknown, transfer: Transferable[]) => {
        requestPort = transfer[0] as MessagePort;
        throw cause;
      },
    );

    await expect(
      isOnlyConsoleWindowOpen(createContainer(postMessage)),
    ).resolves.toBe(false);

    expect(warn).toHaveBeenCalledWith(cause);
    (requestPort as MessagePort | null)?.close();
    warn.mockRestore();
  });
});
