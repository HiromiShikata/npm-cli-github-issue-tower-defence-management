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
  type ClientDiagnosticEvent,
  createClientDiagnosticsRecorder,
} from '../logic/clientDiagnosticsRecorder';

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

const recorder = createClientDiagnosticsRecorder({
  storage: {
    getItem: (key) => globalThis.localStorage.getItem(key),
    setItem: (key, value) => globalThis.localStorage.setItem(key, value),
  },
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

export const recordClientDiagnostic = (draft: ClientDiagnosticDraft): void => {
  recorder.record(createClientDiagnosticEvent(draft, context));
};

export const flushClientDiagnostics = (): Promise<void> => recorder.flush();
