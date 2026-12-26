import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { hydrateConsoleActionQueue } from '@/features/console/hooks/consoleActionDelivery';
import { prepareStoredDirectDetail } from '@/features/console/lib/consoleDirectDetailMediaWarmup';
import { consoleReloadGate } from '@/features/console/lib/consoleReloadGate';
import { startConsoleStoredListsPreload } from '@/features/console/lib/consoleStoredListsPreload';
import { wrapFetchWithVersionObserver } from '@/features/console/lib/consoleVersionSkew';
import { preloadMermaidFrame } from '@/features/console/lib/mermaidFramePreload';
import { removeRetiredAirplaneModeFlag } from '@/features/console/lib/retiredAirplaneModeFlag';
import { ConsolePage } from '@/features/console/pages/ConsolePage';
import './index.css';

startConsoleStoredListsPreload(window.location.pathname);
removeRetiredAirplaneModeFlag(window.localStorage);
const storedDirectDetailPrepared = prepareStoredDirectDetail();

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

if (storedDirectDetailPrepared === null) {
  void hydrateConsoleActionQueue().then(renderConsolePage, (cause: unknown) => {
    console.error('Failed to load the saved submits:', cause);
    renderConsolePage();
  });
} else {
  const savedSubmitsHydrated = hydrateConsoleActionQueue().catch(
    (cause: unknown) => {
      console.error('Failed to load the saved submits:', cause);
    },
  );
  const storedDirectDetailPreparedSafely = storedDirectDetailPrepared.catch(
    (cause: unknown) => {
      console.error('Failed to prepare the stored detail:', cause);
    },
  );
  void Promise.all([
    savedSubmitsHydrated,
    storedDirectDetailPreparedSafely,
  ]).then(renderConsolePage);
}
