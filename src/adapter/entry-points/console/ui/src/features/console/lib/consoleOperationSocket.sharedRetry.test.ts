import { ConsoleNetworkError } from './consoleApi';
import * as operationSocket from './consoleOperationSocket';

type SharedSend = (input: {
  apiPath: string;
  body: Record<string, unknown>;
  predecessorActionId?: string;
  signal?: AbortSignal;
}) => Promise<{ statusCode: number; payload: unknown }>;

class TestSocket {
  static instances: TestSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  private listeners = new Map<string, EventListener[]>();
  send = jest.fn();
  close = jest.fn();
  constructor(_url: string | URL) {
    TestSocket.instances.push(this);
  }
  addEventListener(type: string, listener: EventListener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((item) => item !== listener),
    );
  }
  emit(type: string, event: Event): void {
    if (type === 'open') this.onopen?.();
    if (type === 'close') this.onclose?.();
    if (type === 'error') this.onerror?.();
    if (type === 'message') this.onmessage?.(event as MessageEvent);
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

const send: SharedSend = (input) => {
  const sharedSend = (
    operationSocket as unknown as {
      sendConsoleOperationOverSharedSocket?: SharedSend;
    }
  ).sendConsoleOperationOverSharedSocket;
  if (sharedSend === undefined)
    throw new Error('Missing export: sendConsoleOperationOverSharedSocket');
  return sharedSend(input);
};
const envelope = (
  socket: TestSocket,
  index: number,
): { requestId: string; body: { actionId: string } } =>
  JSON.parse(socket.send.mock.calls[index][0]);
const reply = (
  socket: TestSocket,
  requestId: string | null,
  payload: string,
): void => {
  socket.emit(
    'message',
    new MessageEvent('message', {
      data: JSON.stringify({
        statusCode: 200,
        payload,
        ...(requestId === null ? {} : { requestId }),
      }),
    }),
  );
};

const reply401 = (socket: TestSocket, requestId: string): void => {
  socket.emit(
    'message',
    new MessageEvent('message', {
      data: JSON.stringify({
        statusCode: 401,
        payload: 'Unauthorized',
        requestId,
      }),
    }),
  );
};

const installSerialSocketModel = (): {
  sends: Array<{ actionId: string; at: number }>;
  maxEstablishing: () => number;
  restore: () => void;
} => {
  const previous = globalThis.WebSocket;
  const sends: Array<{ actionId: string; at: number }> = [];
  const waiting: SerialSocket[] = [];
  let progressing: SerialSocket | undefined;
  let establishing = 0;
  let peak = 0;
  const pump = (): void => {
    if (progressing !== undefined) return;
    const next = waiting.shift();
    if (next === undefined) return;
    progressing = next;
    next.timer = setTimeout(() => {
      progressing = undefined;
      next.open = true;
      establishing -= 1;
      next.onopen?.();
      pump();
    }, 2_000);
  };
  class SerialSocket {
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    open = false;
    closed = false;
    timer?: ReturnType<typeof setTimeout>;
    send = jest.fn((data: string) => {
      const body = (JSON.parse(data) as { body: { actionId: string } }).body;
      sends.push({ actionId: body.actionId, at: Date.now() });
    });
    close = jest.fn(() => {
      if (this.closed) return;
      this.closed = true;
      if (!this.open) establishing -= 1;
      const index = waiting.indexOf(this);
      if (index !== -1) waiting.splice(index, 1);
      if (progressing === this) {
        clearTimeout(this.timer);
        progressing = undefined;
      }
      pump();
    });
    constructor(_url: string | URL) {
      establishing += 1;
      peak = Math.max(peak, establishing);
      waiting.push(this);
      pump();
    }
  }
  globalThis.WebSocket = SerialSocket as unknown as typeof WebSocket;
  return {
    sends,
    maxEstablishing: () => peak,
    restore: () => {
      globalThis.WebSocket = previous;
    },
  };
};

describe('shared operation retry socket', () => {
  const original = globalThis.WebSocket;
  let abort: AbortController;
  let clockEpoch = Date.now();
  const start = (actionId: string): ReturnType<SharedSend> =>
    send({ apiPath: '/api/triage', body: { actionId }, signal: abort.signal });
  beforeEach(() => {
    clockEpoch += 3_600_000;
    jest.useFakeTimers({ now: clockEpoch });
    TestSocket.instances = [];
    globalThis.WebSocket = TestSocket as unknown as typeof WebSocket;
    abort = new AbortController();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });
  afterEach(() => {
    abort.abort();
    globalThis.WebSocket = original;
    jest.useRealTimers();
  });
  it('sends requests in press order on one socket and matches reverse-order replies', async () => {
    const first = start('first');
    const second = start('second');
    expect(TestSocket.instances).toHaveLength(1);
    const socket = TestSocket.instances[0];
    socket.emit('open', new Event('open'));
    const firstEnvelope = envelope(socket, 0);
    const secondEnvelope = envelope(socket, 1);
    expect([firstEnvelope.body.actionId, secondEnvelope.body.actionId]).toEqual(
      ['first', 'second'],
    );
    expect(firstEnvelope.requestId).toEqual(expect.any(String));
    expect(secondEnvelope.requestId).toEqual(expect.any(String));
    expect(firstEnvelope.requestId).not.toBe(secondEnvelope.requestId);
    reply(socket, secondEnvelope.requestId, 'second');
    reply(socket, firstEnvelope.requestId, 'first');
    await expect(first).resolves.toEqual({ statusCode: 200, payload: 'first' });
    await expect(second).resolves.toEqual({
      statusCode: 200,
      payload: 'second',
    });
    expect(socket.close).toHaveBeenCalled();
  });
  it('opens only one connecting socket and replaces it after the four-second deadline', async () => {
    const first = start('first').catch(() => null);
    const second = start('second').catch(() => null);
    expect(TestSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(4000);
    expect(TestSocket.instances[0].close).toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(2500);
    expect(TestSocket.instances.length).toBeGreaterThanOrEqual(2);
    abort.abort();
    await Promise.all([first, second]);
  });
  it('replays every unanswered request in order and accepts a late old reply', async () => {
    const first = start('first');
    const second = start('second');
    const old = TestSocket.instances[0];
    old.emit('open', new Event('open'));
    const firstId = envelope(old, 0).requestId;
    await jest.advanceTimersByTimeAsync(2500);
    const fresh = TestSocket.instances[1];
    expect(fresh).toBeDefined();
    fresh.emit('open', new Event('open'));
    expect(
      fresh.send.mock.calls.map(
        (_, index) => envelope(fresh, index).body.actionId,
      ),
    ).toEqual(['first', 'second']);
    const firstResolved = jest.fn();
    const secondResolved = jest.fn();
    void first.then(firstResolved);
    void second.then(secondResolved);
    reply(old, firstId, 'first');
    await Promise.resolve();
    expect(fresh.send).toHaveBeenCalledTimes(2);
    reply(fresh, envelope(fresh, 0).requestId, 'duplicate');
    reply(fresh, envelope(fresh, 1).requestId, 'second');
    await Promise.resolve();
    expect(firstResolved).toHaveBeenCalledTimes(1);
    expect(secondResolved).toHaveBeenCalledTimes(1);
    await expect(first).resolves.toEqual({ statusCode: 200, payload: 'first' });
    await expect(second).resolves.toEqual({
      statusCode: 200,
      payload: 'second',
    });
  });
  it('accepts an old server reply without an id and retries remaining requests after close', async () => {
    const first = start('first');
    const second = start('second');
    const old = TestSocket.instances[0];
    old.emit('open', new Event('open'));
    reply(old, null, 'first');
    old.emit('close', new Event('close'));
    await jest.advanceTimersByTimeAsync(2500);
    const fresh = TestSocket.instances[1];
    fresh.emit('open', new Event('open'));
    expect(envelope(fresh, 0).body.actionId).toBe('second');
    reply(fresh, null, 'second');
    await expect(first).resolves.toEqual({ statusCode: 200, payload: 'first' });
    await expect(second).resolves.toEqual({
      statusCode: 200,
      payload: 'second',
    });
  });
  it('aborts only the requested operation', async () => {
    const firstAbort = new AbortController();
    const first = send({
      apiPath: '/api/triage',
      body: { actionId: 'first' },
      signal: firstAbort.signal,
    });
    const rejected = expect(first).rejects.toBeInstanceOf(ConsoleNetworkError);
    const second = start('second');
    const socket = TestSocket.instances[0];
    socket.emit('open', new Event('open'));
    firstAbort.abort();
    reply(socket, envelope(socket, 1).requestId, 'second');
    await rejected;
    await expect(second).resolves.toEqual({
      statusCode: 200,
      payload: 'second',
    });
  });
  it('waits for the page to become visible before opening', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    const result = start('first');
    await jest.advanceTimersByTimeAsync(5000);
    expect(TestSocket.instances).toHaveLength(0);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    const socket = TestSocket.instances[0];
    socket.emit('open', new Event('open'));
    reply(socket, envelope(socket, 0).requestId, 'first');
    await result;
  });
  it('immediately sends a request that arrives while a socket is open', async () => {
    const first = start('first');
    const socket = TestSocket.instances[0];
    socket.emit('open', new Event('open'));
    const second = start('second');
    expect(TestSocket.instances).toHaveLength(1);
    expect(envelope(socket, 1).body.actionId).toBe('second');
    reply(socket, envelope(socket, 0).requestId, 'first');
    reply(socket, envelope(socket, 1).requestId, 'second');
    await Promise.all([first, second]);
  });

  it('resends an operation after six unanswered sockets once the network recovers while the page is visible', async () => {
    const result = start('recovered');
    void result.catch(() => undefined);

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const socket = TestSocket.instances[attempt];
      socket.emit('open', new Event('open'));
      socket.emit('close', new Event('close'));
      await jest.advanceTimersByTimeAsync(2500);
    }

    await jest.advanceTimersByTimeAsync(0);

    expect(TestSocket.instances).toHaveLength(7);
    const recovered = TestSocket.instances[6];
    recovered.emit('open', new Event('open'));
    reply(recovered, envelope(recovered, 0).requestId, 'recovered');
    await expect(result).resolves.toEqual({
      statusCode: 200,
      payload: 'recovered',
    });
  });

  it('resends after six open sockets stay silent once the network recovers while the page is visible', async () => {
    const result = start('silent-recovered');
    void result.catch(() => undefined);

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const socket = TestSocket.instances[attempt];
      socket.emit('open', new Event('open'));
      if (attempt < 5) await jest.advanceTimersByTimeAsync(2500);
    }
    expect(TestSocket.instances).toHaveLength(6);

    await jest.advanceTimersByTimeAsync(2500);

    expect(TestSocket.instances).toHaveLength(7);
    const recovered = TestSocket.instances[6];
    recovered.emit('open', new Event('open'));
    reply(recovered, envelope(recovered, 0).requestId, 'silent-recovered');
    await expect(result).resolves.toEqual({
      statusCode: 200,
      payload: 'silent-recovered',
    });
  });

  it('delivers within 5 seconds after connections recover when media requests occupy connection slots', async () => {
    const result = start('media-saturated');
    void result.catch(() => undefined);
    const stalled = TestSocket.instances[0];
    stalled.emit('open', new Event('open'));

    await jest.advanceTimersByTimeAsync(10000);
    const socketCountBeforeRecovery = TestSocket.instances.length;
    await jest.advanceTimersByTimeAsync(5000);

    expect(TestSocket.instances.length).toBeGreaterThan(
      socketCountBeforeRecovery,
    );
    const recovered = TestSocket.instances.at(-1);
    if (recovered === undefined) throw new Error('Missing recovered socket');
    recovered.emit('open', new Event('open'));
    reply(recovered, envelope(recovered, 0).requestId, 'media-saturated');
    await expect(result).resolves.toEqual({
      statusCode: 200,
      payload: 'media-saturated',
    });
  });

  it('answers an id-less reply on a socket that sent nothing only when one operation waits', async () => {
    const only = start('only');
    reply(TestSocket.instances[0], null, 'only');
    await expect(only).resolves.toEqual({ statusCode: 200, payload: 'only' });

    await jest.advanceTimersByTimeAsync(
      operationSocket.CONSOLE_SOCKET_STAGGER_MS,
    );
    const first = start('first');
    const second = start('second');
    const unsent = TestSocket.instances[1];
    reply(unsent, null, 'ignored');
    const settled = jest.fn();
    void first.then(settled, settled);
    void second.then(settled, settled);
    await jest.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();
    unsent.emit('open', new Event('open'));
    reply(unsent, envelope(unsent, 0).requestId, 'first');
    reply(unsent, envelope(unsent, 1).requestId, 'second');
    await expect(first).resolves.toEqual({ statusCode: 200, payload: 'first' });
    await expect(second).resolves.toEqual({
      statusCode: 200,
      payload: 'second',
    });
  });

  it('binds an id-less reply to the first operation sent on that socket only', async () => {
    const first = start('first');
    const second = start('second');
    const socket = TestSocket.instances[0];
    socket.emit('open', new Event('open'));
    expect(envelope(socket, 0).body.actionId).toBe('first');
    expect(envelope(socket, 1).body.actionId).toBe('second');
    reply(socket, null, 'first');
    await expect(first).resolves.toEqual({ statusCode: 200, payload: 'first' });
    const settled = jest.fn();
    void second.then(settled, settled);
    await jest.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();
    reply(socket, envelope(socket, 1).requestId, 'second');
    await expect(second).resolves.toEqual({
      statusCode: 200,
      payload: 'second',
    });
  });
  it('keeps a connecting socket open while an operation still waits when another socket gets a reply', async () => {
    const first = start('first');
    const firstSocket = TestSocket.instances[0];
    firstSocket.emit('open', new Event('open'));
    await jest.advanceTimersByTimeAsync(
      operationSocket.CONSOLE_SOCKET_STAGGER_MS,
    );
    expect(TestSocket.instances).toHaveLength(2);
    const connecting = TestSocket.instances[1];
    const second = start('second');
    reply(firstSocket, envelope(firstSocket, 0).requestId, 'first');
    await expect(first).resolves.toEqual({ statusCode: 200, payload: 'first' });
    expect(connecting.close).not.toHaveBeenCalled();
    connecting.emit('open', new Event('open'));
    expect(connecting.send).toHaveBeenCalledTimes(1);
    reply(connecting, envelope(connecting, 0).requestId, 'second');
    await expect(second).resolves.toEqual({
      statusCode: 200,
      payload: 'second',
    });
  });

  it('starts the next connection immediately once the open timeout passes 2.5 seconds after the previous start', async () => {
    const result = start('late');
    void result.catch(() => undefined);
    expect(TestSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(
      operationSocket.CONSOLE_SOCKET_OPEN_TIMEOUT_MS,
    );
    await jest.advanceTimersByTimeAsync(1);
    expect(TestSocket.instances).toHaveLength(2);
  });

  it('waits until 2.5 seconds after the previous start when a connection closes early', async () => {
    const result = start('early');
    void result.catch(() => undefined);
    await jest.advanceTimersByTimeAsync(1000);
    TestSocket.instances[0].emit('close', new Event('close'));
    await jest.advanceTimersByTimeAsync(
      operationSocket.CONSOLE_SOCKET_STAGGER_MS - 1000 - 1,
    );
    expect(TestSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(TestSocket.instances).toHaveLength(2);
  });

  it('reconnects and sends the operation when sending on the open socket throws', async () => {
    const warm = start('warm');
    void warm.catch(() => undefined);
    const firstSocket = TestSocket.instances[0];
    firstSocket.emit('open', new Event('open'));
    firstSocket.send.mockImplementationOnce(() => {
      throw new Error('socket closed');
    });
    const result = start('after-throw');
    void result.catch(() => undefined);
    await jest.advanceTimersByTimeAsync(
      operationSocket.CONSOLE_SOCKET_STAGGER_MS,
    );
    expect(firstSocket.send).toHaveBeenCalledTimes(2);
    expect(TestSocket.instances).toHaveLength(2);
    const recovered = TestSocket.instances[1];
    recovered.emit('open', new Event('open'));
    const sentActionIds = recovered.send.mock.calls.map(
      (call) => JSON.parse(call[0]).body.actionId,
    );
    expect(sentActionIds).toContain('after-throw');
    reply(
      recovered,
      envelope(recovered, sentActionIds.indexOf('after-throw')).requestId,
      'after-throw',
    );
    await expect(result).resolves.toEqual({
      statusCode: 200,
      payload: 'after-throw',
    });
  });

  it('resends an operation whose socket closed without a reply, instead of settling it', async () => {
    const result = start('unanswered');
    const settled = jest.fn();
    result.then(settled, settled);
    TestSocket.instances[0].emit('open', new Event('open'));
    TestSocket.instances[0].emit('close', new Event('close'));
    await jest.advanceTimersByTimeAsync(
      operationSocket.CONSOLE_SOCKET_STAGGER_MS,
    );
    expect(settled).not.toHaveBeenCalled();
    const recovered = TestSocket.instances[1];
    recovered.emit('open', new Event('open'));
    expect(JSON.parse(recovered.send.mock.calls[0][0]).body.actionId).toBe(
      'unanswered',
    );
    reply(recovered, envelope(recovered, 0).requestId, 'unanswered');
    await expect(result).resolves.toEqual({
      statusCode: 200,
      payload: 'unanswered',
    });
  });

  it('resends an operation refused with 401 over a new connection instead of settling it, and stops sending on the refused socket', async () => {
    const result = start('refused');
    const settled = jest.fn();
    result.then(settled, settled);
    const refusedSocket = TestSocket.instances[0];
    refusedSocket.emit('open', new Event('open'));
    reply401(refusedSocket, envelope(refusedSocket, 0).requestId);
    await jest.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();
    const later = start('later');
    await jest.advanceTimersByTimeAsync(
      operationSocket.CONSOLE_SOCKET_STAGGER_MS,
    );
    const recovered = TestSocket.instances[1];
    expect(recovered).toBeDefined();
    recovered.emit('open', new Event('open'));
    expect(
      recovered.send.mock.calls.map(
        (call) => JSON.parse(call[0] as string).body.actionId,
      ),
    ).toEqual(['refused', 'later']);
    expect(refusedSocket.send.mock.calls).toHaveLength(1);
    reply(recovered, envelope(recovered, 0).requestId, 'accepted refused');
    reply(recovered, envelope(recovered, 1).requestId, 'accepted later');
    await expect(result).resolves.toEqual({
      statusCode: 200,
      payload: 'accepted refused',
    });
    await expect(later).resolves.toEqual({
      statusCode: 200,
      payload: 'accepted later',
    });
  });

  it('sends a later result check within 2.5 seconds while earlier result checks wait for serial connections', async () => {
    const model = installSerialSocketModel();
    const controllers: AbortController[] = [];
    const askStatus = (actionId: string): number => {
      const controller = new AbortController();
      controllers.push(controller);
      const fallback = operationSocket.createStatusSocketFallback({
        apiPath: '/api/actionstatus',
        body: { actionId },
        signal: controller.signal,
      });
      void fallback.ask(() => Promise.resolve(null));
      return Date.now();
    };
    try {
      for (const actionId of ['op-1', 'op-2', 'op-3']) {
        askStatus(actionId);
        await jest.advanceTimersByTimeAsync(1_000);
      }
      const startedAt = askStatus('op-4');
      await jest.advanceTimersByTimeAsync(
        operationSocket.CONSOLE_SOCKET_STAGGER_MS,
      );
      const sent = model.sends.find((item) => item.actionId === 'op-4');
      expect(sent).toBeDefined();
      expect(
        (sent?.at ?? Number.POSITIVE_INFINITY) - startedAt,
      ).toBeLessThanOrEqual(operationSocket.CONSOLE_SOCKET_STAGGER_MS);
      expect(model.maxEstablishing()).toBeLessThanOrEqual(1);
    } finally {
      for (const controller of controllers) controller.abort();
      model.restore();
    }
  });
});
