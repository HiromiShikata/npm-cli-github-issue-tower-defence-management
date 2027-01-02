import * as http from 'node:http';
import { Socket } from 'node:net';
import {
  createLargeResponsePacer,
  endResponseBody,
  INITIAL_BUDGET_BYTES,
  LARGE_BODY_THRESHOLD_BYTES,
  MAX_BUDGET_BYTES,
  MAX_OUTSTANDING_PINGS,
  MIN_BUDGET_BYTES,
  PACED_CHUNK_BYTES,
  PING_RETRY_MS,
  PING_TIMEOUT_MS,
  QUEUE_HEADROOM_MS,
  type PacedSession,
  type PacerClock,
} from './largeResponsePacer';

type PingCallback = (error: Error | null, duration: number) => void;
type ScheduledTimer = { atMs: number; sequence: number; run: () => void };

class VirtualClock implements PacerClock {
  private nowMs = 0;
  private sequence = 0;
  private timers: ScheduledTimer[] = [];

  now(): number {
    return this.nowMs;
  }

  schedule(callback: () => void, delayMs: number): () => void {
    const timer: ScheduledTimer = {
      atMs: this.nowMs + delayMs,
      sequence: this.sequence,
      run: callback,
    };
    this.sequence += 1;
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((candidate) => candidate !== timer);
    };
  }

  pendingCount(): number {
    return this.timers.length;
  }

  takeNext(
    limitMs: number = Number.POSITIVE_INFINITY,
  ): ScheduledTimer | undefined {
    let next: ScheduledTimer | undefined;
    for (const timer of this.timers) {
      if (
        next === undefined ||
        timer.atMs < next.atMs ||
        (timer.atMs === next.atMs && timer.sequence < next.sequence)
      )
        next = timer;
    }
    if (next === undefined || next.atMs > limitMs) return undefined;
    const taken = next;
    this.timers = this.timers.filter((candidate) => candidate !== taken);
    return taken;
  }

  fire(timer: ScheduledTimer): void {
    this.nowMs = timer.atMs;
    timer.run();
  }

  advance(durationMs: number): void {
    const targetMs = this.nowMs + durationMs;
    let next = this.takeNext(targetMs);
    while (next !== undefined) {
      this.fire(next);
      next = this.takeNext(targetMs);
    }
    this.nowMs = targetMs;
  }
}

class FakeSession implements PacedSession {
  acceptedPingCount = 0;
  pingAttempts = 0;
  accepting = true;
  destroyCount = 0;
  private readonly unanswered: PingCallback[] = [];
  private closeListeners: Array<() => void> = [];

  ping(payload: Buffer, callback: PingCallback): boolean {
    if (payload.length !== 8) throw new Error('unexpected ping payload size');
    this.pingAttempts += 1;
    if (!this.accepting) return false;
    this.acceptedPingCount += 1;
    this.unanswered.push(callback);
    return true;
  }

  acknowledgeAll(): void {
    for (const callback of this.unanswered.splice(0)) callback(null, 0);
  }

  acknowledgeOldest(): void {
    const callback = this.unanswered.shift();
    if (callback === undefined) throw new Error('no ping waiting');
    callback(null, 0);
  }

  failOldest(): void {
    const callback = this.unanswered.shift();
    if (callback === undefined) throw new Error('no ping waiting');
    callback(new Error('ping failed'), 0);
  }

  destroy(): void {
    this.destroyCount += 1;
    for (const listener of this.closeListeners.splice(0)) listener();
  }

  once(event: 'close', listener: () => void): unknown {
    if (event === 'close') this.closeListeners.push(listener);
    return this;
  }
}

const KIB = 1024;
const openSignal = (): AbortSignal => new AbortController().signal;

const sendChunksFillingInitialBudget = async (
  pacer: ReturnType<typeof createLargeResponsePacer>,
  signal: AbortSignal,
): Promise<void> => {
  for (
    let index = 0;
    index < INITIAL_BUDGET_BYTES / PACED_CHUNK_BYTES;
    index += 1
  )
    expect(await pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {})).toBe(
      true,
    );
};

