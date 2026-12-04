import 'fake-indexeddb/auto';

import { subscribeConsoleCreatedTaskUrl } from '../logic/consoleCreatedTaskUrl';
import { replayCreateTaskWithAttachments } from '../pages/ConsolePage';
import {
  CREATE_ISSUE_OPERATION_PATH,
  deliverConsoleAction,
  setAttachmentTaskDeliverer,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const CREATED_ISSUE_URL = 'https://github.com/acme/portal/issues/42';

const makeAction = (apiPath: string): ConsoleOfflineQueuedAction => ({
  id: 'action-1',
  actionId: 'action-1',
  message: 'Create task',
  color: 'blue',
  enqueuedAt: 1,
  itemUrl: 'https://github.com/acme/portal',
  projectItemId: '',
  itemNumber: 0,
  repo: 'portal',
  nameWithOwner: 'acme/portal',
  isPr: false,
  apiPath,
  requestBody: { pjcode: 'acme', title: 'New task', actionId: 'action-1' },
});

const response = (status: number, payload: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  }) as Response;

describe('console action delivery created task URL publication', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    setAttachmentTaskDeliverer(null);
  });

  it.each([
    {
      name: 'publishes a successful create response',
      apiPath: CREATE_ISSUE_OPERATION_PATH,
      answer: response(200, { ok: true, issueUrl: CREATED_ISSUE_URL }),
      expectedError: false,
      expectedUrls: [CREATED_ISSUE_URL],
    },
    {
      name: 'does not publish a non-create response',
      apiPath: '/api/comment',
      answer: response(200, { ok: true, issueUrl: CREATED_ISSUE_URL }),
      expectedError: false,
      expectedUrls: [],
    },
    {
      name: 'does not publish an unsuccessful create response',
      apiPath: CREATE_ISSUE_OPERATION_PATH,
      answer: response(200, { ok: false, error: 'not created' }),
      expectedError: true,
      expectedUrls: [],
    },
    {
      name: 'does not publish a rejected create response',
      apiPath: CREATE_ISSUE_OPERATION_PATH,
      answer: response(500, { ok: false, issueCreated: false }),
      expectedError: true,
      expectedUrls: [],
    },
  ])('$name', async ({ apiPath, answer, expectedError, expectedUrls }) => {
    global.fetch = jest.fn(async () => answer) as unknown as typeof fetch;
    const publishedUrls: string[] = [];
    const unsubscribe = subscribeConsoleCreatedTaskUrl((url: string) => {
      publishedUrls.push(url);
    });

    const delivery = deliverConsoleAction(makeAction(apiPath));
    if (expectedError) {
      await expect(delivery).rejects.toBeDefined();
    } else {
      await expect(delivery).resolves.toBeDefined();
    }

    unsubscribe();
    expect(publishedUrls).toEqual(expectedUrls);
  });

  it.each([
    {
      name: 'publishes the URL when the server confirms the missing attachment action was created',
      answer: response(200, { ok: true, url: CREATED_ISSUE_URL }),
      expectedError: false,
      expectedUrls: [CREATED_ISSUE_URL],
    },
    {
      name: 'does not publish when the server confirms the action was not created',
      answer: response(200, { ok: false, error: 'not created' }),
      expectedError: true,
      expectedUrls: [],
    },
  ])('$name', async ({ answer, expectedError, expectedUrls }) => {
    global.fetch = jest.fn(async () => answer) as unknown as typeof fetch;
    setAttachmentTaskDeliverer(replayCreateTaskWithAttachments);
    const publishedUrls: string[] = [];
    const unsubscribe = subscribeConsoleCreatedTaskUrl((url: string) => {
      publishedUrls.push(url);
    });

    const action: ConsoleOfflineQueuedAction = {
      id: 'missing-attachment-action',
      actionId: 'missing-attachment-action',
      message: 'Create task',
      color: 'blue',
      enqueuedAt: 1,
      itemUrl: 'https://github.com/acme/portal',
      projectItemId: '',
      itemNumber: 0,
      repo: 'portal',
      nameWithOwner: 'acme/portal',
      isPr: false,
      apiPath: '/console-create-task-with-attachments',
      requestBody: {
        pjcode: 'acme',
        nameWithOwner: 'acme/portal',
        title: 'New task',
        attachmentCount: 1,
        actionId: 'missing-attachment-action',
      },
    };
    const delivery = deliverConsoleAction(action);
    if (expectedError) {
      await expect(delivery).rejects.toBeDefined();
    } else {
      await expect(delivery).resolves.toBeUndefined();
    }

    unsubscribe();
    expect(publishedUrls).toEqual(expectedUrls);
  });
});
