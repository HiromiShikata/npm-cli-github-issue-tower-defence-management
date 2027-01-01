import { MessageChannel as NodeMessageChannel } from 'node:worker_threads';
import { VERSION_RELOAD_ATTEMPT_STORAGE_KEY } from './consoleVersionSkew';

type Reply = { updated: boolean; current: boolean };
type Controller = { postMessage: jest.Mock };

const installMeta = (value: string | null): void => {
  document.head.innerHTML = value === null ? '' : `<meta name="console-feature-flags" content='${value}'>`;
};

const installController = (reply: Reply): Controller => {
  const controller: Controller = {
    postMessage: jest.fn((_message: unknown, transfer: unknown[]) => {
      (transfer[0] as { postMessage: (value: Reply) => void }).postMessage(reply);
    }),
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { controller },
  });
  return controller;
};

const loadGate = async () => {
  jest.resetModules();
  return (await import('./consoleReloadGate')).consoleReloadGate;
};

beforeAll(() => {
  Object.assign(globalThis, { MessageChannel: NodeMessageChannel });
});

beforeEach(() => {
  window.sessionStorage.clear();
  document.head.innerHTML = '';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'hidden',
  });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker');
  document.head.innerHTML = '';
});

describe('console reload gate without cached-first metadata', () => {
  it.each([null, '{"consoleCachedFirstNavigation":false}'])(
    'reloads immediately when the metadata is %s',
    async (metadata) => {
      installMeta(metadata);
      const controller = installController({ updated: false, current: false });
      const gate = await loadGate();
      gate.requestReload('9.9.9');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(controller.postMessage).not.toHaveBeenCalled();
      expect(window.sessionStorage.getItem(VERSION_RELOAD_ATTEMPT_STORAGE_KEY)).toBe(
        `${__CONSOLE_BUNDLE_VERSION__}->9.9.9`,
      );
    },
  );

  it('does not reload twice after the first boolean reload result', async () => {
    installMeta(null);
    const gate = await loadGate();
    gate.requestReload('9.9.9');
    await new Promise((resolve) => setTimeout(resolve, 50));
    gate.requestReload('9.9.9');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(window.sessionStorage.getItem(VERSION_RELOAD_ATTEMPT_STORAGE_KEY)).toBe(
      `${__CONSOLE_BUNDLE_VERSION__}->9.9.9`,
    );
  });
});

describe('console reload gate with cached-first metadata', () => {
  it('refreshes the controlling shell and reloads only when it reports current', async () => {
    installMeta('{"consoleCachedFirstNavigation":true}');
    const controller = installController({ updated: false, current: true });
    const gate = await loadGate();
    gate.requestReload('9.9.9');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(controller.postMessage).toHaveBeenCalledWith(
      { type: 'refresh-console-shell' },
      expect.any(Array),
    );
    expect(window.sessionStorage.getItem(VERSION_RELOAD_ATTEMPT_STORAGE_KEY)).toBe(
      `${__CONSOLE_BUNDLE_VERSION__}->9.9.9`,
    );
  });

  it('does not reload when the refreshed shell is not current', async () => {
    installMeta('{"consoleCachedFirstNavigation":true}');
    installController({ updated: false, current: false });
    const gate = await loadGate();
    gate.requestReload('9.9.9');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(window.sessionStorage.getItem(VERSION_RELOAD_ATTEMPT_STORAGE_KEY)).toBeNull();
  });
});
