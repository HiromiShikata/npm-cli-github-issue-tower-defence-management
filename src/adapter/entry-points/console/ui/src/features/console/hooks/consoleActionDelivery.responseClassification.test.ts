import { setImmediate as realSetImmediate } from 'node:timers';
import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

import {
  CONSOLE_SERVER_REACHABLE_EVENT,
  ConsoleNetworkError,
  ConsoleOperationRejectedError,
  CREATE_ISSUE_OPERATION_PATH,
} from '../lib/consoleApi';
import {
  deliverConsoleAction,
  SUBMIT_REQUEST_TIMEOUT_MS,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const makeAction = (id: string): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: `message-${id}`,
  color: 'green',
  enqueuedAt: 1,
  itemUrl: 'https://github.com/owner/repo/issues/1',
  projectItemId: 'item-1',
  itemNumber: 1,
  repo: 'repo',
  nameWithOwner: 'owner/repo',
  isPr: false,
  apiPath: `/api/${id}`,
  requestBody: { pjcode: 'pj', url: 'https://github.com/owner/repo/issues/1' },
});

const responseWithJson = (status: number, payload: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  }) as Response;

const waitUntilCalled = async (mock: jest.Mock): Promise<void> => {
  while (mock.mock.calls.length === 0) {
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  }
};

describe('deliverConsoleAction response classification', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it('preserves the server error for HTTP 502', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        responseWithJson(502, { error: 'GitHub rate limit exceeded' }),
      ) as unknown as typeof fetch;

    const error = await deliverConsoleAction(makeAction('502')).catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(ConsoleOperationRejectedError);
    expect(error).not.toBeInstanceOf(ConsoleNetworkError);
    expect((error as Error).message).toBe('GitHub rate limit exceeded');
  });

  it('preserves the server error for HTTP 503', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        responseWithJson(503, { error: 'upstream busy' }),
      ) as unknown as typeof fetch;

    const error = await deliverConsoleAction(makeAction('503')).catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(ConsoleOperationRejectedError);
    expect(error).not.toBeInstanceOf(ConsoleNetworkError);
    expect((error as Error).message).toBe('upstream busy');
  });

  it('never classifies a create-issue request that got an HTTP error response as a network error', async () => {
    const cases: { status: number; error: string }[] = [
      { status: 400, error: 'title is required' },
      { status: 404, error: 'project not found' },
      { status: 500, error: 'GitHub unavailable' },
      { status: 502, error: 'GitHub rate limit exceeded' },
      { status: 503, error: 'upstream busy' },
    ];
    const outcomes: {
      status: number;
      isNetworkError: boolean;
      message: string;
    }[] = [];

    for (const [index, testCase] of cases.entries()) {
      global.fetch = jest
        .fn()
        .mockResolvedValue(
          responseWithJson(testCase.status, { error: testCase.error }),
        ) as unknown as typeof fetch;

      const error = await deliverConsoleAction({
        ...makeAction(`create-issue-${index}`),
        apiPath: CREATE_ISSUE_OPERATION_PATH,
      }).catch((cause: unknown) => cause);

      outcomes.push({
        status: testCase.status,
        isNetworkError: error instanceof ConsoleNetworkError,
        message: (error as Error).message,
      });
    }

    expect(outcomes).toEqual(
      cases.map((testCase) => ({
        status: testCase.status,
        isNetworkError: false,
        message: testCase.error,
      })),
    );
  });

  it('announces that the server is reachable after a successful submit', async () => {
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent');
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        responseWithJson(200, { ok: true, id: 'payload-1' }),
      ) as unknown as typeof fetch;

    await deliverConsoleAction(makeAction('reachable'));

    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: CONSOLE_SERVER_REACHABLE_EVENT }),
    );
    dispatchSpy.mockRestore();
  });

  it('deduplicates concurrent submits with the same action id', async () => {
    let resolveResponse: ((response: Response) => void) | undefined;
    const responsePromise = new Promise<Response>((resolve) => {
      resolveResponse = resolve;
    });
    const fetchMock = jest.fn(() => responsePromise);
    global.fetch = fetchMock as unknown as typeof fetch;
    const action = makeAction('same-id');

    const first = deliverConsoleAction(action);
    const second = deliverConsoleAction(action);
    await waitUntilCalled(fetchMock);
    resolveResponse?.(responseWithJson(200, { ok: true, value: 'same' }));

    await expect(Promise.all([first, second])).resolves.toEqual([
      { ok: true, value: 'same' },
      { ok: true, value: 'same' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('classifies a fetch TypeError as a network error', async () => {
    global.fetch = jest
      .fn()
      .mockRejectedValue(
        new TypeError('Failed to fetch'),
      ) as unknown as typeof fetch;

    await expect(
      deliverConsoleAction(makeAction('type-error')),
    ).rejects.toBeInstanceOf(ConsoleNetworkError);
  });

  it('classifies an aborted submit after the timeout as a network error', async () => {
    jest.useFakeTimers();
    global.fetch = jest.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    ) as unknown as typeof fetch;

    const submit = deliverConsoleAction(makeAction('timeout'));
    jest.advanceTimersByTime(SUBMIT_REQUEST_TIMEOUT_MS);

    await expect(submit).rejects.toBeInstanceOf(ConsoleNetworkError);
  });

  it('rejects a successful HTTP response whose payload reports failure', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        responseWithJson(200, { ok: false, error: 'nope' }),
      ) as unknown as typeof fetch;

    await expect(
      deliverConsoleAction(makeAction('payload-error')),
    ).rejects.toMatchObject({
      name: 'ConsoleOperationRejectedError',
      message: 'nope',
    });
  });
});
