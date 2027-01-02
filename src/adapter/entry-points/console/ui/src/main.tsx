import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { hydrateConsoleActionQueue } from '@/features/console/hooks/consoleActionDelivery';
import { warmConsoleOpenedItemMedia } from '@/features/console/lib/consoleOpenedItemMediaRecord';
import { closeConsoleSyncNotificationsWhenReady } from '@/features/console/lib/consolePushSync';
import { consoleReloadGate } from '@/features/console/lib/consoleReloadGate';
import { startConsoleStoredListsPreload } from '@/features/console/lib/consoleStoredListsPreload';
import { wrapFetchWithVersionObserver } from '@/features/console/lib/consoleVersionSkew';
import { redirectToStoredConsoleVersion } from '@/features/console/lib/consoleVersionStartup';
import { preloadMermaidFrame } from '@/features/console/lib/mermaidFramePreload';
import { removeRetiredAirplaneModeFlag } from '@/features/console/lib/retiredAirplaneModeFlag';
import { ConsolePage } from '@/features/console/pages/ConsolePage';
import './index.css';

if (!redirectToStoredConsoleVersion(window)) {
  startConsoleV1();
}

function startConsoleV1(): void {
  warmConsoleOpenedItemMedia(
    window.localStorage,
    window.location.pathname + window.location.hash,
  );
  startConsoleStoredListsPreload(window.location.pathname);
  removeRetiredAirplaneModeFlag(window.localStorage);

  const reloadGate = consoleReloadGate;
  window.fetch = wrapFetchWithVersionObserver(
    window.fetch.bind(window),
    __CONSOLE_BUNDLE_VERSION__,
    reloadGate,
  );

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((e: unknown) => {
      console.warn('Service worker registration failed:', e);
    });
    closeConsoleSyncNotificationsWhenReady(navigator.serviceWorker.ready).catch(
      (e: unknown) => {
        console.warn('Closing the console sync notification failed:', e);
      },
    );
  }

  const container = document.getElementById('root');
  if (container === null) {
    throw new Error('Root container #root not found');
  }

  const renderConsolePage = (): void => {
    createRoot(container).render(
      <StrictMode>
        <ConsolePage />
      </StrictMode>,
    );
  };

  const startMermaidFramePreload = (): void =>
    preloadMermaidFrame({
      document,
      isOnline: () => navigator.onLine,
      schedule: (callback, delayMs) => {
        window.setTimeout(callback, delayMs);
      },
    });

  if (document.readyState === 'complete') {
    startMermaidFramePreload();
  } else {
    window.addEventListener('load', startMermaidFramePreload);
  }

  void hydrateConsoleActionQueue().then(renderConsolePage, (cause: unknown) => {
    console.error('Failed to load the saved submits:', cause);
    renderConsolePage();
  });
}
