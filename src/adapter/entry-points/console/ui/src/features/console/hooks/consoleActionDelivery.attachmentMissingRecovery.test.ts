import 'fake-indexeddb/auto';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

import { replayCreateTaskWithAttachments } from '../pages/ConsolePage';
import {
  CREATE_TASK_WITH_ATTACHMENTS_PATH,
  flushPersistedConsoleActions,
  loadPersistedConsoleActions,
  persistConsoleAction,
  setAttachmentTaskDeliverer,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const CREATED_ISSUE_URL = 'https://github.com/acme-labs/portal/issues/42';

const MISSING_BLOB_REASON =
  /^The attachment files for this task are no longer stored in this browser/;

const attachmentEntry = (id: string): ConsoleOfflineQueuedAction => ({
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
  apiPath: CREATE_TASK_WITH_ATTACHMENTS_PATH,
  requestBody: {
    pjcode: 'acme',
    nameWithOwner: 'acme-labs/portal',
    title: 'New task',
    storyName: '',
    actionId: id,
    attachmentCount: 1,
  },
});

type ServerAnswer = 'created' | 'not-created' | 'server-error';

const responseWithJson = (status: number, payload: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  }) as Response;

const serverResponseFor = (answer: ServerAnswer): Response => {
  switch (answer) {
    case 'created':
      return responseWithJson(200, { ok: true, url: CREATED_ISSUE_URL });
    case 'not-created':
      return responseWithJson(200, {
        ok: false,
        error: 'No task was created for this action.',
      });
    case 'server-error':
      return responseWithJson(500, { error: 'database unavailable' });
  }
};

const fetchAboutAction = (
  actionId: string,
  answer: ServerAnswer,
): { mock: jest.Mock; requestsAboutAction: () => number } => {
  const mock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const sent = `${String(url)} ${String(init?.body ?? '')}`;
    if (!sent.includes(actionId)) {
      throw new Error(`unexpected request in test: ${sent}`);
    }
    return serverResponseFor(answer);
  });
  return {
    mock,
    requestsAboutAction: () => mock.mock.calls.length,
  };
};

describe('attachment task whose stored files are missing', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    localStorage.clear();
    originalFetch = global.fetch;
    setAttachmentTaskDeliverer(replayCreateTaskWithAttachments);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    setAttachmentTaskDeliverer(null);
  });

  it('asks the server about the action id and resolves the entry from its answer', async () => {
    const cases: {
      answer: ServerAnswer;
      expectedState: 'delivered' | 'failed' | 'pending';
    }[] = [
      { answer: 'created', expectedState: 'delivered' },
      { answer: 'not-created', expectedState: 'failed' },
      { answer: 'server-error', expectedState: 'pending' },
    ];
    const outcomes: {
      answer: ServerAnswer;
      askedServer: boolean;
      state: string;
    }[] = [];

    for (const [index, testCase] of cases.entries()) {
      localStorage.clear();
      const actionId = `att-missing-${index}`;
      const server = fetchAboutAction(actionId, testCase.answer);
      global.fetch = server.mock as unknown as typeof fetch;
      persistConsoleAction(attachmentEntry(actionId));

      await flushPersistedConsoleActions();

      const remaining = loadPersistedConsoleActions().find(
        (action) => action.id === actionId,
      );
      let state = 'delivered';
      if (remaining !== undefined) {
        if (remaining.failedReason === undefined) {
          state = 'pending';
        } else if (MISSING_BLOB_REASON.test(remaining.failedReason)) {
          state = 'failed';
        } else {
          state = `failed with other reason: ${remaining.failedReason}`;
        }
      }
      outcomes.push({
        answer: testCase.answer,
        askedServer: server.requestsAboutAction() > 0,
        state,
      });
    }

    expect(outcomes).toEqual(
      cases.map((testCase) => ({
        answer: testCase.answer,
        askedServer: true,
        state: testCase.expectedState,
      })),
    );
  });
});
