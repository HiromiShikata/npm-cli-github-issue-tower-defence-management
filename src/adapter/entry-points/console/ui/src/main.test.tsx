import { createRoot } from 'react-dom/client';
import { hydrateConsoleActionQueue } from '@/features/console/hooks/consoleActionDelivery';

jest.mock('react-dom/client', () => ({
  createRoot: jest.fn(() => ({ render: jest.fn() })),
}));
jest.mock('@/features/console/hooks/consoleActionDelivery', () => ({
  hydrateConsoleActionQueue: jest.fn(),
}));
jest.mock('@/features/console/lib/consoleReloadGate', () => ({
  consoleReloadGate: {},
}));
jest.mock('@/features/console/lib/consoleVersionSkew', () => ({
  wrapFetchWithVersionObserver: jest.fn((fetcher) => fetcher),
}));
jest.mock('@/features/console/lib/retiredAirplaneModeFlag', () => ({
  removeRetiredAirplaneModeFlag: jest.fn(),
}));
jest.mock('@/features/console/pages/ConsolePage', () => ({
  ConsolePage: () => null,
}));

describe('console startup durable submit hydration', () => {
  it('logs a hydration failure and still renders the console so the failure is not silent', async () => {
    const hydrate = jest.mocked(hydrateConsoleActionQueue);
    hydrate.mockRejectedValue(new Error('IndexedDB unavailable at startup'));
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    document.body.innerHTML = '<div id="root"></div>';
    window.fetch = jest.fn() as unknown as typeof fetch;
    (
      globalThis as { __CONSOLE_BUNDLE_VERSION__?: string }
    ).__CONSOLE_BUNDLE_VERSION__ = 'test';

    jest.isolateModules(() => {
      require('./main');
    });
    await Promise.resolve();

    expect(consoleError).toHaveBeenCalledWith(
      'Failed to load the saved submits:',
      expect.objectContaining({ message: 'IndexedDB unavailable at startup' }),
    );
    expect(createRoot).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });
});
