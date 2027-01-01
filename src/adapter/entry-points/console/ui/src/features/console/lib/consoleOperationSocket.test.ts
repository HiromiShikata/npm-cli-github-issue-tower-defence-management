import 'fake-indexeddb/auto';

import {
  persistConsoleActionAndWait,
  removePersistedConsoleAction,
} from '../hooks/consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';
import { ConsoleNetworkError } from './consoleApi';

import {
  CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS,
  CONSOLE_SOCKET_OPEN_TIMEOUT_MS,
  CONSOLE_SOCKET_STAGGER_MS,
  createStatusSocketFallback,
  sendConsoleOperationOverNewSocket,
  sendConsoleOperationOverStaggeredSockets,
  startConsoleActionRetry,
  stopConsoleActionRetry,
  subscribeConsoleActionRetryResponse,
} from './consoleOperationSocket';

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
    const input = {
      apiPath: '/api/triage',
      body: { actionId: 'one' },
      predecessorActionId: 'previous',
    };
    const first = sendConsoleOperationOverNewSocket(input);
    const second = sendConsoleOperationOverNewSocket(input);
    expect(TestSocket.instances).toHaveLength(2);
    for (const socket of TestSocket.instances) {
      expect(new URL(socket.url).pathname).toBe('/api/operations/ws');
      expect(new URL(socket.url).search).toBe('');
      socket.emit('open', new Event('open'));
      expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual(input);
      socket.emit(
        'message',
        new MessageEvent('message', {
          data: JSON.stringify({ statusCode: 202, payload: { ok: true } }),
        }),
      );
    }
    await expect(first).resolves.toEqual({
      statusCode: 202,
      payload: { ok: true },
    });
    await expect(second).resolves.toEqual({
      statusCode: 202,
      payload: { ok: true },
    });
    expect(
      TestSocket.instances.every(
        (socket) => socket.close.mock.calls.length > 0,
      ),
    ).toBe(true);
  });
  it.each(['error', 'close', 'timeout'] as const)(
    'rejects and closes on %s',
    async (failure) => {
      const result = sendConsoleOperationOverNewSocket({
        apiPath: '/api/triage',
        body: {},
      }).catch((error: unknown) => error);
      const socket = TestSocket.instances[0];
      if (failure === 'error') socket.emit('error', new Event('error'));
      if (failure === 'close') socket.emit('close', new Event('close'));
      if (failure === 'timeout')
        await jest.advanceTimersByTimeAsync(CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS);
      expect(await result).toBeInstanceOf(ConsoleNetworkError);
      expect(socket.close).toHaveBeenCalled();
    },
  );
  it('rejects when WebSocket is unavailable', async () => {
    Reflect.deleteProperty(globalThis, 'WebSocket');
    await expect(
      sendConsoleOperationOverNewSocket({ apiPath: '/api/triage', body: {} }),
    ).rejects.toBeInstanceOf(ConsoleNetworkError);
  });
  it('returns a status network failure without opening a socket', async () => {
    const status = createStatusSocketFallback({
      apiPath: '/api/actionstatus',
      body: {},
    });
    const error = new Error('network down');
    await expect(
      status.ask(async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(TestSocket.instances).toHaveLength(0);
  });
  it('exports the specified timing bounds', () => {
    expect(CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS).toBe(15000);
    expect(CONSOLE_SOCKET_STAGGER_MS).toBe(2500);
  });
  it('rejects and closes an unopened socket at the open deadline', async () => {
    let settled = false;
    const outcome = sendConsoleOperationOverNewSocket({
      apiPath: '/api/triage',
      body: {},
    })
      .catch((error: unknown) => error)
      .then((value) => {
        settled = true;
        return value;
      });
    await jest.advanceTimersByTimeAsync(CONSOLE_SOCKET_OPEN_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(await outcome).toBeInstanceOf(ConsoleNetworkError);
    expect(TestSocket.instances[0].close).toHaveBeenCalled();
  });
  it.each([0, 3999])(
    'waits fifteen seconds after a socket opens at %i ms',
    async (openAt) => {
      let settled = false;
      const outcome = sendConsoleOperationOverNewSocket({
        apiPath: '/api/triage',
        body: {},
      })
        .catch((error: unknown) => error)
        .then((value) => {
          settled = true;
          return value;
        });
      await jest.advanceTimersByTimeAsync(openAt);
      TestSocket.instances[0].emit('open', new Event('open'));
      await jest.advanceTimersByTimeAsync(
        CONSOLE_SOCKET_ATTEMPT_TIMEOUT_MS - 1,
      );
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(await outcome).toBeInstanceOf(ConsoleNetworkError);
    },
  );
  it('opens six staggered sockets while opened sockets do not respond', async () => {
    const abort = new AbortController();
    const outcome = sendConsoleOperationOverStaggeredSockets({
      apiPath: '/api/triage',
      body: {},
      signal: abort.signal,
    }).catch((error: unknown) => error);
    for (let count = 1; count <= 6; count += 1) {
      expect(TestSocket.instances).toHaveLength(count);
      TestSocket.instances[count - 1].emit('open', new Event('open'));
      if (count < 6)
        await jest.advanceTimersByTimeAsync(CONSOLE_SOCKET_STAGGER_MS);
    }
    await jest.advanceTimersByTimeAsync(CONSOLE_SOCKET_STAGGER_MS - 1);
    expect(TestSocket.instances).toHaveLength(6);
    abort.abort();
    await outcome;
  });
  it('closes the first staggered socket and stops opening sockets after the second responds', async () => {
    const outcome = sendConsoleOperationOverStaggeredSockets({
      apiPath: '/api/triage',
      body: {},
    });
    TestSocket.instances[0].emit('open', new Event('open'));
    await jest.advanceTimersByTimeAsync(CONSOLE_SOCKET_STAGGER_MS);
    TestSocket.instances[1].emit('open', new Event('open'));
    TestSocket.instances[1].emit(
      'message',
      new MessageEvent('message', {
        data: JSON.stringify({ statusCode: 200, payload: { ok: true } }),
      }),
    );
    await expect(outcome).resolves.toEqual({
      statusCode: 200,
      payload: { ok: true },
    });
    expect(TestSocket.instances[0].close).toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(20000);
    expect(TestSocket.instances).toHaveLength(2);
  });
  it('notifies once and stops replay after a response', async () => {
    const action: ConsoleOfflineQueuedAction = {
      id: 'retry-response',
      actionId: 'retry-response',
      message: 'comment',
      color: 'green',
      enqueuedAt: 1,
      itemUrl: 'https://github.com/example/repository/issues/1',
      projectItemId: 'item',
      itemNumber: 1,
      itemTitle: null,
      repo: 'example/repository',
      nameWithOwner: 'example/repository',
      isPr: false,
      apiPath: '/api/comment',
      requestBody: { body: 'comment' },
    };
    await persistConsoleActionAndWait(action);
    const listener = jest.fn();
    const unsubscribe = subscribeConsoleActionRetryResponse(listener);
    try {
      startConsoleActionRetry({
        actionId: 'retry-response',
        apiPath: '/api/triage',
        body: {},
      });
      TestSocket.instances[0].emit('open', new Event('open'));
      TestSocket.instances[0].emit(
        'message',
        new MessageEvent('message', {
          data: JSON.stringify({ statusCode: 200, payload: { ok: true } }),
        }),
      );
      await jest.advanceTimersByTimeAsync(30000);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(TestSocket.instances).toHaveLength(1);
    } finally {
      unsubscribe();
      stopConsoleActionRetry('retry-response');
      removePersistedConsoleAction(action.id, 'discarded');
    }
  });
  it('stops replay when the persisted action is removed', async () => {
    const action: ConsoleOfflineQueuedAction = {
      id: 'retry-removed',
      actionId: 'retry-removed',
      message: 'comment',
      color: 'green',
      enqueuedAt: 1,
      itemUrl: 'https://github.com/example/repository/issues/1',
      projectItemId: 'item',
      itemNumber: 1,
      itemTitle: null,
      repo: 'example/repository',
      nameWithOwner: 'example/repository',
      isPr: false,
      apiPath: '/api/comment',
      requestBody: { body: 'comment' },
    };
    await persistConsoleActionAndWait(action);
    startConsoleActionRetry({
      actionId: action.id,
      apiPath: action.apiPath,
      body: action.requestBody,
    });
    TestSocket.instances[0].emit('open', new Event('open'));
    removePersistedConsoleAction(action.id, 'discarded');
    await jest.advanceTimersByTimeAsync(10000);
    expect(TestSocket.instances).toHaveLength(1);
    stopConsoleActionRetry(action.id);
  });
});
