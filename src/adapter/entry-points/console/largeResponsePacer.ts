import type * as http from 'node:http';
import * as http2 from 'node:http2';

export const LARGE_BODY_THRESHOLD_BYTES = 64 * 1024;
export const PACED_CHUNK_BYTES = 16 * 1024;
export const INITIAL_BUDGET_BYTES = 96 * 1024;
export const MIN_BUDGET_BYTES = 96 * 1024;
export const MAX_BUDGET_BYTES = 4 * 1024 * 1024;
export const QUEUE_HEADROOM_MS = 250;
export const RATE_WINDOW_MS = 2_000;
export const MAX_OUTSTANDING_PINGS = 8;
export const MIN_PING_GAP_BYTES = 16 * 1024;
export const PING_TIMEOUT_MS = 10_000;
export const PING_RETRY_MS = 5;
const PING_PAYLOAD_BYTES = 8;

type PingCallback = (error: Error | null, duration: number) => void;

export type PacedSession = {
  ping(payload: Buffer, callback: PingCallback): boolean;
  destroy(): void;
  once(event: 'close', listener: () => void): unknown;
};

export type PacerClock = {
  now(): number;
  schedule(callback: () => void, delayMs: number): () => void;
};

export const systemClock: PacerClock = {
  now: () => performance.now(),
  schedule: (callback, delayMs) => {
    const handle = setTimeout(callback, delayMs);
    return () => clearTimeout(handle);
  },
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

type Ping = {
  sentAtMs: number;
  coveredBytes: number;
  confirmedBytesAtSend: number;
  timedOut: boolean;
  cancelTimeout: () => void;
};

type RateSample = { bytesPerMs: number; atMs: number };

export const createLargeResponsePacer = (
  session: PacedSession,
  clock: PacerClock = systemClock,
): LargeResponsePacer => {
  let writtenBytes = 0;
  let confirmedBytes = 0;
  let coveredBytes = 0;
  let minimumRoundTripMs = Number.POSITIVE_INFINITY;
  let latestSample: RateSample | undefined;
  let recentSamples: RateSample[] = [];
  let stalled = false;
  let pingAttempted = false;
  let cancelRetry: (() => void) | undefined;
  let closed = false;
  const outstanding: Ping[] = [];
  const pendingWrites: PendingWrite[] = [];

  const deliveryRate = (): number | undefined => {
    const nowMs = clock.now();
    const recent = recentSamples.filter(
      (sample) => sample.atMs >= nowMs - RATE_WINDOW_MS,
    );
    if (recent.length > 0)
      return Math.max(...recent.map((sample) => sample.bytesPerMs));
    return latestSample?.bytesPerMs;
  };

  const currentBudgetBytes = (): number => {
    if (stalled) return MIN_BUDGET_BYTES;
    const rate = deliveryRate();
    if (rate === undefined) return INITIAL_BUDGET_BYTES;
    const budget = Math.floor(rate * (minimumRoundTripMs + QUEUE_HEADROOM_MS));
    return Math.min(MAX_BUDGET_BYTES, Math.max(MIN_BUDGET_BYTES, budget));
  };

  const unconfirmedBytes = (): number => writtenBytes - confirmedBytes;

  const canSend = (bytes: number): boolean => {
    const unconfirmed = unconfirmedBytes();
    return unconfirmed === 0 || unconfirmed + bytes <= currentBudgetBytes();
  };

  const markConfirmed = (bytes: number): void => {
    confirmedBytes = Math.max(confirmedBytes, bytes);
  };

  const addSample = (bytesPerMs: number, atMs: number): void => {
    const sample: RateSample = { bytesPerMs, atMs };
    latestSample = sample;
    recentSamples = recentSamples.filter(
      (existing) => existing.atMs >= atMs - RATE_WINDOW_MS,
    );
    recentSamples.push(sample);
  };

  const removeOutstanding = (ping: Ping): void => {
    const index = outstanding.indexOf(ping);
    if (index >= 0) outstanding.splice(index, 1);
  };

  const sendPing = (): void => {
    if (closed) return;
    const ping: Ping = {
      sentAtMs: clock.now(),
      coveredBytes: writtenBytes,
      confirmedBytesAtSend: confirmedBytes,
      timedOut: false,
      cancelTimeout: () => {},
    };
    const accepted = session.ping(Buffer.alloc(PING_PAYLOAD_BYTES), (error) =>
      onPingAnswered(ping, error),
    );
    if (!accepted) {
      if (outstanding.length === 0 && cancelRetry === undefined) {
        cancelRetry = clock.schedule(() => {
          cancelRetry = undefined;
          pingIfNeeded(false);
        }, PING_RETRY_MS);
      }
      return;
    }
    coveredBytes = writtenBytes;
    ping.cancelTimeout = clock.schedule(
      () => onPingTimedOut(ping),
      PING_TIMEOUT_MS,
    );
    outstanding.push(ping);
  };

  const pingIfNeeded = (afterResponse: boolean): void => {
    if (closed) return;
    const uncoveredBytes = writtenBytes - coveredBytes;
    if (uncoveredBytes <= 0 || outstanding.length >= MAX_OUTSTANDING_PINGS)
      return;
    if (
      !afterResponse &&
      outstanding.length > 0 &&
      uncoveredBytes <
        Math.max(MIN_PING_GAP_BYTES, Math.floor(currentBudgetBytes() / 8))
    )
      return;
    sendPing();
  };

  const onPingTimedOut = (ping: Ping): void => {
    if (closed) return;
    ping.timedOut = true;
    removeOutstanding(ping);
    markConfirmed(ping.coveredBytes);
    stalled = true;
    pingIfNeeded(false);
    drain();
  };

  const onPingAnswered = (ping: Ping, error: Error | null): void => {
    if (closed) return;
    const nowMs = clock.now();
    if (ping.timedOut) {
      if (error !== null) return;
      minimumRoundTripMs = Math.min(minimumRoundTripMs, nowMs - ping.sentAtMs);
      stalled = false;
      pingIfNeeded(true);
      drain();
      return;
    }
    ping.cancelTimeout();
    removeOutstanding(ping);
    if (error !== null) {
      markConfirmed(ping.coveredBytes);
      stalled = true;
      pingIfNeeded(false);
      drain();
      return;
    }
    markConfirmed(ping.coveredBytes);
    const elapsedMs = nowMs - ping.sentAtMs;
    minimumRoundTripMs = Math.min(minimumRoundTripMs, elapsedMs);
    const acknowledgedBytes = confirmedBytes - ping.confirmedBytesAtSend;
    if (acknowledgedBytes > 0 && elapsedMs > 0)
      addSample(acknowledgedBytes / elapsedMs, nowMs);
    stalled = false;
    pingIfNeeded(true);
    drain();
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    for (const ping of outstanding.splice(0)) ping.cancelTimeout();
    cancelRetry?.();
    cancelRetry = undefined;
    for (const pending of pendingWrites.splice(0)) {
      pending.cancel.removeEventListener('abort', pending.onCancel);
      pending.settle(false);
    }
  };

  const drain = (): void => {
    while (!closed && pendingWrites.length > 0) {
      const next = pendingWrites[0];
      if (!canSend(next.bytes)) return;
      pendingWrites.shift();
      next.cancel.removeEventListener('abort', next.onCancel);
      if (!pingAttempted) {
        pingAttempted = true;
        sendPing();
      }
      writtenBytes += next.bytes;
      next.write();
      next.settle(!closed);
      pingIfNeeded(false);
    }
  };

  session.once('close', close);

  return {
    currentBudgetBytes,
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
