import { createRoot } from 'react-dom/client';
import { hydrateConsoleActionQueue } from '@/features/console/hooks/consoleActionDelivery';

const warmConsoleOpenedItemMedia = jest.fn();

jest.mock('react-dom/client', () => ({
  createRoot: jest.fn(() => ({ render: jest.fn() })),
}));
jest.mock('@/features/console/hooks/consoleActionDelivery', () => ({
  hydrateConsoleActionQueue: jest.fn(),
}));
jest.mock(
  '@/features/console/lib/consoleOpenedItemMediaRecord',
  () => ({
    warmConsoleOpenedItemMedia,
  }),
  { virtual: true },
);
jest.mock('@/features/console/lib/consoleReloadGate', () => ({
  consoleReloadGate: {},
}));
jest.mock('@/features/console/lib/consoleVersionSkew', () => ({
  wrapFetchWithVersionObserver: jest.fn((fetcher) => fetcher),
}));
jest.mock('@/features/console/lib/consoleStoredListsPreload', () => ({
  startConsoleStoredListsPreload: jest.fn(),
}));
jest.mock('@/features/console/lib/retiredAirplaneModeFlag', () => ({
  removeRetiredAirplaneModeFlag: jest.fn(),
}));
jest.mock('@/features/console/lib/mermaidFramePreload', () => ({
  preloadMermaidFrame: jest.fn(),
}));
jest.mock('@/features/console/pages/ConsolePage', () => ({
  ConsolePage: () => null,
}));

describe('console startup opened item media warming', () => {
  it('warms the current page before rendering without waiting for warming', async () => {
    let resolveHydration: () => void = () => undefined;
    const hydration = new Promise<void>((resolve) => {
      resolveHydration = resolve;
    });
    jest.mocked(hydrateConsoleActionQueue).mockReturnValue(hydration);
    jest.mocked(warmConsoleOpenedItemMedia).mockImplementation(() => undefined);
    document.body.innerHTML = '<div id="root"></div>';
    window.fetch = jest.fn() as unknown as typeof fetch;
    (
      globalThis as { __CONSOLE_BUNDLE_VERSION__?: string }
    ).__CONSOLE_BUNDLE_VERSION__ = 'test';

    jest.isolateModules(() => {
      require('./main');
    });
    await Promise.resolve();

    expect(warmConsoleOpenedItemMedia).toHaveBeenCalledWith(
      window.localStorage,
      window.location.pathname + window.location.hash,
    );
    expect(createRoot).not.toHaveBeenCalled();

    resolveHydration();
    await hydration;
    await Promise.resolve();

    expect(createRoot).toHaveBeenCalledTimes(1);
  });
});
