import { postConsoleOperation, SUBMIT_HEDGE_DELAY_MS } from './consoleApi';

const response = (): Response =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true }),
  }) as Response;

describe('direct operation confirmation', () => {
  let originalFetch: typeof fetch;
  let originalWebSocket: typeof WebSocket;

  beforeEach(() => {
    originalFetch = global.fetch;
    originalWebSocket = globalThis.WebSocket;
    globalThis.WebSocket = undefined as unknown as typeof WebSocket;
    jest.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    globalThis.WebSocket = originalWebSocket;
    jest.useRealTimers();
  });

  it('aborts the first request when the hedge confirms the operation', async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const ids: string[] = [];
    global.fetch = jest.fn((_url: string, init?: RequestInit) => {
      ids.push(
        (JSON.parse(String(init?.body)) as { actionId: string }).actionId,
      );
      signals.push(init?.signal);
      if (signals.length === 1) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        });
      }
      return Promise.resolve(response());
    }) as unknown as typeof fetch;

    const delivery = postConsoleOperation('/api/triage', {
      actionId: 'direct',
      action: 'close',
    });
    await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS);
    await delivery;

    expect(ids).toEqual(['direct', 'direct']);
    expect(signals[0]?.aborted).toBe(true);
  });
});
