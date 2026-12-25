import { createRoot } from 'react-dom/client';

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
  redirectToStoredConsoleVersion: jest.fn(() => {
    if (
      window.localStorage.getItem('tdpm-console-version') === 'v2' &&
      window.location.pathname === '/projects/acme/prs'
    ) {
      window.location.replace('/v2/projects/acme/prs');
      return true;
    }
    return false;
  }),
}));

describe('console startup version redirect', () => {
  const originalLocation = window.location;

  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    document.body.innerHTML = '<div id="root"></div>';
    window.fetch = jest.fn() as unknown as typeof fetch;
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    jest.restoreAllMocks();
  });

  it('redirects before creating the root when V2 is stored', () => {
    const replace = jest.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, pathname: '/projects/acme/prs', replace },
    });
    localStorage.setItem('tdpm-console-version', 'v2');

    jest.isolateModules(() => {
      require('./main');
    });

    expect(replace).toHaveBeenCalledWith('/v2/projects/acme/prs');
    expect(createRoot).not.toHaveBeenCalled();
  });

  it('creates the root when no version is stored', async () => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, pathname: '/projects/acme/prs' },
    });

    jest.isolateModules(() => {
      require('./main');
    });
    await Promise.resolve();

    expect(createRoot).toHaveBeenCalledTimes(1);
  });
});
