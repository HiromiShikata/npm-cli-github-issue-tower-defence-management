import { postConsoleOperation, SUBMIT_HEDGE_DELAY_MS } from './consoleApi';

const actionId = 'cleanup-previous-test-action';

const response = (): Response =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true }),
  }) as Response;

describe('direct operation cleanup between tests', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('starts an operation whose response never arrives', async () => {
    const fetchMock = jest.fn(
      (_url: string, _init?: RequestInit) => new Promise<Response>(() => {}),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    void postConsoleOperation('/api/triage', {
      actionId,
      action: 'close',
    }).catch(() => undefined);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends no further request from the previous test, even after the hedge delay', async () => {
    const fetchMock = jest.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(response()),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    await new Promise<void>((resolve) =>
      setTimeout(resolve, SUBMIT_HEDGE_DELAY_MS + 200),
    );
    const leakedCalls = fetchMock.mock.calls
      .map(([, init]) => String(init?.body))
      .filter((body) => body.includes(actionId));
    expect(leakedCalls).toEqual([]);
  });
});
