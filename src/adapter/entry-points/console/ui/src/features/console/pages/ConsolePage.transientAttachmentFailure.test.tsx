import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';
import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import * as consoleApi from '../lib/consoleApi';
import {
  ConsoleAttachmentPermanentFailureError,
  ConsoleAttachmentTransientFailureError,
  ConsoleNetworkError,
} from '../lib/consoleApi';
import { replayCreateTaskWithAttachments } from './ConsolePage';

jest.mock('../lib/attachmentBlobStore', () => ({
  attachmentBlobStore: {
    putAttachments: jest.fn(),
    loadAttachments: jest.fn(),
    deleteAttachments: jest.fn(),
  },
}));

const ISSUE_URL = 'https://github.com/o/r/issues/321';
const RATE_LIMIT_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets was rate-limited (HTTP 429)';
const POLICY_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets failed with HTTP 422';
const EARLIER_EPOCH_MS = Date.UTC(2026, 11, 8, 3, 20, 0);
const LATER_EPOCH_MS = Date.UTC(2026, 11, 8, 3, 40, 0);

const makeFile = (name: string): File => {
  const file = new File(['x'], name);
  (file as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer =
    async () => new Uint8Array([120]).buffer;
  return file;
};

const makeAction = (): ConsoleOfflineQueuedAction =>
  ({
    id: 'action-1',
    actionId: 'action-1',
    apiPath: '/console-create-task-with-attachments',
    requestBody: {
      pjcode: 'acme',
      nameWithOwner: 'o/r',
      title: 'Task with files',
      storyName: '',
      agentOptionId: null,
      body: null,
      actionId: 'action-1',
      attachmentCount: 2,
    },
    message: 'Create task',
    color: 'blue',
    enqueuedAt: 0,
  }) as unknown as ConsoleOfflineQueuedAction;

const settled = async (promise: Promise<void>): Promise<unknown> =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe('replayCreateTaskWithAttachments attachment submission error for transient failures', () => {
  const loadAttachments = attachmentBlobStore.loadAttachments as jest.Mock;
  let failureByFileName: Map<string, unknown>;

  beforeEach(() => {
    failureByFileName = new Map();
    loadAttachments.mockReset();
    loadAttachments.mockResolvedValue([makeFile('a.txt'), makeFile('b.txt')]);
    jest
      .spyOn(consoleApi, 'postConsoleCreateIssue')
      .mockResolvedValue(ISSUE_URL);
    jest
      .spyOn(consoleApi, 'postConsoleAttachment')
      .mockImplementation(async (request) => {
        const failure = failureByFileName.get(request.fileName);
        if (failure !== undefined) throw failure;
        return `![${request.fileName}](https://example.com/${request.fileName})`;
      });
    jest.spyOn(consoleApi, 'postConsoleComment').mockResolvedValue({
      posted: true,
      comment: {
        id: 1,
        author: 'bot',
        body: 'x',
        createdAt: '2026-06-19T00:00:00.000Z',
      },
    });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const transient = (
    rateLimited: boolean,
    retryNotBeforeEpochMs: number | null,
  ): ConsoleAttachmentTransientFailureError =>
    new ConsoleAttachmentTransientFailureError(RATE_LIMIT_REASON, {
      rateLimited,
      retryNotBeforeEpochMs,
    });

  it.each<{
    name: string;
    failures: Array<[string, () => unknown]>;
    expectedRateLimited: boolean;
    expectedRetryNotBeforeEpochMs: number | null;
  }>([
    {
      name: 'one rate-limited file with a reported time',
      failures: [['a.txt', () => transient(true, EARLIER_EPOCH_MS)]],
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: EARLIER_EPOCH_MS,
    },
    {
      name: 'one rate-limited file without a reported time',
      failures: [['a.txt', () => transient(true, null)]],
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: null,
    },
    {
      name: 'two rate-limited files, which gives the later time',
      failures: [
        ['a.txt', () => transient(true, EARLIER_EPOCH_MS)],
        ['b.txt', () => transient(true, LATER_EPOCH_MS)],
      ],
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: LATER_EPOCH_MS,
    },
    {
      name: 'a rate-limited file and a file that is not rate limited, which is rate limited with the reported time',
      failures: [
        ['a.txt', () => transient(false, null)],
        ['b.txt', () => transient(true, EARLIER_EPOCH_MS)],
      ],
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: EARLIER_EPOCH_MS,
    },
    {
      name: 'a transient failure that is not rate limited',
      failures: [['a.txt', () => transient(false, null)]],
      expectedRateLimited: false,
      expectedRetryNotBeforeEpochMs: null,
    },
    {
      name: 'a plain error from the upload',
      failures: [['a.txt', () => new Error('HTTP 500')]],
      expectedRateLimited: false,
      expectedRetryNotBeforeEpochMs: null,
    },
  ])(
    'rejects with a ConsoleAttachmentTransientFailureError for $name',
    async ({
      failures,
      expectedRateLimited,
      expectedRetryNotBeforeEpochMs,
    }) => {
      for (const [fileName, failure] of failures) {
        failureByFileName.set(fileName, failure());
      }

      const thrown = await settled(
        replayCreateTaskWithAttachments(makeAction()),
      );

      expect(thrown).toBeInstanceOf(ConsoleAttachmentTransientFailureError);
      const error = thrown as ConsoleAttachmentTransientFailureError;
      expect(error.rateLimited).toBe(expectedRateLimited);
      expect(error.retryNotBeforeEpochMs).toBe(expectedRetryNotBeforeEpochMs);
      expect(error.hasPermanentFailure).toBe(false);
      expect(error.message).toContain(
        `will be retried automatically until they are delivered: ${failures[0][0]} (`,
      );
      expect(error.message.startsWith(`Task ${ISSUE_URL} was created.`)).toBe(
        true,
      );
    },
  );

  it('rejects with the transient error, not the permanent one, when a rate-limited file comes with a permanent failure', async () => {
    failureByFileName.set(
      'a.txt',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );
    failureByFileName.set('b.txt', transient(true, LATER_EPOCH_MS));

    const thrown = await settled(replayCreateTaskWithAttachments(makeAction()));

    expect(thrown).toBeInstanceOf(ConsoleAttachmentTransientFailureError);
    expect(thrown).not.toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect(thrown).toMatchObject({
      rateLimited: true,
      retryNotBeforeEpochMs: LATER_EPOCH_MS,
      hasPermanentFailure: true,
    });
  });

  it('keeps rejecting with the permanent error when only a permanent failure remains', async () => {
    failureByFileName.set(
      'a.txt',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );

    const thrown = await settled(replayCreateTaskWithAttachments(makeAction()));

    expect(thrown).toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect(thrown).not.toBeInstanceOf(ConsoleAttachmentTransientFailureError);
  });

  it('keeps rejecting with a network error for a transport failure', async () => {
    failureByFileName.set('a.txt', new TypeError('Failed to fetch'));

    const thrown = await settled(replayCreateTaskWithAttachments(makeAction()));

    expect(thrown).toBeInstanceOf(ConsoleNetworkError);
    expect(thrown).not.toBeInstanceOf(ConsoleAttachmentTransientFailureError);
  });

  it.each<{
    name: string;
    arrange: () => void;
  }>([
    {
      name: 'a post-creation step that did not complete',
      arrange: () => {
        jest.spyOn(consoleApi, 'postConsoleCreateIssue').mockResolvedValue({
          httpStatus: 500,
          body: {
            ok: false,
            issueCreated: true,
            issueUrl: ISSUE_URL,
            failedStep: 'updateStory',
            error: 'story update failed',
          },
        });
      },
    },
    {
      name: 'a summary comment that failed to post',
      arrange: () => {
        jest.spyOn(consoleApi, 'postConsoleComment').mockResolvedValue({
          posted: false,
          error: 'comment rejected',
          rateLimitResetAt: null,
        });
      },
    },
  ])(
    'rejects with a plain error, not the silent transient error, for $name alongside a rate-limited upload',
    async ({ arrange }) => {
      arrange();
      failureByFileName.set('b.txt', transient(true, LATER_EPOCH_MS));

      const thrown = await settled(
        replayCreateTaskWithAttachments(makeAction()),
      );

      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(ConsoleAttachmentTransientFailureError);
      expect(thrown).not.toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
      expect(thrown).not.toBeInstanceOf(ConsoleNetworkError);
    },
    10000,
  );
});
