import { MessageChannel as NodeMessageChannel } from 'node:worker_threads';

import {
  sendConsoleImageProtectionAdditionToServiceWorker,
  sendConsoleImageProtectionToServiceWorker,
} from './consoleImageProtection';

describe('sendConsoleImageProtectionToServiceWorker', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it('posts the protect message to the active service worker once it is ready', async () => {
    const postMessage = jest.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ active: { postMessage } }) },
    });

    await sendConsoleImageProtectionToServiceWorker([
      '/api/img?url=a&itemUrl=b',
      '/api/img?url=c&itemUrl=d',
    ]);

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({
      type: 'console-image-protect',
      imageProxyUrls: ['/api/img?url=a&itemUrl=b', '/api/img?url=c&itemUrl=d'],
    });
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
    ).resolves.toBeUndefined();
  });
});

describe('sendConsoleImageProtectionToServiceWorker with board groups', () => {
  const boardGroups = [
    {
      boardKey: 'board-a',
      imageProxyUrls: ['/api/img?url=a'],
      releasedImageProxyUrls: [],
    },
  ];
  const originalMessageChannel = globalThis.MessageChannel;

  beforeAll(() => {
    Object.defineProperty(globalThis, 'MessageChannel', {
      configurable: true,
      writable: true,
      value: NodeMessageChannel,
    });
  });

  afterAll(() => {
    Object.defineProperty(globalThis, 'MessageChannel', {
      configurable: true,
      writable: true,
      value: originalMessageChannel,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it.each([{ written: true }, { written: false }])(
    'posts board protection with a reply port and returns written $written',
    async ({ written }) => {
      const postMessage = jest.fn((_message: unknown, ports: MessagePort[]) => {
        ports[0].postMessage({ written });
      });
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: { ready: Promise.resolve({ active: { postMessage } }) },
      });

      await expect(
        sendConsoleImageProtectionToServiceWorker(
          ['/api/img?url=a'],
          boardGroups,
        ),
      ).resolves.toBe(written);

      expect(postMessage).toHaveBeenCalledWith(
        {
          type: 'console-image-protect',
          imageProxyUrls: ['/api/img?url=a'],
          boardGroups,
        },
        [expect.anything()],
      );
    },
  );

  it('reports the boards as unwritten when there is no active worker', async () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ active: null }) },
    });

    await expect(
      sendConsoleImageProtectionToServiceWorker(
        ['/api/img?url=a'],
        boardGroups,
      ),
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

      await sendConsoleImageProtectionAdditionToServiceWorker(
        ['/api/img?url=a'],
        groups,
      );

      expect(postMessage).toHaveBeenCalledWith(expected);
    },
  );
});
