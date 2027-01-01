import {
  ConsoleOperationRejectedError,
  ConsoleOperationTimeoutError,
  postConsoleOperation,
  SUBMIT_HEDGE_DELAY_MS,
  SUBMIT_REQUEST_TIMEOUT_MS,
} from './consoleApi';

class TestSocket {
  static instances: TestSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  private listeners = new Map<string, EventListener[]>();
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
  send = jest.fn();
  close = jest.fn();
  constructor(_url: string | URL) {
    TestSocket.instances.push(this);
  }
}

describe('operation delivery on fresh connections', () => {
  const originalFetch = globalThis.fetch;
  const originalSocket = globalThis.WebSocket;
  beforeEach(() => {
    jest.useFakeTimers();
    TestSocket.instances = [];
    globalThis.WebSocket = TestSocket as unknown as typeof WebSocket;
    globalThis.fetch = jest.fn(
      () => new Promise(() => undefined),
    ) as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalSocket;
    jest.useRealTimers();
  });
  it('returns a fetch failure and stops a pending socket hedge', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    const failFetch: Array<(error: Error) => void> = [];
    globalThis.fetch = jest.fn(
      () =>
        new Promise((_resolve, reject) => {
          failFetch.push(reject);
        }),
    ) as unknown as typeof fetch;
    const outcome = postConsoleOperation('/api/triage', {
      actionId: 'offline',
      action: 'close',
    }).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS);
    expect(TestSocket.instances).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(500);
    expect(TestSocket.instances).toHaveLength(1);
    const error = new TypeError('network down');
    failFetch[0](error);
    await Promise.resolve();
    failFetch[1](new TypeError('second failure'));
    expect(await outcome).toBe(error);
    expect(TestSocket.instances[0].close).toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(10000);
    expect(TestSocket.instances).toHaveLength(1);
  });
  it('times out an unresponsive request after fifteen seconds without WebSocket', async () => {
    globalThis.WebSocket = undefined as unknown as typeof WebSocket;
    const outcome = postConsoleOperation('/api/triage', {
      actionId: 'without-socket',
      action: 'close',
    }).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(14999);
    let settled = false;
    void outcome.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(await outcome).toBeInstanceOf(ConsoleOperationTimeoutError);
  });

  it('sends the second HTTP attempt after two seconds and opens a socket after another 500 ms', async () => {
    const outcome = postConsoleOperation('/api/triage', {
      actionId: 'same-action',
      action: 'close',
    }).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(1999);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    const calls = (globalThis.fetch as jest.Mock).mock.calls;
    expect(calls).toHaveLength(2);
    expect(
      calls.map((call) => JSON.parse(String(call[1].body)).actionId),
    ).toEqual(['same-action', 'same-action']);
    expect(TestSocket.instances).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(500);
    expect(TestSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(12500);
    await outcome;
  });

  it('does not open a WebSocket when the second HTTP attempt succeeds', async () => {
    globalThis.fetch = jest
      .fn()
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true }),
      }) as unknown as typeof fetch;
    const outcome = postConsoleOperation('/api/triage', {
      actionId: 'second-http-success',
      action: 'close',
    });
    await jest.advanceTimersByTimeAsync(2000);
    await expect(outcome).resolves.toEqual({ ok: true });
    expect(TestSocket.instances).toHaveLength(0);
  });

  it('times out both transports after fifteen seconds', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    const outcome = postConsoleOperation('/api/triage', {
      actionId: 'fresh',
      action: 'close',
    }).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(SUBMIT_REQUEST_TIMEOUT_MS);
    expect(await outcome).toBeInstanceOf(ConsoleOperationTimeoutError);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    expect(TestSocket.instances.length).toBeGreaterThanOrEqual(1);
    expect(TestSocket.instances[0].close).toHaveBeenCalled();
  });
  it.each([
    [200, { ok: true }, false],
    [403, { ok: false, error: 'forbidden' }, true],
    [200, { ok: false, error: 'rejected' }, true],
  ])(
    'settles from socket response %i',
    async (statusCode, payload, rejected) => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      const outcome = postConsoleOperation('/api/triage', {
        actionId: `socket-${statusCode}-${rejected}`,
        action: 'close',
      }).catch((error: unknown) => error);
      await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS);
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      expect(TestSocket.instances).toHaveLength(0);
      await jest.advanceTimersByTimeAsync(500);
      expect(TestSocket.instances).toHaveLength(1);
      const socket = TestSocket.instances[0];
      socket.emit('open', new Event('open'));
      expect(JSON.parse(socket.send.mock.calls[0][0])).toMatchObject({
        apiPath: '/api/triage',
        body: { action: 'close' },
      });
      socket.emit(
        'message',
        new MessageEvent('message', {
          data: JSON.stringify({ statusCode, payload }),
        }),
      );
      const result = await outcome;
      if (rejected)
        expect(result).toBeInstanceOf(ConsoleOperationRejectedError);
      else expect(result).toEqual(payload);
      expect(socket.close).toHaveBeenCalled();
    },
  );
  it('retries a stalled action-status poll within five seconds', async () => {
    const jsonResponse = (payload: unknown): Response =>
      ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(payload),
      }) as Response;
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          state: 'in_progress',
          actionId: 'poll-action',
        }),
      )
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockResolvedValue(
        jsonResponse({ ok: true, state: 'completed', result: { ok: true } }),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const outcome = postConsoleOperation('/api/triage', {
      actionId: 'poll-action',
      action: 'close',
    }).then(
      (value) => value,
      (error: unknown) => error,
    );
    await jest.advanceTimersByTimeAsync(5000);
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        String(url).includes('/api/actionstatus'),
      ).length,
    ).toBeGreaterThanOrEqual(2);
    await expect(outcome).resolves.toEqual({ ok: true });
  });
  it('stops opening sockets after a socket response', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    const outcome = postConsoleOperation('/api/triage', {
      actionId: 'stop-on-response',
      action: 'close',
    });
    await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS);
    expect(TestSocket.instances).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(500);
    expect(TestSocket.instances).toHaveLength(1);
    TestSocket.instances[0].emit(
      'message',
      new MessageEvent('message', {
        data: JSON.stringify({ statusCode: 200, payload: { ok: true } }),
      }),
    );
    await expect(outcome).resolves.toEqual({ ok: true });
    await jest.advanceTimersByTimeAsync(SUBMIT_REQUEST_TIMEOUT_MS);
    expect(TestSocket.instances).toHaveLength(1);
  });

  it('does not open more sockets while the page is hidden', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    const outcome = postConsoleOperation('/api/triage', {
      actionId: 'stop-when-hidden',
      action: 'close',
    }).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS);
    expect(TestSocket.instances).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(500);
    expect(TestSocket.instances).toHaveLength(1);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await jest.advanceTimersByTimeAsync(
      SUBMIT_REQUEST_TIMEOUT_MS - SUBMIT_HEDGE_DELAY_MS - 500,
    );
    expect(await outcome).toBeInstanceOf(ConsoleOperationTimeoutError);
    expect(TestSocket.instances).toHaveLength(1);
  });

  it('does not open another socket while the same action socket is unanswered', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    const outcome = postConsoleOperation('/api/triage', {
      actionId: 'single-socket',
      action: 'close',
    }).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS);
    expect(TestSocket.instances).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(500);
    expect(TestSocket.instances).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(3000);
    const socketCount = TestSocket.instances.length;
    await jest.advanceTimersByTimeAsync(SUBMIT_REQUEST_TIMEOUT_MS);
    await outcome;
    expect(socketCount).toBe(1);
  });
});
