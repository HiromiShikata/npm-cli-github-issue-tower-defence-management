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
import {
  CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST,
  CLIENT_DIAGNOSTICS_REQUEST_PATH,
} from '../logic/clientDiagnosticsContract';
import {
  CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX,
  type ClientDiagnosticEvent,
  createClientDiagnosticsRecorder,
  createOrphanedClientDiagnosticsRecovery,
} from '../logic/clientDiagnosticsRecorder';
import {
  durableSubmitQueueStore,
  type SubmitRemovalAuditRecord,
} from './durableSubmitQueueStore';

export type {
  ClientDiagnosticContext,
  ClientDiagnosticDraft,
  ClientDiagnosticFields,
  ClientDiagnosticSource,
  ClientDiagnosticType,
};
export { CLIENT_DIAGNOSTICS_REQUEST_PATH, createClientDiagnosticEvent };
export const CLIENT_DIAGNOSTICS_TIMEOUT_MS = 15_000;

export const sendClientDiagnostics = (
  events: ClientDiagnosticEvent[],
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', CLIENT_DIAGNOSTICS_REQUEST_PATH);
    request.setRequestHeader('Content-Type', 'application/json');
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        resolve();
        return;
      }
      let message = `Client diagnostics were rejected with HTTP ${request.status}`;
      const responseError = (() => {
        try {
          const parsed: unknown = JSON.parse(request.responseText);
          return parsed !== null &&
            typeof parsed === 'object' &&
            typeof (parsed as { error?: unknown }).error === 'string'
            ? (parsed as { error: string }).error
            : undefined;
        } catch {
          return undefined;
        }
      })();
      if (responseError !== undefined)
        message += `: ${responseError.slice(0, 300)}`;
      const error = new Error(message) as Error & { status: number };
      error.status = request.status;
      reject(error);
    };
    request.onerror = () => {
      reject(
        new Error('Client diagnostics could not reach the console server'),
      );
    };
    request.timeout = CLIENT_DIAGNOSTICS_TIMEOUT_MS;
    request.ontimeout = () => {
      reject(new Error('Client diagnostics request timed out'));
    };
    request.send(
      JSON.stringify({
        events: events.map(({ id: _id, ...event }) => event),
      }),
    );
  });

const createPageLoadId = (): string =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const context: ClientDiagnosticContext = {
  pageLoadId: createPageLoadId(),
  bundleVersion: __CONSOLE_BUNDLE_VERSION__,
  now: () => new Date(),
  createId: createPageLoadId,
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

const recorder = createClientDiagnosticsRecorder({
  storage: localStorageKeyValue,
  ownStorageKey: `${CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX}${context.pageLoadId}`,
  send: sendClientDiagnostics,
  createId: context.createId,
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
  ownStorageKey: `${CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX}${context.pageLoadId}`,
  send: sendClientDiagnostics,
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
  recorder.record(createClientDiagnosticEvent(draft, context));
};

/**
 * Builds the audit record for one removal from the durable send queue. The
 * caller writes it in the same IndexedDB transaction as the delete.
 */
export const createSubmitRemovalAuditRecord = (
  actionId: string,
  reason: string,
): SubmitRemovalAuditRecord => ({
  id: context.createId(),
  type: 'submit_removal_audit',
  actionId,
  reason,
  at: context.now().toISOString(),
  pageLoadId: context.pageLoadId,
  bundleVersion: context.bundleVersion,
});

let submitRemovalAuditFlushing: Promise<void> = Promise.resolve();

const sendPendingSubmitRemovalAudits = async (): Promise<void> => {
  const pending = await durableSubmitQueueStore.listSubmitRemovalAudits();
  for (
    let start = 0;
    start < pending.length;
    start += CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST
  ) {
    const batch = pending.slice(
      start,
      start + CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST,
    );
    await sendClientDiagnostics(batch);
    await durableSubmitQueueStore.deleteSubmitRemovalAudits(
      batch.map((audit) => audit.id),
    );
  }
};

/**
 * Sends every removal audit record the server has not acknowledged. A record
 * is deleted only after the server accepts it; a failure keeps it for the next
 * attempt, whatever the status code.
 */
export const flushSubmitRemovalAudits = (): Promise<void> => {
  submitRemovalAuditFlushing = submitRemovalAuditFlushing
    .then(sendPendingSubmitRemovalAudits)
    .catch((cause: unknown) => {
      console.warn(
        'Submit removal audit records were not acknowledged; they stay on the device for the next attempt:',
        cause,
      );
    });
  return submitRemovalAuditFlushing;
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
