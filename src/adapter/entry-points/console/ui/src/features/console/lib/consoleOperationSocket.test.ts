import { ConsoleNetworkError } from './consoleApi';

const socketModule = require('./consoleOperationSocket') as { sendConsoleOperationOverNewSocket: (input: { apiPath: string; body: Record<string, unknown>; predecessorActionId?: string }) => Promise<unknown>; CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS: number; CONSOLE_SOCKET_RETRY_DELAY_MS: number };
const { sendConsoleOperationOverNewSocket, CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS, CONSOLE_SOCKET_RETRY_DELAY_MS } = socketModule;

class TestSocket {
  static instances: TestSocket[] = [];
  readonly url: string;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  private listeners = new Map<string, EventListener[]>();
  addEventListener(type: string, listener: EventListener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener));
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
  constructor(url: string | URL) {
    this.url = String(url);
    TestSocket.instances.push(this);
  }
}

describe('fresh operation socket', () => {
  const original = globalThis.WebSocket;
  beforeEach(() => {
    jest.useFakeTimers();
    TestSocket.instances = [];
    globalThis.WebSocket = TestSocket as unknown as typeof WebSocket;
  });
  afterEach(() => {
    globalThis.WebSocket = original;
    jest.useRealTimers();
  });
  it('opens a distinct socket for every operation, sends its envelope, and closes after replies', async () => {
    const input = { apiPath: '/api/triage', body: { actionId: 'one' }, predecessorActionId: 'previous' };
    const first = sendConsoleOperationOverNewSocket(input);
    const second = sendConsoleOperationOverNewSocket(input);
    expect(TestSocket.instances).toHaveLength(2);
    for (const socket of TestSocket.instances) {
      expect(new URL(socket.url).pathname).toBe('/api/operations/ws');
      expect(new URL(socket.url).search).toBe('');
      socket.emit('open', new Event('open'));
      expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual(input);
      socket.emit('message', new MessageEvent('message', { data: JSON.stringify({ statusCode: 202, payload: { ok: true } }) }));
    }
    await expect(first).resolves.toEqual({ statusCode: 202, payload: { ok: true } });
    await expect(second).resolves.toEqual({ statusCode: 202, payload: { ok: true } });
    expect(TestSocket.instances.every((socket) => socket.close.mock.calls.length > 0)).toBe(true);
  });
  it.each(['error', 'close', 'timeout'] as const)('rejects and closes on %s', async (failure) => {
    const result = sendConsoleOperationOverNewSocket({ apiPath: '/api/triage', body: {} }).catch((error: unknown) => error);
    const socket = TestSocket.instances[0];
    if (failure === 'error') socket.emit('error', new Event('error'));
    if (failure === 'close') socket.emit('close', new Event('close'));
    if (failure === 'timeout') await jest.advanceTimersByTimeAsync(CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS);
    expect(await result).toBeInstanceOf(ConsoleNetworkError);
    expect(socket.close).toHaveBeenCalled();
  });
  it('rejects when WebSocket is unavailable', async () => {
    Reflect.deleteProperty(globalThis, 'WebSocket');
    await expect(sendConsoleOperationOverNewSocket({ apiPath: '/api/triage', body: {} })).rejects.toBeInstanceOf(ConsoleNetworkError);
  });
  it('exports the specified timing bounds', () => {
    expect(CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS).toBe(2000);
    expect(CONSOLE_SOCKET_RETRY_DELAY_MS).toBe(500);
  });
});
