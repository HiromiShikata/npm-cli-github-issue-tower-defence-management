import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { hydrateConsoleActionQueue } from '@/features/console/hooks/consoleActionDelivery';
import { loadOpenedItemStoredCopy } from '@/features/console/lib/consoleOpenedItemMedia';
import { consoleReloadGate } from '@/features/console/lib/consoleReloadGate';
import { startConsoleStoredListsPreload } from '@/features/console/lib/consoleStoredListsPreload';
import { wrapFetchWithVersionObserver } from '@/features/console/lib/consoleVersionSkew';
import { preloadMermaidFrame } from '@/features/console/lib/mermaidFramePreload';
import { removeRetiredAirplaneModeFlag } from '@/features/console/lib/retiredAirplaneModeFlag';
import { ConsolePage } from '@/features/console/pages/ConsolePage';
import './index.css';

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
}

const openedItemCopy = loadOpenedItemStoredCopy(window.location.hash);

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

const renderAfterOpenedItemCopy = (): void => {
  if (openedItemCopy === null) {
    renderConsolePage();
    return;
  }
  void openedItemCopy.detail.then(renderConsolePage);
};

void hydrateConsoleActionQueue().then(
  renderAfterOpenedItemCopy,
  (cause: unknown) => {
    console.error('Failed to load the saved submits:', cause);
    renderAfterOpenedItemCopy();
  },
);
