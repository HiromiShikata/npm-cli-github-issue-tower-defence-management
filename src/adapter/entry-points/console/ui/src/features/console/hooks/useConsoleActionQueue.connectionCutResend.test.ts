import { setImmediate as realSetImmediate } from 'node:timers';
import type {
  ConsoleActionQueue,
  ConsoleOfflineQueuedAction,
} from './useConsoleActionQueue';

jest.resetModules();
jest.doMock('../lib/clientDiagnostics', () => ({
  flushClientDiagnostics: jest.fn(() => Promise.resolve()),
  recordClientDiagnostic: jest.fn(),
}));
jest.doMock('../lib/submitRemovalAudit', () => ({
  ...jest.requireActual('../lib/submitRemovalAudit'),
  flushSubmitRemovalAudits: jest.fn(() => Promise.resolve()),
}));
jest.doMock('../lib/consoleItemDetailPrefetch', () => ({
  enqueueConsoleItemDetailPrefetch: jest.fn(),
  pauseConsoleItemDetailPrefetch: jest.fn(),
  resumeConsoleItemDetailPrefetch: jest.fn(),
  setItemDetailPrefetchNetworkFailureHandler: jest.fn(),
}));

const { act, renderHook } = require('@testing-library/react');
const {
  setItemDetailPrefetchNetworkFailureHandler,
} = require('../lib/consoleItemDetailPrefetch');
const { durableSubmitQueueStore } = require('../lib/durableSubmitQueueStore');
const {
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} = require('./consoleActionDelivery');
const { useConsoleActionQueue } = require('./useConsoleActionQueue');
const { CONSOLE_CONNECTIVITY_PROBE_PATH } = require('./useConsoleConnectivity');

const TRIAGE_PATH = '/api/triage';
const CONNECTION_RESET_MESSAGE = 'connection reset';
const response = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
  json: async () => body,
});
const accepted = () => Promise.resolve(response(200, { ok: true }));
const cut = () => Promise.reject(new TypeError(CONNECTION_RESET_MESSAGE));

const action = (id: string, itemNumber = 866): ConsoleOfflineQueuedAction => {
  const itemUrl = `https://github.com/o/r/issues/${itemNumber}`;
  const projectItemId = itemNumber === 866 ? 'PVTI_2' : 'PVTI_3';
  return {
    id,
    actionId: id,
    message: `Closed issue ${itemNumber}`,
    color: 'green',
    enqueuedAt: 1,
    itemUrl,
    projectItemId,
    itemNumber,
    repo: 'o/r',
    nameWithOwner: 'o/r',
    isPr: false,
    apiPath: TRIAGE_PATH,
    requestBody: {
      pjcode: 'acme',
      action: 'close',
      issueUrl: itemUrl,
      projectItemId,
      actionId: id,
    },
  };
};

type Send = { actionId: string; sentAt: number };
const installFetch = (
  answer: (send: Send, count: number) => Promise<unknown>,
) => {
  const sends: Send[] = [];
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    if (url === CONSOLE_CONNECTIVITY_PROBE_PATH)
      return Promise.resolve(response(200, {}));
    if (url === TRIAGE_PATH) {
      const body = JSON.parse(String(init?.body)) as { actionId: string };
      const send = { actionId: body.actionId, sentAt: Date.now() };
      sends.push(send);
      return answer(
        send,
        sends.filter((entry) => entry.actionId === send.actionId).length,
      );
    }
    return Promise.reject(new Error(`unexpected request to ${url}`));
  }) as unknown as typeof fetch;
  return sends;
};

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 10; tick += 1) {
      for (let round = 0; round < 10; round += 1) {
        await whenPersistedWritesSettled();
        await new Promise<void>((resolve) => realSetImmediate(resolve));
      }
    }
  });
};
const advance = async (ms: number): Promise<void> => {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
    await act(async () => {
      jest.advanceTimersByTime(Math.min(1000, ms - elapsed));
    });
    await settle();
  }
};
const mount = () => {
  const { result } = renderHook(() => useConsoleActionQueue());
  return () => result.current as ConsoleActionQueue;
};
const press = (
  queue: () => ConsoleActionQueue,
  submit: ConsoleOfflineQueuedAction,
) => {
  act(() => {
    queue().enqueue({
      message: submit.message,
      color: submit.color,
      offline: [submit],
      commit: async () => {
        const result = await fetch(TRIAGE_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(submit.requestBody),
        });
        if (!result.ok) throw new Error(`HTTP ${result.status}`);
      },
      advance: () => undefined,
    });
  });
};