describe('createLargeResponsePacer', () => {
  it('sends a ping before the first write', async () => {
    const session = new FakeSession();
    const pacer = createLargeResponsePacer(session, new VirtualClock());
    let pingsAcceptedAtWrite = -1;
    await pacer.sendPaced(PACED_CHUNK_BYTES, openSignal(), () => {
      pingsAcceptedAtWrite = session.acceptedPingCount;
    });
    expect(pingsAcceptedAtWrite).toBe(1);
  });

  it('uses the initial budget until a delivery rate is measured', () => {
    const pacer = createLargeResponsePacer(
      new FakeSession(),
      new VirtualClock(),
    );
    expect(pacer.currentBudgetBytes()).toBe(INITIAL_BUDGET_BYTES);
  });

  it.each([
    {
      name: 'a 16 ms round trip',
      roundTripMs: 16,
      expectedBudgetBytes: 272_384,
    },
    {
      name: 'a round trip too short to bound the budget',
      roundTripMs: 0.01,
      expectedBudgetBytes: MAX_BUDGET_BYTES,
    },
    {
      name: 'a 9 second round trip',
      roundTripMs: 9_000,
      expectedBudgetBytes: MIN_BUDGET_BYTES,
    },
  ])(
    'sets the budget from the delivery rate and the shortest round trip for $name',
    async ({ roundTripMs, expectedBudgetBytes }) => {
      const clock = new VirtualClock();
      const session = new FakeSession();
      const pacer = createLargeResponsePacer(session, clock);
      await pacer.sendPaced(PACED_CHUNK_BYTES, openSignal(), () => {});
      clock.advance(roundTripMs);
      session.acknowledgeAll();
      expect(pacer.currentBudgetBytes()).toBe(expectedBudgetBytes);
    },
  );

  it('re-sends a refused ping every PING_RETRY_MS while none is outstanding, then keeps the session open', async () => {
    const clock = new VirtualClock();
    const session = new FakeSession();
    session.accepting = false;
    const pacer = createLargeResponsePacer(session, clock);
    expect(
      await pacer.sendPaced(PACED_CHUNK_BYTES, openSignal(), () => {}),
    ).toBe(true);
    const attemptsBefore = session.pingAttempts;
    clock.advance(PING_RETRY_MS * 3);
    expect(session.pingAttempts - attemptsBefore).toBe(3);
    session.accepting = true;
    clock.advance(PING_RETRY_MS);
    expect(session.acceptedPingCount).toBe(1);
    session.acknowledgeAll();
    clock.advance(PING_TIMEOUT_MS);
    expect(session.destroyCount).toBe(0);
  });

  it('keeps the session open and sends the waiting write once timed-out pings cover its budget', async () => {
    const clock = new VirtualClock();
    const session = new FakeSession();
    const pacer = createLargeResponsePacer(session, clock);
    const signal = openSignal();
    await sendChunksFillingInitialBudget(pacer, signal);
    const blockedWrite = jest.fn();
    const blocked = pacer.sendPaced(PACED_CHUNK_BYTES, signal, blockedWrite);
    expect(blockedWrite).not.toHaveBeenCalled();
    clock.advance(PING_TIMEOUT_MS);
    expect(await blocked).toBe(true);
    expect(blockedWrite).toHaveBeenCalledTimes(1);
    expect(session.destroyCount).toBe(0);
    expect(pacer.currentBudgetBytes()).toBe(MIN_BUDGET_BYTES);
  });

  it('returns to the measured budget when a timed-out ping is answered late', async () => {
    const clock = new VirtualClock();
    const session = new FakeSession();
    const pacer = createLargeResponsePacer(session, clock);
    await pacer.sendPaced(PACED_CHUNK_BYTES, openSignal(), () => {});
    clock.advance(PING_TIMEOUT_MS);
    expect(pacer.currentBudgetBytes()).toBe(MIN_BUDGET_BYTES);
    session.acknowledgeOldest();
    expect(pacer.currentBudgetBytes()).toBe(INITIAL_BUDGET_BYTES);
    expect(session.destroyCount).toBe(0);
  });

  it('keeps the session open and drops to the minimum budget when a ping fails', async () => {
    const session = new FakeSession();
    const pacer = createLargeResponsePacer(session, new VirtualClock());
    await pacer.sendPaced(PACED_CHUNK_BYTES, openSignal(), () => {});
    session.failOldest();
    expect(pacer.currentBudgetBytes()).toBe(MIN_BUDGET_BYTES);
    expect(session.destroyCount).toBe(0);
    expect(
      await pacer.sendPaced(PACED_CHUNK_BYTES, openSignal(), () => {}),
    ).toBe(true);
  });

  it('releases a waiting write as not sent when its stream is cancelled', async () => {
    const clock = new VirtualClock();
    const session = new FakeSession();
    const pacer = createLargeResponsePacer(session, clock);
    await sendChunksFillingInitialBudget(pacer, openSignal());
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

  it('releases every waiting write as not sent and cancels every timer when the session closes', async () => {
    const clock = new VirtualClock();
    const session = new FakeSession();
    const pacer = createLargeResponsePacer(session, clock);
    const signal = openSignal();
    await sendChunksFillingInitialBudget(pacer, signal);
    const first = pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {});
    const second = pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {});
    session.destroy();
    expect(await first).toBe(false);
    expect(await second).toBe(false);
    expect(clock.pendingCount()).toBe(0);
    expect(await pacer.sendPaced(PACED_CHUNK_BYTES, signal, () => {})).toBe(
      false,
    );
  });
});

