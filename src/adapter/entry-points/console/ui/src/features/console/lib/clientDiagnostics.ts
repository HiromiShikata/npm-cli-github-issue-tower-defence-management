import {
  type ClientDiagnosticContext,
  type ClientDiagnosticDraft,
  type ClientDiagnosticFields,
  createClientDiagnosticEvent,
} from '../logic/clientDiagnosticEventWriter';
import type {
  ClientDiagnosticSource,
  ClientDiagnosticType,
} from '../logic/clientDiagnosticsContract';
import { CLIENT_DIAGNOSTICS_REQUEST_PATH } from '../logic/clientDiagnosticsContract';
import {
  CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX,
  createClientDiagnosticsRecorder,
  createOrphanedClientDiagnosticsRecovery,
} from '../logic/clientDiagnosticsRecorder';
import { clientDiagnosticsContext } from './clientDiagnosticsContext';
import { createClientDiagnosticsKeyLock } from './clientDiagnosticsKeyLock';
import {
  CLIENT_DIAGNOSTICS_TIMEOUT_MS,
  sendClientDiagnostics,
} from './clientDiagnosticsTransport';
import { isOnlyConsoleWindowOpen } from './consoleOpenWindows';
import {
  createSubmitRemovalAuditRecord,
  flushSubmitRemovalAudits,
} from './submitRemovalAudit';

export type {
  ClientDiagnosticContext,
  ClientDiagnosticDraft,
  ClientDiagnosticFields,
  ClientDiagnosticSource,
  ClientDiagnosticType,
};
export {
  CLIENT_DIAGNOSTICS_REQUEST_PATH,
  CLIENT_DIAGNOSTICS_TIMEOUT_MS,
  clientDiagnosticsContext,
  createClientDiagnosticEvent,
  createSubmitRemovalAuditRecord,
  flushSubmitRemovalAudits,
  sendClientDiagnostics,
};

const localStorageKeyValue = {
  getItem: (key: string): string | null => globalThis.localStorage.getItem(key),
  setItem: (key: string, value: string): void =>
    globalThis.localStorage.setItem(key, value),
  removeItem: (key: string): void => globalThis.localStorage.removeItem(key),
  listKeys: (): string[] => {
    const keys: string[] = [];
    for (let index = 0; index < globalThis.localStorage.length; index += 1) {
      const key = globalThis.localStorage.key(index);
      if (key !== null) keys.push(key);
    }
    return keys;
  },
};

const ownStorageKey = `${CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX}${clientDiagnosticsContext.pageLoadId}`;
const clientDiagnosticsKeyLock = createClientDiagnosticsKeyLock(
  typeof navigator === 'undefined' ? null : (navigator.locks ?? null),
  () =>
    isOnlyConsoleWindowOpen(
      typeof navigator === 'undefined'
        ? null
        : (navigator.serviceWorker ?? null),
    ),
);
clientDiagnosticsKeyLock.holdForPageLifetime(ownStorageKey);

const recorder = createClientDiagnosticsRecorder({
  storage: localStorageKeyValue,
  ownStorageKey,
  send: sendClientDiagnostics,
  createId: clientDiagnosticsContext.createId,
  onStorageError: (operation, cause) => {
    console.warn(`Client diagnostics storage ${operation} failed:`, cause);
  },
  onSendError: (cause) => {
    console.warn(
      'Client diagnostics send failed; the events stay buffered for the next attempt:',
      cause,
    );
  },
  onEventRejected: (event, cause) => {
    console.warn(
      `Client diagnostics event ${event.type} was rejected by the server and dropped:`,
      cause,
    );
  },
});

const recoverOrphanedDiagnostics = createOrphanedClientDiagnosticsRecovery({
  storage: localStorageKeyValue,
  ownStorageKey,
  send: sendClientDiagnostics,
  withAbandonedKey: clientDiagnosticsKeyLock.withAbandonedKey,
  onStorageError: (operation, cause) => {
    console.warn(`Client diagnostics storage ${operation} failed:`, cause);
  },
  onSendError: (cause) => {
    console.warn(
      'Unsent client diagnostics from an earlier page load stay stored for the next attempt:',
      cause,
    );
  },
  onEventRejected: (event, cause) => {
    console.warn(
      `Client diagnostics event ${event.type} from an earlier page load was rejected by the server and dropped:`,
      cause,
    );
  },
});

export const recordClientDiagnostic = (draft: ClientDiagnosticDraft): void => {
  recorder.record(createClientDiagnosticEvent(draft, clientDiagnosticsContext));
};

let orphanedDiagnosticsFlushing: Promise<void> = Promise.resolve();

export const flushClientDiagnostics = (): Promise<void> => {
  orphanedDiagnosticsFlushing = orphanedDiagnosticsFlushing
    .then(recoverOrphanedDiagnostics)
    .catch((cause: unknown) => {
      console.warn('Recovering earlier client diagnostics failed:', cause);
    });
  return Promise.all([
    recorder.flush(),
    orphanedDiagnosticsFlushing,
    flushSubmitRemovalAudits(),
  ]).then(() => undefined);
};
