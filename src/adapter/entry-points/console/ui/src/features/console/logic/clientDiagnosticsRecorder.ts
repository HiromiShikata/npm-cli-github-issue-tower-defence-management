import {
  CLIENT_DIAGNOSTIC_BATCH_BYTE_BUDGET,
  CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST,
} from './clientDiagnosticsContract';
export const CLIENT_DIAGNOSTICS_STORAGE_KEY = 'console-client-diagnostics';
export const CLIENT_DIAGNOSTICS_BUFFER_LIMIT = 200;
export const CLIENT_DIAGNOSTICS_STORAGE_BYTE_LIMIT = 2 * 1024 * 1024;
export const CLIENT_DIAGNOSTICS_BATCH_LIMIT =
  CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST;
export const CLIENT_DIAGNOSTICS_BATCH_BYTE_BUDGET =
  CLIENT_DIAGNOSTIC_BATCH_BYTE_BUDGET;

const utf8ByteLength = (value: string): number =>
  new TextEncoder().encode(value).length;

export const takeDiagnosticsBatch = (
  events: ClientDiagnosticEvent[],
): ClientDiagnosticEvent[] => {
  const batch: ClientDiagnosticEvent[] = [];
  let bytes = 0;
  for (const event of events) {
    if (batch.length === CLIENT_DIAGNOSTICS_BATCH_LIMIT) break;
    const eventBytes = utf8ByteLength(JSON.stringify(event));
    if (
      batch.length > 0 &&
      bytes + eventBytes > CLIENT_DIAGNOSTICS_BATCH_BYTE_BUDGET
    )
      break;
    batch.push(event);
    bytes += eventBytes;
  }
  return batch;
};

const fitBufferToStorageLimit = (
  events: ClientDiagnosticEvent[],
): ClientDiagnosticEvent[] => {
  const eventByteSizes = events.map((event) =>
    utf8ByteLength(JSON.stringify(event)),
  );
  let retainedBytes = 2;
  let firstRetainedIndex = events.length;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    retainedBytes +=
      eventByteSizes[index] + (index < events.length - 1 ? 1 : 0);
    if (retainedBytes > CLIENT_DIAGNOSTICS_STORAGE_BYTE_LIMIT) break;
    firstRetainedIndex = index;
  }
  return events.slice(firstRetainedIndex);
};

export type ClientDiagnosticEvent = {
  id: string;
  type: string;
  at: string;
  pageLoadId: string;
  bundleVersion: string;
  [field: string]: unknown;
};

export type ClientDiagnosticsKeyValueStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

export type ClientDiagnosticsRecorderOptions = {
  storage: ClientDiagnosticsKeyValueStorage;
  send: (events: ClientDiagnosticEvent[]) => Promise<void>;
  createId: () => string;
  onStorageError: (operation: 'load' | 'save', cause: unknown) => void;
  onSendError: (cause: unknown) => void;
};

export type ClientDiagnosticsRecorder = {
  record: (event: ClientDiagnosticEvent) => void;
  flush: () => Promise<void>;
  buffered: () => ClientDiagnosticEvent[];
};

const parseStoredEvents = (raw: string | null): ClientDiagnosticEvent[] => {
  if (raw === null) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error('Stored client diagnostics are not a list');
  }
  return parsed as ClientDiagnosticEvent[];
};

export const createClientDiagnosticsRecorder = (
  options: ClientDiagnosticsRecorderOptions,
): ClientDiagnosticsRecorder => {
  let buffer: ClientDiagnosticEvent[] = [];
  try {
    buffer = parseStoredEvents(
      options.storage.getItem(CLIENT_DIAGNOSTICS_STORAGE_KEY),
    );
    buffer = fitBufferToStorageLimit(
      buffer.slice(-CLIENT_DIAGNOSTICS_BUFFER_LIMIT),
    );
  } catch (cause: unknown) {
    options.onStorageError('load', cause);
  }

  const persist = (): void => {
    try {
      options.storage.setItem(
        CLIENT_DIAGNOSTICS_STORAGE_KEY,
        JSON.stringify(buffer),
      );
    } catch (cause: unknown) {
      options.onStorageError('save', cause);
    }
  };

  let flushing: Promise<void> = Promise.resolve();

  const sendBatches = async (): Promise<void> => {
    while (buffer.length > 0) {
      const batch = takeDiagnosticsBatch(buffer);
      try {
        await options.send(batch);
      } catch (cause: unknown) {
        options.onSendError(cause);
        return;
      }
      const sent = new Set(batch.map((event) => event.id));
      buffer = buffer.filter((event) => !sent.has(event.id));
      persist();
    }
  };

  const flush = (): Promise<void> => {
    flushing = flushing.then(sendBatches);
    return flushing;
  };

  return {
    record: (event: ClientDiagnosticEvent): void => {
      buffer = fitBufferToStorageLimit(
        [...buffer, event].slice(-CLIENT_DIAGNOSTICS_BUFFER_LIMIT),
      );
      persist();
      void flush();
    },
    flush,
    buffered: (): ClientDiagnosticEvent[] => buffer,
  };
};
