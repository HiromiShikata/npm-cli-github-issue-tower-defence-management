import { createConsoleReloadGate } from './consoleVersionSkew';

describe('createConsoleReloadGate synchronous reload results', () => {
  beforeEach(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it.each([
    { name: 'void', result: undefined },
    { name: 'true', result: true },
    { name: 'false', result: false },
  ])(
    'does not call reload again after a synchronous $name result',
    ({ result }) => {
      const reload = jest.fn(() => result);
      const gate = createConsoleReloadGate(reload);

      gate.requestReload('9.9.9');
      document.dispatchEvent(new Event('visibilitychange'));
      gate.setUnsentInput(true);
      gate.setUnsentInput(false);
      const release = gate.beginBusy();
      release();

      expect(reload).toHaveBeenCalledTimes(1);
    },
  );
});
