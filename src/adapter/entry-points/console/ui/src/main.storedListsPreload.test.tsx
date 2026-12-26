import { createRoot } from 'react-dom/client';
import { startConsoleStoredListsPreload } from '@/features/console/lib/consoleStoredListsPreload';

jest.mock('react-dom/client', () => ({
  createRoot: jest.fn(() => ({ render: jest.fn() })),
}));
jest.mock('@/features/console/hooks/consoleActionDelivery', () => ({
  hydrateConsoleActionQueue: jest.fn(() => Promise.resolve()),
}));
jest.mock('@/features/console/lib/consoleReloadGate', () => ({
  consoleReloadGate: {},
}));
jest.mock('@/features/console/lib/consoleStoredListsPreload', () => ({
  startConsoleStoredListsPreload: jest.fn(),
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
  ConsolePage: jest.fn(() => null),
}));

describe('console stored lists preload startup', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = '<div id="root"></div>';
    window.fetch = jest.fn() as unknown as typeof fetch;
    window.history.pushState({}, '', '/');
  });

  it('starts the preload before rendering a project pull requests page', async () => {
    window.history.pushState({}, '', '/projects/acme/prs');

    jest.isolateModules(() => {
      require('./main');
    });
    await Promise.resolve();

    const root = jest.mocked(createRoot).mock.results[0]?.value as {
      render: jest.Mock;
    };
    expect(startConsoleStoredListsPreload).toHaveBeenCalledTimes(1);
    expect(startConsoleStoredListsPreload).toHaveBeenCalledWith(
      '/projects/acme/prs',
    );
    expect(
      jest.mocked(startConsoleStoredListsPreload).mock.invocationCallOrder[0],
    ).toBeLessThan(root.render.mock.invocationCallOrder[0]);
    expect(createRoot).toHaveBeenCalledTimes(1);
  });

  it('starts the preload for the root page', async () => {
    jest.isolateModules(() => {
      require('./main');
    });
    await Promise.resolve();

    expect(startConsoleStoredListsPreload).toHaveBeenCalledTimes(1);
    expect(startConsoleStoredListsPreload).toHaveBeenCalledWith('/');
  });
});
