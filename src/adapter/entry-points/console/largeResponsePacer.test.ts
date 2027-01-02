import * as http from 'node:http';
import { Socket } from 'node:net';
import {
  createLargeResponsePacer,
  endResponseBody,
  INITIAL_BUDGET_BYTES,
  LARGE_BODY_THRESHOLD_BYTES,
  MAX_BUDGET_BYTES,
  MIN_BUDGET_BYTES,
  PACED_CHUNK_BYTES,
  PING_RETRY_MS,
  PING_TIMEOUT_MS,
} from './largeResponsePacer';

type PingCallback = (error: Error | null, roundTripMs: number) => void;

class FakeSession {
  readonly pingCallbacks: PingCallback[] = [];
  destroyCount = 0;
  pingAccepted = true;
  private readonly closeListeners: Array<() => void> = [];

  ping(payload: Buffer, callback: PingCallback): boolean {
    if (payload.length !== 8) throw new Error('unexpected ping payload size');
    if (this.pingAccepted) this.pingCallbacks.push(callback);
    return this.pingAccepted;
  }

  destroy(): void {
    this.destroyCount += 1;
    for (const listener of this.closeListeners.splice(0)) listener();
  }

  once(event: 'close', listener: () => void): unknown {
    if (event === 'close') this.closeListeners.push(listener);
    return this;
  }

  acknowledgeNext(roundTripMs: number): void {
    const callback = this.pingCallbacks.shift();
    if (callback === undefined) throw new Error('no ping waiting');
    callback(null, roundTripMs);
  }
}

const KIB = 1024;
const openSignal = (): AbortSignal => new AbortController().signal;