type Segment = { untilMs: number; bytesPerMs: number };
type LinkProfile = { roundTripMs: number; segments: Segment[] };

const mbpsToBytesPerMs = (bitsPerSecond: number): number =>
  bitsPerSecond / 8 / 1000;
const SLOW_RATE = mbpsToBytesPerMs(1_500_000);
const FAST_RATE = mbpsToBytesPerMs(100_000_000);
const SLOW_LINK: LinkProfile = {
  roundTripMs: 260,
  segments: [{ untilMs: Number.POSITIVE_INFINITY, bytesPerMs: SLOW_RATE }],
};
const FAST_LINK: LinkProfile = {
  roundTripMs: 5,
  segments: [{ untilMs: Number.POSITIVE_INFINITY, bytesPerMs: FAST_RATE }],
};
const SLOWING_LINK: LinkProfile = {
  roundTripMs: 260,
  segments: [
    { untilMs: 20, bytesPerMs: FAST_RATE },
    { untilMs: Number.POSITIVE_INFINITY, bytesPerMs: SLOW_RATE },
  ],
};

const IMAGE_COUNT = 4;
const IMAGE_BYTES = 400 * KIB;
const OPERATION_COUNT = 10;
const OPERATION_START_MS = 2_000;
const OPERATION_INTERVAL_MS = 500;
const OPERATION_BYTES = KIB;
const OPERATION_LIMIT_MS = 1_000;
const IMAGE_SLOWDOWN_LIMIT = 1.1;

const transmitEndMs = (
  startMs: number,
  bytes: number,
  segments: Segment[],
): number => {
  let timeMs = startMs;
  let remainingBytes = bytes;
  for (const segment of segments) {
    if (timeMs >= segment.untilMs) continue;
    const capacityBytes = (segment.untilMs - timeMs) * segment.bytesPerMs;
    if (capacityBytes >= remainingBytes)
      return timeMs + remainingBytes / segment.bytesPerMs;
    remainingBytes -= capacityBytes;
    timeMs = segment.untilMs;
  }
  throw new Error('link has no segment for the transfer');
};

class BottleneckLink {
  private freeAtMs = 0;

  constructor(
    private readonly clock: VirtualClock,
    private readonly profile: LinkProfile,
  ) {}

  write(bytes: number): number {
    const startMs = Math.max(this.clock.now(), this.freeAtMs);
    this.freeAtMs = transmitEndMs(startMs, bytes, this.profile.segments);
    return this.freeAtMs;
  }

  pingRoundTripMs(): number {
    return (
      Math.max(this.clock.now(), this.freeAtMs) +
      this.profile.roundTripMs -
      this.clock.now()
    );
  }

  clientReceivesAtMs(serverEndMs: number): number {
    return serverEndMs + this.profile.roundTripMs / 2;
  }
}

class SimulatedSession implements PacedSession {
  inFlight = 0;
  maxInFlight = 0;
  destroyCount = 0;

  constructor(
    private readonly clock: VirtualClock,
    private readonly link: BottleneckLink,
    private readonly acknowledges: boolean,
  ) {}

  ping(payload: Buffer, callback: PingCallback): boolean {
    if (payload.length !== 8) throw new Error('unexpected ping payload size');
    const roundTripMs = this.link.pingRoundTripMs();
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    if (this.acknowledges)
      this.clock.schedule(() => {
        this.inFlight -= 1;
        callback(null, roundTripMs);
      }, roundTripMs);
    return true;
  }

  destroy(): void {
    this.destroyCount += 1;
  }

  once(): unknown {
    return this;
  }
}

type LinkRun = {
  operationLatenciesMs: number[];
  imagesDoneMs: number[];
  session: SimulatedSession;
  budgetBytes: number;
};

