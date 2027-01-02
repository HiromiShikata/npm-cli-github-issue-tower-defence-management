import type * as http from 'node:http';
import * as http2 from 'node:http2';

export const LARGE_BODY_THRESHOLD_BYTES = 64 * 1024;
export const PACED_CHUNK_BYTES = 16 * 1024;
export const INITIAL_BUDGET_BYTES = 64 * 1024;
export const MIN_BUDGET_BYTES = 40 * 1024;
export const MAX_BUDGET_BYTES = 1024 * 1024;
export const QUEUE_DELAY_LIMIT_MS = 200;
export const PING_TIMEOUT_MS = 10_000;
export const PING_RETRY_MS = 5;
// The queue is judged from the smallest of the last RTT_WINDOW_SAMPLES round
// trips, so one slow sample (a stall in the peer or in this process) does not
// count as congestion. Only a full window whose smallest sample still exceeds
// the queue delay limit does.
export const RTT_WINDOW_SAMPLES = 4;
const PING_PAYLOAD_BYTES = 8;

type PingCallback = (error: Error | null, duration: number) => void;

export type PacedSession = {
  ping(payload: Buffer, callback: PingCallback): boolean;
  destroy(): void;
  once(event: 'close', listener: () => void): unknown;
};

type PendingWrite = {
  bytes: number;
  write: () => void;
  settle: (sent: boolean) => void;
  cancel: AbortSignal;
  onCancel: () => void;
};

export type LargeResponsePacer = {
  currentBudgetBytes(): number;
  sendPaced(
    bytes: number,
    cancel: AbortSignal,
    write: () => void,
  ): Promise<boolean>;
};

export const createLargeResponsePacer = (
  session: PacedSession,
): LargeResponsePacer => {
  let budgetBytes = INITIAL_BUDGET_BYTES;
  let unacknowledgedBytes = 0;
  let minimumRoundTripMs = Number.POSITIVE_INFINITY;
  const recentRoundTripsMs: number[] = [];
  let closed = false;
  const pendingWrites: PendingWrite[] = [];
  const pingTimers = new Set<ReturnType<typeof setTimeout>>();

  const canSend = (bytes: number): boolean =>
    unacknowledgedBytes === 0 || unacknowledgedBytes + bytes <= budgetBytes;

  const close = (): void => {
    if (closed) return;
    closed = true;
    for (const timer of pingTimers) clearTimeout(timer);
    pingTimers.clear();
    for (const pending of pendingWrites.splice(0)) {
      pending.cancel.removeEventListener('abort', pending.onCancel);
      pending.settle(false);
    }
  };

  // Gives up waiting for the confirmation of a write: its bytes stop counting
  // against the budget, and the budget stays at its minimum. The session is kept
  // open and the rest of the body keeps going.
  const releaseUnconfirmed = (bytes: number): void => {
    unacknowledgedBytes -= bytes;
    budgetBytes = MIN_BUDGET_BYTES;
    drain();
  };

  const onAcknowledged = (
    bytes: number,
    roundTripMs: number,
    counted: boolean,
  ): void => {
    if (counted) unacknowledgedBytes -= bytes;
    minimumRoundTripMs = Math.min(minimumRoundTripMs, roundTripMs);
    recentRoundTripsMs.push(roundTripMs);
    if (recentRoundTripsMs.length > RTT_WINDOW_SAMPLES)
      recentRoundTripsMs.shift();
    const queueDelayMs = Math.min(...recentRoundTripsMs) - minimumRoundTripMs;
    if (
      recentRoundTripsMs.length === RTT_WINDOW_SAMPLES &&
      queueDelayMs > QUEUE_DELAY_LIMIT_MS
    ) {
      // Restart the window so the next decision uses only samples sent after
      // this reduction, not the ones that caused it.
      budgetBytes = Math.max(MIN_BUDGET_BYTES, Math.floor(budgetBytes / 2));
      recentRoundTripsMs.length = 0;
    } else {
      // Congestion avoidance: about one chunk of growth per window of acks
      // (roughly one per round trip), not one chunk per ack.
      const growthBytes = Math.max(
        1,
        Math.floor((PACED_CHUNK_BYTES * PACED_CHUNK_BYTES) / budgetBytes),
      );
      budgetBytes = Math.min(MAX_BUDGET_BYTES, budgetBytes + growthBytes);
    }
    drain();
  };

  // The bytes are already written when the PING is sent. When session.ping
  // refuses to send (it returns false and never calls back), the PING is sent
  // again shortly after. When no acknowledgement arrives within
  // PING_TIMEOUT_MS, or the PING fails, the write is released from the budget
  // and the session stays open. A late acknowledgement still adjusts the budget,
  // but no longer counts against it.
  const dispatch = (pending: PendingWrite): void => {
    unacknowledgedBytes += pending.bytes;
    pending.write();
    let counted = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const releaseWrite = (): void => {
      if (!counted) return;
      counted = false;
      releaseUnconfirmed(pending.bytes);
    };
    const timeoutTimer = setTimeout(() => {
      pingTimers.delete(timeoutTimer);
      clearTimeout(retryTimer);
      releaseWrite();
    }, PING_TIMEOUT_MS);
    pingTimers.add(timeoutTimer);
    const sendPing = (): void => {
      if (closed) return;
      const sent = session.ping(
        Buffer.alloc(PING_PAYLOAD_BYTES),
        (error, roundTripMs) => {
          clearTimeout(timeoutTimer);
          clearTimeout(retryTimer);
          pingTimers.delete(timeoutTimer);
          if (retryTimer !== undefined) pingTimers.delete(retryTimer);
          if (closed) return;
          if (error !== null) {
            releaseWrite();
            return;
          }
          onAcknowledged(pending.bytes, roundTripMs, counted);
        },
      );
      if (sent) return;
      const nextRetryTimer: ReturnType<typeof setTimeout> = setTimeout(() => {
        pingTimers.delete(nextRetryTimer);
        sendPing();
      }, PING_RETRY_MS);
      retryTimer = nextRetryTimer;
      pingTimers.add(nextRetryTimer);
    };
    sendPing();
  };

  const drain = (): void => {
    while (!closed && pendingWrites.length > 0) {
      const next = pendingWrites[0];
      if (!canSend(next.bytes)) return;
      pendingWrites.shift();
      next.cancel.removeEventListener('abort', next.onCancel);
      dispatch(next);
      next.settle(!closed);
    }
  };

  session.once('close', close);

  return {
    currentBudgetBytes: () => budgetBytes,
    sendPaced: (bytes, cancel, write) =>
      new Promise<boolean>((resolve) => {
        if (closed || cancel.aborted) {
          resolve(false);
          return;
        }
        const pending: PendingWrite = {
          bytes,
          write,
          settle: resolve,
          cancel,
          onCancel: () => {
            const index = pendingWrites.indexOf(pending);
            if (index >= 0) pendingWrites.splice(index, 1);
            resolve(false);
          },
        };
        pendingWrites.push(pending);
        cancel.addEventListener('abort', pending.onCancel, { once: true });
        drain();
      }),
  };
};

