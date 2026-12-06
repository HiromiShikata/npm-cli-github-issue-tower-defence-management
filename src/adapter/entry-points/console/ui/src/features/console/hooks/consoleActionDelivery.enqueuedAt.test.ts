import 'fake-indexeddb/auto';

import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import { replayCreateTaskWithAttachments } from '../pages/ConsolePage';
import {
  CREATE_ISSUE_OPERATION_PATH,
  CREATE_TASK_STATUS_PATH,
  deliverConsoleAction,
  setAttachmentTaskDeliverer,
} from './consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from './useConsoleActionQueue';

const CREATED_ISSUE_URL = 'https://github.com/acme/portal/issues/42';
const ENQUEUED_AT_MS = Date.parse('2026-02-26T09:00:00.000Z');

const makeAction = (
  apiPath: string,
  requestBody: Record<string, unknown>,
): ConsoleOfflineQueuedAction => ({
  id: 'queued-action-1',
  actionId: 'queued-action-1',
  message: 'Create task',
  color: 'blue',
  enqueuedAt: ENQUEUED_AT_MS,
  itemUrl: 'https://github.com/acme/portal',
  projectItemId: '',
  itemNumber: 0,
  repo: 'portal',
  nameWithOwner: 'acme/portal',
  isPr: false,
  apiPath,
  requestBody,
});

const response = (status: number, payload: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  }) as Response;

const sentBodies = (
  fetchMock: jest.Mock,
  path: string,
): Array<Record<string, unknown>> =>
  (fetchMock.mock.calls as unknown[][])
    .filter(([url]) => String(url).endsWith(path))
    .map(([, init]) => {
      const body = (init as RequestInit | undefined)?.body;
      return typeof body === 'string' ? JSON.parse(body) : {};
    });

describe('console action delivery queued time', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    setAttachmentTaskDeliverer(null);
  });

  it('sends the queued time of a create action as enqueuedAtMs in the create request', async () => {
    const fetchMock = jest.fn(async () =>
      response(200, { ok: true, issueUrl: CREATED_ISSUE_URL }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    await deliverConsoleAction(
      makeAction(CREATE_ISSUE_OPERATION_PATH, {
        pjcode: 'acme',
        nameWithOwner: 'acme/portal',
        title: 'New task',
        storyName: '',
        actionId: 'queued-action-1',
      }),
    );

    expect(
      sentBodies(fetchMock, CREATE_ISSUE_OPERATION_PATH).map(
        (body) => body.enqueuedAtMs,
      ),
    ).toEqual([ENQUEUED_AT_MS]);
  });

  it('sends the queued time of a create action as enqueuedAtMs in the create task status request', async () => {
    const fetchMock = jest.fn(async () =>
      response(200, { ok: true, url: CREATED_ISSUE_URL }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    setAttachmentTaskDeliverer(replayCreateTaskWithAttachments);

    await deliverConsoleAction(
      makeAction('/console-create-task-with-attachments', {
        pjcode: 'acme',
        nameWithOwner: 'acme/portal',
        title: 'New task',
        attachmentCount: 1,
        actionId: 'queued-action-1',
      }),
    );

    expect(
      sentBodies(fetchMock, CREATE_TASK_STATUS_PATH).map(
        (body) => body.enqueuedAtMs,
      ),
    ).toEqual([ENQUEUED_AT_MS]);
  });

  it('sends the queued time of a held create with stored attachment files as enqueuedAtMs in the create request', async () => {
    await attachmentBlobStore.putAttachments('queued-action-1', [
      new File(['bytes'], 'a.txt', { type: 'text/plain' }),
    ]);
    const fetchMock = jest.fn(async () =>
      response(200, { ok: true, issueUrl: CREATED_ISSUE_URL }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    setAttachmentTaskDeliverer(replayCreateTaskWithAttachments);

    await deliverConsoleAction(
      makeAction('/console-create-task-with-attachments', {
        pjcode: 'acme',
        nameWithOwner: 'acme/portal',
        title: 'New task',
        attachmentCount: 1,
        actionId: 'queued-action-1',
      }),
    ).catch(() => undefined);
    await attachmentBlobStore.deleteAttachments('queued-action-1');

    expect(
      sentBodies(fetchMock, CREATE_ISSUE_OPERATION_PATH).map(
        (body) => body.enqueuedAtMs,
      ),
    ).toEqual([ENQUEUED_AT_MS]);
  });

  it('sends no enqueuedAtMs in the request of an action for another endpoint', async () => {
    const fetchMock = jest.fn(async () => response(200, { ok: true }));
    global.fetch = fetchMock as unknown as typeof fetch;

    await deliverConsoleAction(
      makeAction('/api/comment', {
        pjcode: 'acme',
        nameWithOwner: 'acme/portal',
        issueNumber: 7,
        body: 'A comment',
        actionId: 'queued-action-1',
      }),
    );

    const bodies = sentBodies(fetchMock, '/api/comment');
    expect({
      sent: bodies.length,
      carryingEnqueuedAt: bodies.filter((body) => 'enqueuedAtMs' in body)
        .length,
    }).toEqual({ sent: 1, carryingEnqueuedAt: 0 });
  });
});