const runLink = async (
  profile: LinkProfile,
  paced: boolean,
  options: { withOperations: boolean; acknowledges: boolean },
): Promise<LinkRun> => {
  const clock = new VirtualClock();
  const link = new BottleneckLink(clock, profile);
  const session = new SimulatedSession(clock, link, options.acknowledges);
  const pacer = createLargeResponsePacer(session, clock);
  const signal = openSignal();
  const operationLatenciesMs: number[] = [];
  const imagesDoneMs: number[] = [];

  if (options.withOperations)
    for (let index = 0; index < OPERATION_COUNT; index += 1)
      clock.schedule(
        () => {
          const sentAtMs = clock.now();
          const serverEndMs = link.write(OPERATION_BYTES);
          operationLatenciesMs.push(
            link.clientReceivesAtMs(serverEndMs) - sentAtMs,
          );
        },
        OPERATION_START_MS + index * OPERATION_INTERVAL_MS,
      );

  const sendImages = async (): Promise<void> => {
    for (let image = 0; image < IMAGE_COUNT; image += 1) {
      let lastServerEndMs = 0;
      for (let offset = 0; offset < IMAGE_BYTES; offset += PACED_CHUNK_BYTES) {
        const bytes = Math.min(PACED_CHUNK_BYTES, IMAGE_BYTES - offset);
        if (paced) {
          const sent = await pacer.sendPaced(bytes, signal, () => {
            lastServerEndMs = link.write(bytes);
          });
          if (!sent) throw new Error('paced write was not sent');
        } else lastServerEndMs = link.write(bytes);
      }
      imagesDoneMs.push(link.clientReceivesAtMs(lastServerEndMs));
    }
  };

  let imagesFinished = false;
  const imagesDone = sendImages().then(() => {
    imagesFinished = true;
  });
  const transferFinished = (): boolean =>
    imagesFinished &&
    (!options.withOperations ||
      operationLatenciesMs.length === OPERATION_COUNT);
  while (!transferFinished()) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (transferFinished()) break;
    const next = clock.takeNext();
    if (next === undefined)
      throw new Error('simulated transfer stalled before it finished');
    clock.fire(next);
  }
  await imagesDone;
  return {
    operationLatenciesMs,
    imagesDoneMs,
    session,
    budgetBytes: pacer.currentBudgetBytes(),
  };
};

const lastImageDoneMs = (run: LinkRun): number =>
  run.imagesDoneMs[run.imagesDoneMs.length - 1];

describe('large response pacing on a simulated link', () => {
  it.each([
    { name: 'a 1.5 Mbps link with a 260 ms round trip', profile: SLOW_LINK },
    { name: 'a 100 Mbps link with a 5 ms round trip', profile: FAST_LINK },
  ])(
    'keeps operations within 1000 ms and images within 10% of the unpaced time on $name',
    async ({ profile }) => {
      const unpaced = await runLink(profile, false, {
        withOperations: false,
        acknowledges: true,
      });
      const paced = await runLink(profile, true, {
        withOperations: true,
        acknowledges: true,
      });
      expect(Math.max(...paced.operationLatenciesMs)).toBeLessThanOrEqual(
        OPERATION_LIMIT_MS,
      );
      expect(lastImageDoneMs(paced)).toBeLessThanOrEqual(
        lastImageDoneMs(unpaced) * IMAGE_SLOWDOWN_LIMIT,
      );
    },
  );

  it('keeps operations within 1000 ms and lowers the budget to the slow link rate after a mid-transfer slowdown', async () => {
    const paced = await runLink(SLOWING_LINK, true, {
      withOperations: true,
      acknowledges: true,
    });
    expect(Math.max(...paced.operationLatenciesMs)).toBeLessThanOrEqual(
      OPERATION_LIMIT_MS,
    );
    expect(paced.imagesDoneMs).toHaveLength(IMAGE_COUNT);
    expect(paced.budgetBytes).toBeLessThanOrEqual(
      Math.ceil(SLOW_RATE * (SLOW_LINK.roundTripMs + QUEUE_HEADROOM_MS) * 1.1),
    );
  });

  it('finishes the images, keeps the session open, and stays at the minimum budget when no ping is answered', async () => {
    const run = await runLink(SLOW_LINK, true, {
      withOperations: false,
      acknowledges: false,
    });
    expect(run.imagesDoneMs).toHaveLength(IMAGE_COUNT);
    expect(run.session.destroyCount).toBe(0);
    expect(run.budgetBytes).toBe(MIN_BUDGET_BYTES);
  });

  it('never leaves more than MAX_OUTSTANDING_PINGS pings unanswered', async () => {
    const run = await runLink(
      { roundTripMs: 1_000, segments: FAST_LINK.segments },
      true,
      { withOperations: false, acknowledges: true },
    );
    expect(run.imagesDoneMs).toHaveLength(IMAGE_COUNT);
    expect(run.session.maxInFlight).toBeLessThanOrEqual(MAX_OUTSTANDING_PINGS);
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
