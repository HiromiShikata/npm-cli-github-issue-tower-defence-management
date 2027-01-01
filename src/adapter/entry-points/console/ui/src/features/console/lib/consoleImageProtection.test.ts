import { MessageChannel, MessagePort } from 'node:worker_threads';

import {
  sendConsoleImageProtectionAdditionToServiceWorker,
  sendConsoleImageProtectionToServiceWorker,
} from './consoleImageProtection';

describe('sendConsoleImageProtectionToServiceWorker', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it('posts board protection with a reply port and returns the write result', async () => {
    const postMessage = jest.fn();
    postMessage.mockImplementation((_message, ports: MessagePort[]) => {
      ports[0].postMessage({ written: true });
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ active: { postMessage } }) },
    });

    await expect(
      sendConsoleImageProtectionToServiceWorker(
        ['/api/img?url=a&itemUrl=b', '/api/img?url=c&itemUrl=d'],
        [
          {
            boardKey: 'board-a',
            imageProxyUrls: [],
            releasedImageProxyUrls: [],
          },
        ],
      ),
    ).resolves.toBe(true);

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      {
        type: 'console-image-protect',
        imageProxyUrls: [],
        boardGroups: [
          {
            boardKey: 'board-a',
            imageProxyUrls: [],
            releasedImageProxyUrls: [],
          },
        ],
      },
      expect.any(Array),
    );
  });

  it('waits for the service worker to become ready before posting', async () => {
    const postMessage = jest.fn();
    let resolveReady: (registration: {
      active: { postMessage: jest.Mock };
    }) => void = () => undefined;
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        ready: new Promise((resolve) => {
          resolveReady = resolve;
        }),
      },
    });

    const sending = sendConsoleImageProtectionToServiceWorker(['/api/img?x']);
    await Promise.resolve();
    expect(postMessage).not.toHaveBeenCalled();
    resolveReady({ active: { postMessage } });
    await sending;

    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: 'navigator.serviceWorker is undefined', serviceWorker: undefined },
    {
      name: 'the registration has no active worker',
      serviceWorker: { ready: Promise.resolve({ active: null }) },
    },
  ])('resolves without posting when $name', async ({ serviceWorker }) => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: serviceWorker,
    });

    await expect(
      sendConsoleImageProtectionToServiceWorker(['/api/img?x']),
    ).resolves.toBe(false);
  });
});

describe('sendConsoleImageProtectionAdditionToServiceWorker', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it.each([
    {
      name: 'plain additions',
      groups: undefined,
      expected: {
        type: 'console-image-protect',
        addedImageProxyUrls: ['/api/img?url=a'],
      },
    },
    {
      name: 'board additions',
      groups: [
        {
          boardKey: 'board-a',
          imageProxyUrls: ['/api/img?url=a'],
          releasedImageProxyUrls: [],
        },
      ],
      expected: {
        type: 'console-image-protect',
        boardGroups: [
          {
            boardKey: 'board-a',
            imageProxyUrls: ['/api/img?url=a'],
            releasedImageProxyUrls: [],
          },
        ],
      },
    },
  ])(
    'posts $name using the additive message shape',
    async ({ groups, expected }) => {
      const postMessage = jest.fn();
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: { ready: Promise.resolve({ active: { postMessage } }) },
      });

      const result = await sendConsoleImageProtectionAdditionToServiceWorker(
        ['/api/img?url=a'],
        groups,
      );

      expect(result).toBe(groups === undefined ? false : true);

      expect(postMessage).toHaveBeenCalledWith(
        expected,
        ...(groups === undefined ? [] : [expect.any(Array)]),
      );
    },
  );
});
