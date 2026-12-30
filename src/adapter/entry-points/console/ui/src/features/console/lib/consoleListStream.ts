import {
  applyConsoleListsResponse,
  type ConsoleListsApplyResult,
  type ConsoleStoredLists,
  isConsoleListsResponse,
} from './consoleListSync';
import type { ConsoleRequestPriorityGate } from './consoleRequestPriorityGate';

export const CONSOLE_LIST_STREAM_RETRY_MIN_MS = 1000;
export const CONSOLE_LIST_STREAM_RETRY_MAX_MS = 30000;

export const buildConsoleListStreamUrl = (
  pjcode: string,
  sinceRevision: number | null,
): string => {
  const query = sinceRevision === null ? '' : `?since=${sinceRevision}`;
  return `/projects/${encodeURIComponent(pjcode)}/lists/stream${query}`;
};

export type ConsoleListStreamEvent =
  { kind: 'patch'; body: unknown } | { kind: 'resync' };

/** Splits complete SSE blocks from the buffer; the trailing partial block stays in `rest`. */
export const splitConsoleListStreamBlocks = (
  buffer: string,
): { blocks: string[]; rest: string } => {
  const parts = buffer.replace(/\r\n/g, '\n').split('\n\n');
  const rest = parts.pop() ?? '';
  return { blocks: parts, rest };
};

export const parseConsoleListStreamBlock = (
  block: string,
): ConsoleListStreamEvent | null => {
  let eventName = 'message';
  const dataLines: string[] = [];
  for (const line of block.split('\n')) {
    if (line === '' || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') eventName = value;
    if (field === 'data') dataLines.push(value);
  }
  if (eventName === 'resync') return { kind: 'resync' };
  if (eventName === 'patch') {
    return { kind: 'patch', body: JSON.parse(dataLines.join('\n')) as unknown };
  }
  return null;
};

export type ConsoleListStreamApplyOutcome =
  | { kind: 'applied'; result: ConsoleListsApplyResult }
  | { kind: 'ignored'; reason: 'duplicate' | 'older' }
  | { kind: 'resync' };

/** Applies one patch frame through the same delta path the list endpoint uses. */
export const applyConsoleListStreamPatch = (input: {
  pjcode: string;
  stored: ConsoleStoredLists | null;
  body: unknown;
}): ConsoleListStreamApplyOutcome => {
  if (!isConsoleListsResponse(input.body)) {
    throw new Error('Invalid console list stream patch');
  }
  const stored = input.stored;
  if (stored !== null && input.body.revision === stored.revision) {
    return { kind: 'ignored', reason: 'duplicate' };
  }
  if (stored !== null && input.body.revision < stored.revision) {
    return { kind: 'ignored', reason: 'older' };
  }
  const applied = applyConsoleListsResponse(input.pjcode, stored, input.body);
  if (applied === 'resync') return { kind: 'resync' };
  return { kind: 'applied', result: applied };
};

export type ConsoleListStreamInput = {
  pjcode: string;
  readSinceRevision: () => number | null;
  onPatch: (body: unknown) => Promise<void>;
  onResync: () => Promise<void>;
  onUnsupported: () => void;
  fetchStream: (url: string, signal: AbortSignal) => Promise<Response>;
  wait: (ms: number, signal: AbortSignal) => Promise<void>;
  writeGate: Pick<
    ConsoleRequestPriorityGate,
    'isWritePending' | 'onWriteStart' | 'onWriteIdle'
  >;
  signal: AbortSignal;
};

const readConsoleListStreamEvents = async (
  body: { getReader: () => ReadableStreamDefaultReader<Uint8Array> },
  onEvent: (event: ConsoleListStreamEvent) => Promise<void>,
): Promise<void> => {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    const split = splitConsoleListStreamBlocks(buffer);
    buffer = split.rest;
    for (const block of split.blocks) {
      const event = parseConsoleListStreamBlock(block);
      if (event !== null) await onEvent(event);
    }
  }
};

/**
 * Keeps one stream open for a project. Each reconnect asks for the last applied
 * revision, so only later patches arrive. A 404 means the server has no stream
 * route: the caller keeps its existing refresh and nothing retries.
 */
