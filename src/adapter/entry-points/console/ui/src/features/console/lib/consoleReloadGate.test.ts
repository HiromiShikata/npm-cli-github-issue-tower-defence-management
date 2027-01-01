import { MessageChannel as NodeMessageChannel } from 'node:worker_threads';
import { consoleReloadGate } from './consoleReloadGate';
import { VERSION_RELOAD_ATTEMPT_STORAGE_KEY } from './consoleVersionSkew';

describe('consoleReloadGate', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    Reflect.deleteProperty(globalThis, '__CONSOLE_FEATURE_FLAGS__');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('defers the version reload until the last busy hold is released', () => {
    const release = consoleReloadGate.beginBusy();

    consoleReloadGate.requestReload('9.9.9');
    expect(
      window.sessionStorage.getItem(VERSION_RELOAD_ATTEMPT_STORAGE_KEY),
    ).toBeNull();

    release();
    expect(
      window.sessionStorage.getItem(VERSION_RELOAD_ATTEMPT_STORAGE_KEY),
    ).toBe(`${__CONSOLE_BUNDLE_VERSION__}->9.9.9`);
  });
});

type RefreshReply = { updated: boolean; current: boolean };
type ReplyPort = { postMessage: (message: unknown) => void; close: () => void };
type ControllerMock = { postMessage: jest.Mock };

const RELOAD_ATTEMPT_PAIR = `${__CONSOLE_BUNDLE_VERSION__}->9.9.9`;
let transferredPorts: ReplyPort[] = [];

const installServiceWorkerController = (controller: unknown): void => {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { controller },
  });
};

const replyingController = (reply: RefreshReply): ControllerMock => ({
  postMessage: jest.fn((_message: unknown, transfer: unknown[]) => {
    const port = transfer[0] as ReplyPort;
    transferredPorts.push(port);
    port.postMessage(reply);
  }),
});

const silentController = (): ControllerMock => ({
  postMessage: jest.fn((_message: unknown, transfer: unknown[]) => {
    transferredPorts.push(transfer[0] as ReplyPort);
  }),
});

const loadFreshConsoleReloadGate = async () => {
  jest.resetModules();
  const freshModule = await import('./consoleReloadGate');
  return freshModule.consoleReloadGate;
};

const waitForReply = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 50));

const reloadAttemptStored = (): string | null =>
  window.sessionStorage.getItem(VERSION_RELOAD_ATTEMPT_STORAGE_KEY);

describe('consoleReloadGate asks the controlling shell before a version reload', () => {
  beforeAll(() => {
    if (typeof globalThis.MessageChannel === 'undefined') {
      Object.assign(globalThis, { MessageChannel: NodeMessageChannel });
    }
  });

  beforeEach(() => {
    window.sessionStorage.clear();
    Reflect.deleteProperty(globalThis, '__CONSOLE_FEATURE_FLAGS__');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    Reflect.deleteProperty(globalThis, '__CONSOLE_FEATURE_FLAGS__');
    Reflect.deleteProperty(document, 'visibilityState');
    Reflect.deleteProperty(navigator, 'serviceWorker');
    for (const port of transferredPorts) {
      port.close();
    }
    transferredPorts = [];
  });

  it('uses the cached-first path when consoleCachedFirstNavigation is enabled', async () => {
    document.head.innerHTML =
      `<meta name="console-feature-flags" content='{"consoleCachedFirstNavigation":true}'>`;
    installServiceWorkerController(
      replyingController({ updated: false, current: false }),
    );
    const gate = await loadFreshConsoleReloadGate();

    gate.requestReload('9.9.9');
    await waitForReply();

    expect(reloadAttemptStored()).toBeNull();
  });

  it('uses the network-first path when consoleCachedFirstNavigation is explicitly false', async () => {
    Object.assign(globalThis, {
      __CONSOLE_FEATURE_FLAGS__: { consoleCachedFirstNavigation: false },
    });
    installServiceWorkerController(
      replyingController({ updated: false, current: false }),
    );
    const gate = await loadFreshConsoleReloadGate();

    gate.requestReload('9.9.9');
    await waitForReply();

    expect(reloadAttemptStored()).toBe(RELOAD_ATTEMPT_PAIR);
  });

  it.each([
    {
      name: 'the saved shell is current',
      reply: { updated: false, current: true },
    },
    {
      name: 'the shell was just replaced and is current',
      reply: { updated: true, current: true },
    },
  ])(
    'reloads when the controlling shell replies that it is current, $name',
    async ({ reply }) => {
      installServiceWorkerController(replyingController(reply));
      const gate = await loadFreshConsoleReloadGate();

      gate.requestReload('9.9.9');
      await waitForReply();

      expect(reloadAttemptStored()).toBe(RELOAD_ATTEMPT_PAIR);
    },
  );

  it.each([
    {
      name: 'the saved shell is not current',
      reply: { updated: false, current: false },
    },
    {
      name: 'the shell was replaced but is not current',
      reply: { updated: true, current: false },
    },
  ])(
    'does not reload when the controlling shell replies $name',
    async ({ reply }) => {
      installServiceWorkerController(replyingController(reply));
      const gate = await loadFreshConsoleReloadGate();

      gate.requestReload('9.9.9');
      await waitForReply();

      expect(reloadAttemptStored()).toBeNull();
    },
  );

  it('tries the reload again on the next detection after a reply that is not current', async () => {
    installServiceWorkerController(
      replyingController({ updated: false, current: false }),
    );
    const gate = await loadFreshConsoleReloadGate();
    gate.requestReload('9.9.9');
    await waitForReply();
    expect(reloadAttemptStored()).toBeNull();

    installServiceWorkerController(
      replyingController({ updated: false, current: true }),
    );
    gate.requestReload('9.9.9');
    await waitForReply();

    expect(reloadAttemptStored()).toBe(RELOAD_ATTEMPT_PAIR);
  });

  it('does not reload when the controlling shell gives no reply within 20 seconds, and tries again on the next detection', async () => {
    installServiceWorkerController(silentController());
    const gate = await loadFreshConsoleReloadGate();
    jest.useFakeTimers();
    gate.requestReload('9.9.9');
    jest.advanceTimersByTime(20000);
    jest.useRealTimers();
    expect(reloadAttemptStored()).toBeNull();

    installServiceWorkerController(
      replyingController({ updated: false, current: true }),
    );
    gate.requestReload('9.9.9');
    await waitForReply();

    expect(reloadAttemptStored()).toBe(RELOAD_ATTEMPT_PAIR);
  });

  it.each([
    {
      name: 'no service worker object is present',
      install: () => {
        Reflect.deleteProperty(navigator, 'serviceWorker');
      },
    },
    {
      name: 'the page has no controlling service worker',
      install: () => {
        installServiceWorkerController(null);
      },
    },
  ])('reloads as before when $name', async ({ install }) => {
    install();
    const gate = await loadFreshConsoleReloadGate();

    gate.requestReload('9.9.9');
    await waitForReply();

    expect(reloadAttemptStored()).toBe(RELOAD_ATTEMPT_PAIR);
  });
});
