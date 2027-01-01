import { postConsoleOperation, SUBMIT_HEDGE_DELAY_MS } from './consoleApi';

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
    let failFetch: (error: Error) => void = () => undefined;
    globalThis.fetch = jest.fn(
      () =>
        new Promise((_resolve, reject) => {
          failFetch = reject;
        }),
    ) as unknown as typeof fetch;
    const outcome = postConsoleOperation('/api/triage', {
      actionId: 'offline',
      action: 'close',
    }).catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS);
    expect(TestSocket.instances).toHaveLength(1);
    const error = new TypeError('network down');
    failFetch(error);
    expect(await outcome).toBe(error);
    expect(TestSocket.instances[0].close).toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(10000);
    expect(TestSocket.instances).toHaveLength(1);
  });
  it('keeps retrying on new sockets after twenty seconds until the visible page receives a reply', async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    const outcome = postConsoleOperation('/api/triage', {
      actionId: 'fresh',
      action: 'close',
    }).then(
      (value) => value,
      (error: unknown) => error,
    );
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS + 20000);
    expect(TestSocket.instances.length).toBeGreaterThanOrEqual(3);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const socket = TestSocket.instances[TestSocket.instances.length - 1];
    socket.emit('open', new Event('open'));
    expect(JSON.parse(socket.send.mock.calls[0][0])).toMatchObject({
      apiPath: '/api/triage',
      body: { actionId: 'fresh' },
    });
    socket.emit(
      'message',
      new MessageEvent('message', {
        data: JSON.stringify({ statusCode: 200, payload: { ok: true } }),
      }),
    );
    await expect(outcome).resolves.toMatchObject({ ok: true });
  });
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
});