export const runConsoleListStream = async (
  input: ConsoleListStreamInput,
): Promise<void> => {
  let delayMs = CONSOLE_LIST_STREAM_RETRY_MIN_MS;
  let activeFetchController: AbortController | null = null;
  let intentionalWriteAbort = false;
  const unsubscribeWriteStart = input.writeGate.onWriteStart(() => {
    if (activeFetchController !== null) {
      intentionalWriteAbort = true;
      activeFetchController.abort();
    }
  });
  const waitForWriteIdle = async (): Promise<boolean> => {
    if (input.signal.aborted) return false;
    if (!input.writeGate.isWritePending()) return true;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (result: boolean): void => {
        if (settled) return;
        settled = true;
        unsubscribeIdle();
        input.signal.removeEventListener('abort', abort);
        resolve(result);
      };
      const abort = (): void => finish(false);
      const unsubscribeIdle = input.writeGate.onWriteIdle(() => finish(true));
      input.signal.addEventListener('abort', abort, { once: true });
      if (input.signal.aborted) finish(false);
    });
  };
  const retryAfter = async (): Promise<void> => {
    await input.wait(delayMs, input.signal);
    delayMs = Math.min(delayMs * 2, CONSOLE_LIST_STREAM_RETRY_MAX_MS);
  };
  try {
    while (!input.signal.aborted) {
      if (!(await waitForWriteIdle())) return;
      const url = buildConsoleListStreamUrl(
        input.pjcode,
        input.readSinceRevision(),
      );
      const fetchController = new AbortController();
      activeFetchController = fetchController;
      intentionalWriteAbort = false;
      const abortFromInput = (): void => fetchController.abort();
      input.signal.addEventListener('abort', abortFromInput, { once: true });
      let response: Response | undefined;
      try {
        response = await input.fetchStream(url, fetchController.signal);
      } catch (cause: unknown) {
        input.signal.removeEventListener('abort', abortFromInput);
        activeFetchController = null;
        if (input.signal.aborted) return;
        if (fetchController.signal.aborted && input.writeGate.isWritePending()) {
          intentionalWriteAbort = true;
        }
        if (intentionalWriteAbort) continue;
        console.warn('Console list stream could not connect:', cause);
        await retryAfter();
        continue;
      }
      if (intentionalWriteAbort) {
        activeFetchController = null;
        input.signal.removeEventListener('abort', abortFromInput);
        continue;
      }
      if (response === undefined || response.status === 404) {
        activeFetchController = null;
        input.signal.removeEventListener('abort', abortFromInput);
        input.onUnsupported();
        return;
      }
      if (!response.ok) {
        activeFetchController = null;
        input.signal.removeEventListener('abort', abortFromInput);
        console.warn(`Console list stream answered HTTP ${response.status}`);
        await retryAfter();
        continue;
      }
      if (!response.body) {
        activeFetchController = null;
        input.signal.removeEventListener('abort', abortFromInput);
        console.warn('Console list stream answered without an event stream');
        input.onUnsupported();
        return;
      }
      delayMs = CONSOLE_LIST_STREAM_RETRY_MIN_MS;
      try {
        await readConsoleListStreamEvents(response.body, async (event) => {
          if (event.kind === 'resync') {
            await input.onResync();
            return;
          }
          try {
            await input.onPatch(event.body);
          } catch (cause: unknown) {
            console.error('Failed to apply a console list stream patch:', cause);
          }
        });
      } catch (cause: unknown) {
        if (input.signal.aborted) return;
        if (fetchController.signal.aborted && input.writeGate.isWritePending()) {
          intentionalWriteAbort = true;
        }
        if (!intentionalWriteAbort) {
          console.warn('Console list stream was interrupted:', cause);
        }
      } finally {
        activeFetchController = null;
        input.signal.removeEventListener('abort', abortFromInput);
      }
      if (input.signal.aborted) return;
      if (intentionalWriteAbort || input.writeGate.isWritePending()) continue;
      await retryAfter();
    }
  } finally {
    unsubscribeWriteStart();
  }
};
