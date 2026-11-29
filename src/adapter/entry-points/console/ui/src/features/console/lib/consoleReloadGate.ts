import {
  createConsoleReloadGate,
  requestVersionReload,
} from './consoleVersionSkew';

export const consoleReloadGate = createConsoleReloadGate((serverVersion) =>
  requestVersionReload(
    window.sessionStorage,
    __CONSOLE_BUNDLE_VERSION__,
    serverVersion,
    () => window.location.reload(),
  ),
);
