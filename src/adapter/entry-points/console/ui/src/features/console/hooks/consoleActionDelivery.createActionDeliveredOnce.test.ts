import { CREATE_ISSUE_OPERATION_PATH } from '../lib/consoleApi';
import {
  flushPersistedConsoleActions,
  persistConsoleAction,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const createIssueEntry = (id: string): ConsoleOfflineQueuedAction => ({
  id,
  actionId: id,
  message: `Creating task — ${id}`,
  color: 'blue',
  enqueuedAt: 1,
  itemUrl: 'https://github.com/acme-labs/portal',
  projectItemId: '',
  itemNumber: 0,
  repo: 'portal',
  nameWithOwner: 'acme-labs/portal',
  isPr: false,
  apiPath: CREATE_ISSUE_OPERATION_PATH,
  requestBody: {
    pjcode: 'acme',
    nameWithOwner: 'acme-labs/portal',
    title: 'New task',
    storyName: '',
    actionId: id,
  },
});

const okResponse = {
  ok: true,
  status: 200,
  text: async () => '{"ok":true}',
  json: async () => ({ ok: true }),
} as unknown as Response;

const sentActionIds = (calls: unknown[][]): string[] =>
  calls.map(([url, init]) => {
    const body = (init as RequestInit | undefined)?.body;
    const parsed = typeof body === 'string' ? JSON.parse(body) : {};
    return `${String(url)}:${String(parsed.actionId)}`;
  });

describe('create action delivered by exactly one path', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    localStorage.clear();
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('sends a create action once however two flushes on its action id interleave', async () => {
    const timings = [
      'second-flush-while-first-in-flight',
      'both-flushes-started-together',
      'second-flush-after-first-settles',
    ] as const;
    const results: { timing: string; sendsForAction: number }[] = [];

    for (const timing of timings) {
      localStorage.clear();
      const actionId = `create-race-${timing}`;
      persistConsoleAction(createIssueEntry(actionId));
      let releaseServer: () => void = () => undefined;
      const serverGate = new Promise<void>((resolve) => {
        releaseServer = resolve;
      });
      const fetchMock = jest.fn(async () => {
        if (timing === 'second-flush-while-first-in-flight') {
          await serverGate;
        }
        return okResponse;
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      if (timing === 'second-flush-after-first-settles') {
        await flushPersistedConsoleActions();
        await flushPersistedConsoleActions();
      } else if (timing === 'both-flushes-started-together') {
        await Promise.all([
          flushPersistedConsoleActions(),
          flushPersistedConsoleActions(),
        ]);
      } else {
        const firstFlush = flushPersistedConsoleActions();
        const secondFlush = flushPersistedConsoleActions();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        releaseServer();
        await Promise.all([firstFlush, secondFlush]);
      }

      results.push({
        timing,
        sendsForAction: sentActionIds(
          fetchMock.mock.calls as unknown[][],
        ).filter((entry) => entry.endsWith(`:${actionId}`)).length,
      });
    }

    expect(results).toEqual(
      timings.map((timing) => ({ timing, sendsForAction: 1 })),
    );
  });
});
