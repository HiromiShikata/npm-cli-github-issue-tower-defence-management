import 'fake-indexeddb/auto';

import {
  deliverConsoleAction,
  SUBMIT_HEDGE_DELAY_MS,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const action = (actionId: string): ConsoleOfflineQueuedAction => ({
  id: actionId,
  actionId,
  message: 'post comment',
  color: 'green',
  enqueuedAt: 1,
  itemUrl: 'https://github.com/example/repository/issues/1',
  projectItemId: 'project-item-1',
  itemNumber: 1,
  itemTitle: null,
  repo: 'example/repository',
  nameWithOwner: 'example/repository',
  isPr: false,
  apiPath: '/api/comment',
  requestBody: {
    pjcode: 'example',
    issueUrl: 'https://github.com/example/repository/issues/1',
    body: 'post comment',
  },
});

const response = (): Response =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true }),
  }) as Response;

describe('queued operation confirmation', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it('aborts the first request when the hedge confirms the queued action', async () => {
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

    const delivery = deliverConsoleAction(action('queued'));
    await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS);
    await delivery;

    expect(ids).toEqual(['queued', 'queued']);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('releases connection slots so the next queued operation reaches the server within five seconds of undo', async () => {
    let occupied = 0;
    const waiting: Array<() => void> = [];
    const attempts = new Map<string, number>();
    const issued = new Map<string, number>();

    global.fetch = jest.fn((_url: string, init?: RequestInit) => {
      const id = (JSON.parse(String(init?.body)) as { actionId: string })
        .actionId;
      const attempt = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, attempt);
      return new Promise<Response>((resolve, reject) => {
        let started = false;
        let settled = false;
        const release = () => {
          if (settled) return;
          settled = true;
          if (started) occupied -= 1;
          while (occupied < 6 && waiting.length > 0) waiting.shift()?.();
        };
        const abort = () => {
          if (settled) return;
          if (!started) {
            const index = waiting.indexOf(start);
            if (index >= 0) waiting.splice(index, 1);
          }
          release();
          reject(new DOMException('aborted', 'AbortError'));
        };
        const start = () => {
          if (settled) return;
          started = true;
          occupied += 1;
          if (attempt === 1) issued.set(id, Date.now());
          if (attempt > 1) {
            release();
            resolve(response());
          }
        };
        if (init?.signal?.aborted) abort();
        else {
          init?.signal?.addEventListener('abort', abort, { once: true });
          if (occupied < 6) start();
          else waiting.push(start);
        }
      });
    }) as unknown as typeof fetch;

    for (let i = 0; i < 7; i += 1) {
      void deliverConsoleAction(action(`stuck-${i}`));
      await jest.advanceTimersByTimeAsync(SUBMIT_HEDGE_DELAY_MS);
    }
    // The next queued operation is made available after its five-second undo window.
    await jest.advanceTimersByTimeAsync(5000);
    const undoEnd = Date.now();
    void deliverConsoleAction(action('next'));
    await jest.advanceTimersByTimeAsync(5000);

    expect(issued.get('next') ?? Infinity).toBeLessThanOrEqual(undoEnd + 5000);
  });
});