const pacerBySession = new WeakMap<PacedSession, LargeResponsePacer>();

const pacerFor = (session: PacedSession): LargeResponsePacer => {
  const existing = pacerBySession.get(session);
  if (existing !== undefined) return existing;
  const created = createLargeResponsePacer(session);
  pacerBySession.set(session, created);
  return created;
};

// Writes the body in chunks, each released only when the budget of unconfirmed
// bytes allows it. Resolves false when the stream or the session ends first.
export const writeResponseBodyPaced = async (
  response: http2.Http2ServerResponse,
  body: Buffer,
): Promise<boolean> => {
  const stream = response.stream;
  const session = stream.session;
  if (session === undefined || stream.destroyed) return false;
  const pacer = pacerFor(session);
  const cancellation = new AbortController();
  const onStreamClose = (): void => cancellation.abort();
  stream.once('close', onStreamClose);
  try {
    for (let offset = 0; offset < body.length; offset += PACED_CHUNK_BYTES) {
      const chunk = body.subarray(offset, offset + PACED_CHUNK_BYTES);
      const sent = await pacer.sendPaced(
        chunk.length,
        cancellation.signal,
        () => {
          response.write(chunk);
        },
      );
      if (!sent) return false;
    }
    return true;
  } finally {
    stream.removeListener('close', onStreamClose);
  }
};

// Ends a response whose headers are already written. Bodies over the threshold
// on an HTTP/2 response are paced; every other response is ended unchanged.
export const endResponseBody = (
  response: http.ServerResponse,
  body: Buffer | string,
): void => {
  if (
    !(response instanceof http2.Http2ServerResponse) ||
    response.stream.session === undefined ||
    Buffer.byteLength(body) <= LARGE_BODY_THRESHOLD_BYTES
  ) {
    response.end(body);
    return;
  }
  void writeResponseBodyPaced(response, Buffer.from(body)).then((complete) => {
    if (complete) {
      response.end();
      return;
    }
    if (!response.stream.destroyed) response.stream.destroy();
  });
};
