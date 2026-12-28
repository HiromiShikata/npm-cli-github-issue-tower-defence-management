import type { ClientDiagnosticContext } from '../logic/clientDiagnosticEventWriter';

const createPageLoadId = (): string =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const clientDiagnosticsContext: ClientDiagnosticContext = {
  pageLoadId: createPageLoadId(),
  bundleVersion: __CONSOLE_BUNDLE_VERSION__,
  now: () => new Date(),
  createId: createPageLoadId,
};