describe('createLargeResponsePacer', () => {
  it('holds a write until the ping of earlier writes is acknowledged', async () => {
    const session = new FakeSession();
    const pacer = createLargeResponsePacer(session);
    const signal = openSignal();
    for (let index = 0; index < 4; index += 1)
      expect(await pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {})).toBe(
        true,
      );
    const blockedWrite = jest.fn();
    let settled = false;
    const blocked = pacer
      .sendPaced(PACED_CHUNK_BYTES, signal, blockedWrite)
      .then((sent) => {
        settled = true;
        return sent;
      });
    await Promise.resolve();
    await Promise.resolve();
    expect(blockedWrite).not.toHaveBeenCalled();
    expect(settled).toBe(false);
    session.acknowledgeNext(100);
    expect(await blocked).toBe(true);
    expect(blockedWrite).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'grows by one chunk when an acknowledgement shows no queue delay',
      roundTripsMs: [100],
      expectedBudgetBytes: 80 * KIB,
    },
    {
      name: 'halves when the queue delay exceeds the limit',
      roundTripsMs: [100, 400],
      expectedBudgetBytes: 40 * KIB,
    },
    {
      name: 'never drops below the minimum budget',
      roundTripsMs: [100, 400, 400, 400, 400],
      expectedBudgetBytes: MIN_BUDGET_BYTES,
    },
    {
      name: 'never grows above the maximum budget',
      roundTripsMs: Array.from({ length: 100 }, () => 100),
      expectedBudgetBytes: MAX_BUDGET_BYTES,
    },
  ])('$name', async ({ roundTripsMs, expectedBudgetBytes }) => {
    const session = new FakeSession();
    const pacer = createLargeResponsePacer(session);
    const signal = openSignal();
    for (const roundTripMs of roundTripsMs) {
      expect(await pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {})).toBe(
        true,
      );
      session.acknowledgeNext(roundTripMs);
    }
    expect(pacer.currentBudgetBytes()).toBe(expectedBudgetBytes);
  });

  it('releases a waiting write as not sent when its stream is cancelled', async () => {
    const session = new FakeSession();
    const pacer = createLargeResponsePacer(session);
    const signal = openSignal();
    for (let index = 0; index < 4; index += 1)
      await pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {});
    const cancellation = new AbortController();
    const blockedWrite = jest.fn();
    const blocked = pacer.sendPaced(
      PACED_CHUNK_BYTES,
      cancellation.signal,
      blockedWrite,
    );
    cancellation.abort();
    expect(await blocked).toBe(false);
    expect(blockedWrite).not.toHaveBeenCalled();
    expect(session.destroyCount).toBe(0);
  });

  it('releases every waiting write as not sent when the session closes', async () => {
    const session = new FakeSession();
    const pacer = createLargeResponsePacer(session);
    const signal = openSignal();
    for (let index = 0; index < 4; index += 1)
      await pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {});
    const first = pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {});
    const second = pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {});
    session.destroy();
    expect(await first).toBe(false);
    expect(await second).toBe(false);
    expect(await pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {})).toBe(
      false,
    );
  });

  it('keeps the session open and sends the waiting write at the minimum budget when no ping is acknowledged', async () => {
    jest.useFakeTimers();
    try {
      const session = new FakeSession();
      const pacer = createLargeResponsePacer(session);
      const signal = openSignal();
      for (let index = 0; index < 4; index += 1)
        await pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {});
      const blockedWrite = jest.fn();
      const blocked = pacer.sendPaced(PACED_CHUNK_BYTES, signal, blockedWrite);
      expect(blockedWrite).not.toHaveBeenCalled();
      jest.advanceTimersByTime(PING_TIMEOUT_MS);
      expect(await blocked).toBe(true);
      expect(blockedWrite).toHaveBeenCalledTimes(1);
      expect(session.destroyCount).toBe(0);
      expect(pacer.currentBudgetBytes()).toBe(MIN_BUDGET_BYTES);
    } finally {
      jest.useRealTimers();
    }
  });

  it('sends every write of a body whose pings are never acknowledged', async () => {
    jest.useFakeTimers();
    try {
      const session = new FakeSession();
      const pacer = createLargeResponsePacer(session);
      const signal = openSignal();
      const writes: Promise<boolean>[] = [];
      for (let index = 0; index < 20; index += 1) {
        writes.push(pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {}));
        jest.advanceTimersByTime(PING_TIMEOUT_MS);
      }
      const sent = await Promise.all(writes);
      expect(sent.every((value) => value)).toBe(true);
      expect(session.destroyCount).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('holds the unconfirmed bytes of two bodies on one session to one budget', async () => {
    jest.useFakeTimers();
    try {
      const session = new FakeSession();
      const pacer = createLargeResponsePacer(session);
      const signal = openSignal();
      const firstBodyWrite = jest.fn();
      const secondBodyWrite = jest.fn();
      const firstBody: Promise<boolean>[] = [];
      const secondBody: Promise<boolean>[] = [];
      for (let index = 0; index < 8; index += 1) {
        firstBody.push(
          pacer.sendPaced(PACED_CHUNK_BYTES, signal, firstBodyWrite),
        );
        secondBody.push(
          pacer.sendPaced(PACED_CHUNK_BYTES, signal, secondBodyWrite),
        );
      }
      const dispatchedBeforeAck =
        firstBodyWrite.mock.calls.length + secondBodyWrite.mock.calls.length;
      expect(dispatchedBeforeAck).toBe(
        INITIAL_BUDGET_BYTES / PACED_CHUNK_BYTES,
      );
      session.acknowledgeNext(1);
      expect(
        firstBodyWrite.mock.calls.length + secondBodyWrite.mock.calls.length,
      ).toBeGreaterThan(dispatchedBeforeAck);
      jest.advanceTimersByTime(PING_TIMEOUT_MS * 16);
      expect(
        (await Promise.all([...firstBody, ...secondBody])).every(
          (value) => value,
        ),
      ).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('adjusts the budget again when a ping acknowledged after its timeout arrives', async () => {
    jest.useFakeTimers();
    try {
      const session = new FakeSession();
      const pacer = createLargeResponsePacer(session);
      const signal = openSignal();
      await pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {});
      jest.advanceTimersByTime(PING_TIMEOUT_MS);
      expect(pacer.currentBudgetBytes()).toBe(MIN_BUDGET_BYTES);
      session.acknowledgeNext(100);
      expect(pacer.currentBudgetBytes()).toBe(
        MIN_BUDGET_BYTES + PACED_CHUNK_BYTES,
      );
      expect(session.destroyCount).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the session open and releases the write when a ping is answered with an error', async () => {
    const session = new FakeSession();
    const pacer = createLargeResponsePacer(session);
    await pacer.sendPaced(PACED_CHUNK_BYTES, openSignal(), () => {});
    session.pingCallbacks[0](new Error('ping failed'), 0);
    expect(session.destroyCount).toBe(0);
    expect(
      await pacer.sendPaced(PACED_CHUNK_BYTES, openSignal(), () => {}),
    ).toBe(true);
  });

  it('re-sends a ping the session refuses, and keeps the session while the ping is acknowledged in time', async () => {
    jest.useFakeTimers();
    try {
      const session = new FakeSession();
      session.pingAccepted = false;
      const pacer = createLargeResponsePacer(session);
      expect(
        await pacer.sendPaced(PACED_CHUNK_BYTES, openSignal(), () => {}),
      ).toBe(true);
      jest.advanceTimersByTime(PING_RETRY_MS * 3);
      expect(session.pingCallbacks).toHaveLength(0);
      session.pingAccepted = true;
      jest.advanceTimersByTime(PING_RETRY_MS);
      expect(session.pingCallbacks).toHaveLength(1);
      session.acknowledgeNext(10);
      jest.advanceTimersByTime(PING_TIMEOUT_MS);
      expect(session.destroyCount).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the session open when a refused ping is never sent', async () => {
    jest.useFakeTimers();
    try {
      const session = new FakeSession();
      session.pingAccepted = false;
      const pacer = createLargeResponsePacer(session);
      await pacer.sendPaced(PACED_CHUNK_BYTES, openSignal(), () => {});
      jest.advanceTimersByTime(PING_TIMEOUT_MS);
      expect(session.destroyCount).toBe(0);
      expect(pacer.currentBudgetBytes()).toBe(MIN_BUDGET_BYTES);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops re-sending a refused ping once the session closes', async () => {
    jest.useFakeTimers();
    try {
      const session = new FakeSession();
      session.pingAccepted = false;
      const pingSpy = jest.spyOn(session, 'ping');
      const pacer = createLargeResponsePacer(session);
      await pacer.sendPaced(PACED_CHUNK_BYTES, openSignal(), () => {});
      expect(pingSpy).toHaveBeenCalledTimes(1);
      session.destroy();
      jest.advanceTimersByTime(PING_RETRY_MS * 3);
      expect(pingSpy).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('endResponseBody without an HTTP/2 response', () => {
  it.each([
    { name: 'a small body', body: Buffer.alloc(KIB) },
    {
      name: 'a body over the threshold',
      body: Buffer.alloc(LARGE_BODY_THRESHOLD_BYTES + 1),
    },
    { name: 'a string body', body: 'dashboard' },
  ])('ends an HTTP/1.1 response unchanged for $name', ({ body }) => {
    const end = jest.fn();
    const response = Object.assign(
      new http.ServerResponse(new http.IncomingMessage(new Socket())),
      { end },
    );
    endResponseBody(response, body);
    expect(end).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledWith(body);
  });
});
