import {
  createConsoleReloadGate,
  requestVersionReload,
} from './consoleVersionSkew';

const SHELL_REFRESH_TIMEOUT_MS = 20000;

type ConsoleShellRefreshResult = { updated: boolean; current: boolean };

const refreshConsoleShell = (
  worker: ServiceWorker,
): Promise<ConsoleShellRefreshResult | null> =>
  new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, SHELL_REFRESH_TIMEOUT_MS);
    channel.port1.onmessage = (
      event: MessageEvent<ConsoleShellRefreshResult>,
    ) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data);
    };
    worker.postMessage({ type: 'refresh-console-shell' }, [channel.port2]);
  });

const reloadWhenConsoleShellIsCurrent = (
  serverVersion: string,
): boolean | Promise<boolean> => {
  const reloadNow = (): boolean =>
    requestVersionReload(
      window.sessionStorage,
      __CONSOLE_BUNDLE_VERSION__,
      serverVersion,
      () => window.location.reload(),
    );
  const controller = navigator.serviceWorker?.controller ?? null;
  if (controller === null) {
    return reloadNow();
  }
  return refreshConsoleShell(controller).then(
    (result) => result?.current === true && reloadNow(),
  );
};

export const consoleReloadGate = createConsoleReloadGate(
  reloadWhenConsoleShellIsCurrent,
);
