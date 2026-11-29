import { consoleReloadGate } from './consoleReloadGate';
import { VERSION_RELOAD_ATTEMPT_STORAGE_KEY } from './consoleVersionSkew';

describe('consoleReloadGate', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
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
