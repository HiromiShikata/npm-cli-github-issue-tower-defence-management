import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { hydrateConsoleActionQueue } from '@/features/console/hooks/consoleActionDelivery';
import { consoleReloadGate } from '@/features/console/lib/consoleReloadGate';
import { wrapFetchWithVersionObserver } from '@/features/console/lib/consoleVersionSkew';
import { removeRetiredAirplaneModeFlag } from '@/features/console/lib/retiredAirplaneModeFlag';
import { ConsolePage } from '@/features/console/pages/ConsolePage';
import './index.css';

removeRetiredAirplaneModeFlag(window.localStorage);

const reloadGate = consoleReloadGate;
window.fetch = wrapFetchWithVersionObserver(
  window.fetch.bind(window),
  __CONSOLE_BUNDLE_VERSION__,
  reloadGate,
);

const serviceWorkerReady =
  'serviceWorker' in navigator
    ? navigator.serviceWorker
        .register('/sw.js')
        .then(() => navigator.serviceWorker.ready)
        .catch((e: unknown) => {
          console.warn('Service worker registration failed:', e);
        })
    : Promise.resolve();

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

void Promise.all([hydrateConsoleActionQueue(), serviceWorkerReady]).then(
  () => {
    renderConsolePage();
  },
  (cause: unknown) => {
    console.error('Failed to load the saved submits:', cause);
    renderConsolePage();
  },
);
