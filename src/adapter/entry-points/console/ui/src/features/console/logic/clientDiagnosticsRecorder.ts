import {
  CLIENT_DIAGNOSTIC_BATCH_BYTE_BUDGET,
  CLIENT_DIAGNOSTIC_MAX_EVENTS_PER_REQUEST,
} from './clientDiagnosticsContract';
export const CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY =
  'console-client-diagnostics';
export const CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX =
  'console-client-diagnostics:';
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
  removeItem: (key: string) => void;
  listKeys: () => string[];
};

export type ClientDiagnosticsRecorderOptions = {
  storage: ClientDiagnosticsKeyValueStorage;
  ownStorageKey: string;
  send: (events: ClientDiagnosticEvent[]) => Promise<void>;
  createId: () => string;
  onStorageError: (operation: 'load' | 'save', cause: unknown) => void;
  onSendError: (cause: unknown) => void;
  onEventRejected?: (event: ClientDiagnosticEvent, cause: unknown) => void;
};

export type ClientDiagnosticsRecorder = {
  record: (event: ClientDiagnosticEvent) => void;
  flush: () => Promise<void>;
  buffered: () => ClientDiagnosticEvent[];
};

/** A rejection is permanent only when its numeric status is 400 or 413. */
const isPermanentRejection = (cause: unknown): boolean => {
  if (cause === null || typeof cause !== 'object') return false;
  const status = (cause as { status?: unknown }).status;
  return typeof status === 'number' && (status === 400 || status === 413);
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

  const persist = (): void => {
    try {
      if (buffer.length === 0) {
        options.storage.removeItem(options.ownStorageKey);
      } else {
        options.storage.setItem(options.ownStorageKey, JSON.stringify(buffer));
      }
    } catch (cause: unknown) {
      options.onStorageError('save', cause);
    }
  };

  let flushing: Promise<void> = Promise.resolve();

  const sendBatches = async (): Promise<void> => {
    while (buffer.length > 0) {
      const batch = takeDiagnosticsBatch(buffer);
      const deliverBatch = async (
        events: ClientDiagnosticEvent[],
      ): Promise<{ settledIds: Set<string>; stop: boolean }> => {
        try {
          await options.send(events);
          return {
            settledIds: new Set(events.map((event) => event.id)),
            stop: false,
          };
        } catch (cause: unknown) {
          if (!isPermanentRejection(cause)) {
            options.onSendError(cause);
            return { settledIds: new Set(), stop: true };
          }
          if (events.length === 1) {
            options.onEventRejected?.(events[0], cause);
            return { settledIds: new Set([events[0].id]), stop: false };
          }
          const midpoint = Math.ceil(events.length / 2);
          const left = await deliverBatch(events.slice(0, midpoint));
          if (left.stop) return left;
          const right = await deliverBatch(events.slice(midpoint));
          return {
            settledIds: new Set([...left.settledIds, ...right.settledIds]),
            stop: right.stop,
          };
        }
      };
      const outcome = await deliverBatch(batch);
      buffer = buffer.filter((event) => !outcome.settledIds.has(event.id));
      persist();
      if (outcome.stop) return;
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

export type OrphanedClientDiagnosticsRecoveryOptions = {
  storage: ClientDiagnosticsKeyValueStorage;
  ownStorageKey: string;
  send: (events: ClientDiagnosticEvent[]) => Promise<void>;
  withAbandonedKey: (
    key: string,
    recover: () => Promise<void>,
  ) => Promise<void>;
  onStorageError: (operation: 'load' | 'save', cause: unknown) => void;
  onSendError: (cause: unknown) => void;
  onEventRejected?: (event: ClientDiagnosticEvent, cause: unknown) => void;
};

export const createOrphanedClientDiagnosticsRecovery =
  (options: OrphanedClientDiagnosticsRecoveryOptions): (() => Promise<void>) =>
  async (): Promise<void> => {
    const orphanKeys = options.storage
      .listKeys()
      .filter(
        (key) =>
          key !== options.ownStorageKey &&
          (key === CLIENT_DIAGNOSTICS_LEGACY_STORAGE_KEY ||
            key.startsWith(CLIENT_DIAGNOSTICS_STORAGE_KEY_PREFIX)),
      );
    for (const key of orphanKeys) {
      await options.withAbandonedKey(key, async () => {
        let storedRaw: string | null;
        try {
          storedRaw = options.storage.getItem(key);
        } catch (cause: unknown) {
          options.onStorageError('load', cause);
          return;
        }
        let pending: ClientDiagnosticEvent[];
        try {
          pending = parseStoredEvents(storedRaw);
        } catch (cause: unknown) {
          options.onStorageError('load', cause);
          return;
        }
        let stopped = false;
        while (pending.length > 0 && !stopped) {
          const batch = takeDiagnosticsBatch(pending);
          try {
            await options.send(batch);
          } catch (cause: unknown) {
            if (!isPermanentRejection(cause)) {
              options.onSendError(cause);
              stopped = true;
              continue;
            }
            for (const event of batch) options.onEventRejected?.(event, cause);
          }
          pending = pending.slice(batch.length);
        }
        try {
          const currentRaw = options.storage.getItem(key);
          if (currentRaw !== storedRaw) return;
          if (pending.length === 0) {
            options.storage.removeItem(key);
          } else {
            options.storage.setItem(key, JSON.stringify(pending));
          }
        } catch (cause: unknown) {
          options.onStorageError('save', cause);
        }
      });
    }
  };
