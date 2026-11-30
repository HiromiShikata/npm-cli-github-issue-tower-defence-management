import {
  CLIENT_DIAGNOSTIC_MAX_ACTION_IDS,
  CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH,
  CLIENT_DIAGNOSTICS_REQUEST_PATH,
  type ClientDiagnosticFieldName,
  type ClientDiagnosticSource,
  type ClientDiagnosticType,
} from '../logic/clientDiagnosticsContract';
import {
  type ClientDiagnosticEvent,
  createClientDiagnosticsRecorder,
} from '../logic/clientDiagnosticsRecorder';

export type { ClientDiagnosticSource, ClientDiagnosticType };

export { CLIENT_DIAGNOSTICS_REQUEST_PATH };
export const CLIENT_DIAGNOSTICS_TIMEOUT_MS = 15_000;

export type ClientDiagnosticFields = {
  actionId?: string;
  apiPath?: string;
  projectItemId?: string;
  issueNumber?: number;
  pendingCount?: number;
  failedCount?: number;
  legacyCount?: number;
  presentInQueue?: boolean;
  source?: ClientDiagnosticSource;
  reason?: string;
  errorName?: string;
  errorMessage?: string;
  actionIds?: string[];
};

type ClientDiagnosticFieldOutsideContract = Exclude<
  keyof ClientDiagnosticFields,
  ClientDiagnosticFieldName
>;
export const clientDiagnosticFieldsWithinContract: [
  ClientDiagnosticFieldOutsideContract,
] extends [never]
  ? true
  : never = true;

export type ClientDiagnosticDraft = ClientDiagnosticFields & {
  type: ClientDiagnosticType;
};

export type ClientDiagnosticContext = {
  pageLoadId: string;
  bundleVersion: string;
  now: () => Date;
  createId: () => string;
};

const limitField = (key: string, value: unknown): unknown => {
  if (key === 'actionIds' && Array.isArray(value)) {
    return value
      .map((item) =>
        String(item).slice(0, CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH.actionId),
      )
      .filter((item) => item.length > 0)
      .slice(0, CLIENT_DIAGNOSTIC_MAX_ACTION_IDS);
  }
  if (
    key in CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH &&
    typeof value === 'string'
  ) {
    const limited = value.slice(
      0,
      CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH[
        key as keyof typeof CLIENT_DIAGNOSTIC_TEXT_FIELD_MAX_LENGTH
      ],
    );
    return limited.length > 0 ? limited : undefined;
  }
  return value;
};

export const createClientDiagnosticEvent = (
  draft: ClientDiagnosticDraft,
  context: ClientDiagnosticContext,
): ClientDiagnosticEvent => {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(draft)) {
    if (value === undefined) continue;
    const limited = limitField(key, value);
    if (limited !== undefined) fields[key] = limited;
  }
  return {
    ...fields,
    id: context.createId(),
    type: draft.type,
    at: context.now().toISOString(),
    pageLoadId: context.pageLoadId,
    bundleVersion: context.bundleVersion,
  };
};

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
      reject(
        new Error(
          `Client diagnostics were rejected with HTTP ${request.status}`,
        ),
      );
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
});

export const recordClientDiagnostic = (draft: ClientDiagnosticDraft): void => {
  recorder.record(createClientDiagnosticEvent(draft, context));
};

export const flushClientDiagnostics = (): Promise<void> => recorder.flush();
