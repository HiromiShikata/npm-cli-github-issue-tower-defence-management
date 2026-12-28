import { MessageChannel as NodeMessageChannel } from 'node:worker_threads';
import {
  protectConsoleImagesAndAwaitConfirmation,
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

describe('protectConsoleImagesAndAwaitConfirmation', () => {
  const originalMessageChannel = Object.getOwnPropertyDescriptor(
    globalThis,
    'MessageChannel',
  );

  beforeAll(() => {
    Object.defineProperty(globalThis, 'MessageChannel', {
      configurable: true,
      value: NodeMessageChannel,
    });
  });

  afterAll(() => {
    if (originalMessageChannel === undefined) {
      Reflect.deleteProperty(globalThis, 'MessageChannel');
    } else {
      Object.defineProperty(
        globalThis,
        'MessageChannel',
        originalMessageChannel,
      );
    }
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it('resolves only after the service worker confirms the protect message on the reply port', async () => {
    let replyPort: MessagePort | undefined;
    const postMessage = jest.fn(
      (_message: unknown, transfer: MessagePort[]) => {
        replyPort = transfer[0];
      },
    );
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ active: { postMessage } }) },
    });

    let confirmed = false;
    const sending = protectConsoleImagesAndAwaitConfirmation([
      '/api/img?url=a&itemUrl=b',
    ]).then(() => {
      confirmed = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(confirmed).toBe(false);

    replyPort?.postMessage({ type: 'console-image-protect-confirmed' });
    await sending;

    expect(confirmed).toBe(true);
  });
});
