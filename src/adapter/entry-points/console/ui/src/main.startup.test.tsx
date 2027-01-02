import { createRoot } from 'react-dom/client';
import { redirectToStoredConsoleVersion } from '@/features/console/lib/consoleVersionStartup';

jest.mock('react-dom/client', () => ({
  createRoot: jest.fn(() => ({ render: jest.fn() })),
}));
jest.mock('@/features/console/hooks/consoleActionDelivery', () => ({
  hydrateConsoleActionQueue: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/features/console/lib/consoleReloadGate', () => ({
  consoleReloadGate: {},
}));
jest.mock('@/features/console/lib/consoleVersionSkew', () => ({
  wrapFetchWithVersionObserver: jest.fn((fetcher) => fetcher),
}));
jest.mock('@/features/console/lib/mermaidFramePreload', () => ({
  preloadMermaidFrame: jest.fn(),
}));
jest.mock('@/features/console/lib/retiredAirplaneModeFlag', () => ({
  removeRetiredAirplaneModeFlag: jest.fn(),
}));
jest.mock('@/features/console/pages/ConsolePage', () => ({
  ConsolePage: () => null,
}));
jest.mock('@/features/console/lib/consoleVersionStartup', () => ({
  redirectToStoredConsoleVersion: jest.fn(),
}));

describe('console startup version redirect', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = '<div id="root"></div>';
    window.fetch = jest.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does not create the root when a stored version redirects', () => {
    jest.mocked(redirectToStoredConsoleVersion).mockReturnValueOnce(true);

    jest.isolateModules(() => {
      require('./main');
    });

    expect(redirectToStoredConsoleVersion).toHaveBeenCalledWith(window);
    expect(createRoot).not.toHaveBeenCalled();
  });

  it('creates the root when the stored version does not redirect', async () => {
    jest.mocked(redirectToStoredConsoleVersion).mockReturnValueOnce(false);

    jest.isolateModules(() => {
      require('./main');
    });
    await Promise.resolve();

    expect(redirectToStoredConsoleVersion).toHaveBeenCalledWith(window);
    expect(createRoot).toHaveBeenCalledTimes(1);
  });
});