describe('connection-cut resend timing', () => {
  let originalFetch: typeof fetch;
  beforeEach(() => {
    originalFetch = global.fetch;
    jest.useFakeTimers();
    jest.setSystemTime(0);
    localStorage.clear();
    setPersistedConsoleActionsForStory([]);
  });
  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    localStorage.clear();
  });

  it('resends a cut pressed action once with the same action id within one second', async () => {
    const sends = installFetch((_send, count) =>
      count === 1 ? cut() : accepted(),
    );
    const queue = mount();
    await settle();
    press(queue, action('a'));
    await settle();
    await advance(5000);
    expect(sends).toHaveLength(1);
    await advance(1000);
    expect(sends).toHaveLength(2);
    expect(sends[1].sentAt - sends[0].sentAt).toBeLessThanOrEqual(1000);
    expect(sends[1].actionId).toBe(sends[0].actionId);
    await advance(120000);
    expect(sends).toHaveLength(2);
  }, 60000);

  it('keeps retrying a cut action at 30, 60 and 120 second intervals without failing it', async () => {
    const sends = installFetch(() => cut());
    const queue = mount();
    await settle();
    press(queue, action('a'));
    await settle();
    await advance(336000);
    const stored = await durableSubmitQueueStore.listActions();
    expect(stored).toEqual([expect.objectContaining({ id: 'a' })]);
    expect(stored[0].failedReason).toBeUndefined();
    expect(queue().consoleFailedSubmits).toEqual([]);
    expect(queue().error).toEqual([]);
    expect(
      sends.map((send, index) =>
        index === 0 ? 0 : send.sentAt - sends[index - 1].sentAt,
      ),
    ).toEqual([0, 1000, 30000, 60000, 120000, 120000]);
  }, 60000);

  it('starts from the one second resend again after an acceptance arrives', async () => {
    const sends = installFetch((send, count) =>
      send.actionId === 'a'
        ? count <= 3
          ? cut()
          : accepted()
        : count === 1
          ? cut()
          : accepted(),
    );
    const queue = mount();
    await settle();
    press(queue, action('a'));
    await settle();
    for (
      let elapsed = 0;
      elapsed < 220000 &&
      sends.filter((send) => send.actionId === 'a').length < 4;
      elapsed += 1000
    ) {
      await advance(1000);
    }
    expect(sends.filter((send) => send.actionId === 'a')).toHaveLength(4);
    press(queue, action('b', 867));
    await settle();
    await advance(5000);
    const b = sends.filter((send) => send.actionId === 'b');
    expect(b).toHaveLength(1);
    await advance(1000);
    expect(sends.filter((send) => send.actionId === 'b')).toHaveLength(2);
    const bSends = sends.filter((send) => send.actionId === 'b');
    expect(bSends[1].sentAt - bSends[0].sentAt).toBe(1000);
    const aSends = sends.filter((send) => send.actionId === 'a');
    expect(
      aSends.slice(1).map((send, index) => send.sentAt - aSends[index].sentAt),
    ).toEqual([1000, 30000, 60000]);
  }, 60000);

  it("sends the next action on the same item as soon as the previous action's acceptance arrives", async () => {
    let acceptFirst: ((value: unknown) => void) | undefined;
    const sends = installFetch((send) =>
      send.actionId === 'a'
        ? new Promise((resolve) => {
            acceptFirst = resolve;
          })
        : accepted(),
    );
    const queue = mount();
    await settle();
    press(queue, action('a'));
    await settle();
    await advance(5000);
    press(queue, action('b'));
    await settle();
    await advance(5000);
    expect(sends.map((send) => send.actionId)).toEqual(['a']);
    const acceptedAt = Date.now();
    if (!acceptFirst) throw new Error('first action was not sent');
    act(() => {
      acceptFirst?.(response(200, { ok: true }));
    });
    await settle();
    expect(sends.map((send) => send.actionId)).toEqual(['a', 'b']);
    expect(sends[1].sentAt).toBe(acceptedAt);
  }, 60000);

  it('an item-detail prefetch network failure does not use up or delay the one second resend of a pressed action', async () => {
    const sends = installFetch((_send, count) =>
      count === 1 ? cut() : accepted(),
    );
    const queue = mount();
    await settle();
    const calls = (setItemDetailPrefetchNetworkFailureHandler as jest.Mock).mock
      .calls;
    const handler = calls[calls.length - 1]?.[0] as (() => void) | undefined;
    if (!handler)
      throw new Error('the item-detail prefetch failure handler is not set');
    act(() => {
      handler();
    });
    await settle();
    press(queue, action('a'));
    await settle();
    await advance(5000);
    expect(sends.map((send) => send.sentAt)).toEqual([5000]);
    await advance(1000);
    expect(sends.map((send) => send.sentAt)).toEqual([5000, 6000]);
    expect(sends[1].actionId).toBe(sends[0].actionId);
    await advance(25000);
    expect(sends).toHaveLength(2);
  }, 60000);
});
