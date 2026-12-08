import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';
import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import * as consoleApi from '../lib/consoleApi';
import { ConsoleAttachmentPermanentFailureError } from '../lib/consoleApi';
import {
  buildCreatedWithAttachmentFailureMessage,
  createEmptyAttachmentSubmissionProgress,
  createIssueWithAttachments,
  replayCreateTaskWithAttachments,
} from './ConsolePage';

jest.mock('../lib/attachmentBlobStore', () => ({
  attachmentBlobStore: {
    putAttachments: jest.fn(),
    loadAttachments: jest.fn(),
    deleteAttachments: jest.fn(),
  },
}));

const ISSUE_URL = 'https://github.com/o/r/issues/321';
const POLICY_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets failed with HTTP 422';
const RATE_LIMIT_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets was rate-limited (HTTP 429)';

const makeFile = (name: string): File => {
  const file = new File(['x'], name);
  (file as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer =
    async () => new Uint8Array([120]).buffer;
  return file;
};

const commentPosted = {
  posted: true as const,
  comment: {
    id: 1,
    author: 'bot',
    body: 'x',
    createdAt: '2026-06-19T00:00:00.000Z',
  },
};

describe('buildCreatedWithAttachmentFailureMessage with permanent failures', () => {
  it.each([
    {
      name: 'only permanent failures',
      failed: [],
      permanent: [{ fileName: 'a.png', reason: 'HTTP 422' }],
      commentPostError: null,
      expected: `Task ${ISSUE_URL} was created. 1 file(s) could not be attached and will not be retried; attach them again to the task: a.png (HTTP 422).`,
    },
    {
      name: 'several permanent failures',
      failed: [],
      permanent: [
        { fileName: 'a.png', reason: 'HTTP 422' },
        { fileName: 'b.txt', reason: 'files must contain fileName' },
      ],
      commentPostError: null,
      expected: `Task ${ISSUE_URL} was created. 2 file(s) could not be attached and will not be retried; attach them again to the task: a.png (HTTP 422), b.txt (files must contain fileName).`,
    },
    {
      name: 'transient and permanent failures, transient first',
      failed: [{ fileName: 'a.png', reason: 'HTTP 429' }],
      permanent: [{ fileName: 'b.png', reason: 'HTTP 422' }],
      commentPostError: null,
      expected: `Task ${ISSUE_URL} was created. 1 file(s) failed to upload and will be retried automatically until they are delivered: a.png (HTTP 429). 1 file(s) could not be attached and will not be retried; attach them again to the task: b.png (HTTP 422).`,
    },
    {
      name: 'transient, permanent and comment error in that order',
      failed: [{ fileName: 'a.png', reason: 'HTTP 429' }],
      permanent: [{ fileName: 'b.png', reason: 'HTTP 422' }],
      commentPostError: 'boom',
      expected: `Task ${ISSUE_URL} was created. 1 file(s) failed to upload and will be retried automatically until they are delivered: a.png (HTTP 429). 1 file(s) could not be attached and will not be retried; attach them again to the task: b.png (HTTP 422). The summary comment failed to post: boom.`,
    },
    {
      name: 'permanent failure and comment error',
      failed: [],
      permanent: [{ fileName: 'b.png', reason: 'HTTP 422' }],
      commentPostError: 'boom',
      expected: `Task ${ISSUE_URL} was created. 1 file(s) could not be attached and will not be retried; attach them again to the task: b.png (HTTP 422). The summary comment failed to post: boom.`,
    },
  ])('states $name', ({ failed, permanent, commentPostError, expected }) => {
    expect(
      buildCreatedWithAttachmentFailureMessage(
        ISSUE_URL,
        failed,
        commentPostError,
        permanent,
      ),
    ).toBe(expected);
  });

  it('keeps the transient sentence unchanged when the permanent list is omitted', () => {
    expect(
      buildCreatedWithAttachmentFailureMessage(
        ISSUE_URL,
        [
          { fileName: 'a', reason: 'r1' },
          { fileName: 'b', reason: 'r2' },
        ],
        null,
      ),
    ).toBe(
      `Task ${ISSUE_URL} was created. 2 file(s) failed to upload and will be retried automatically until they are delivered: a (r1), b (r2).`,
    );
  });

  it('does not say a permanent failure is retried automatically', () => {
    const message = buildCreatedWithAttachmentFailureMessage(
      ISSUE_URL,
      [],
      null,
      [{ fileName: 'a.png', reason: 'HTTP 422' }],
    );
    expect(message).toContain('a.png (HTTP 422)');
    expect(message).not.toContain('retried automatically');
  });
});

describe('createIssueWithAttachments with permanent attachment failures', () => {
  let attachmentRequests: string[];
  let reasonByFileName: Map<string, unknown>;

  beforeEach(() => {
    attachmentRequests = [];
    reasonByFileName = new Map();
    jest
      .spyOn(consoleApi, 'postConsoleCreateIssue')
      .mockResolvedValue(ISSUE_URL);
    jest
      .spyOn(consoleApi, 'postConsoleAttachment')
      .mockImplementation(async (request) => {
        attachmentRequests.push(request.fileName);
        const failure = reasonByFileName.get(request.fileName);
        if (failure !== undefined) throw failure;
        return `![${request.fileName}](https://example.com/${request.fileName})`;
      });
    jest
      .spyOn(consoleApi, 'postConsoleComment')
      .mockResolvedValue(commentPosted);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const params = (names: string[]) => ({
    storyName: null,
    agentOptionId: null,
    title: 'Task',
    body: null,
    files: names.map(makeFile),
  });

  it('records a permanent failure with its reason, comments the uploaded file and names the failure as not retried', async () => {
    reasonByFileName.set(
      'huge.png',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );
    const progress = createEmptyAttachmentSubmissionProgress();
    const notices: string[] = [];

    await createIssueWithAttachments(
      'acme',
      'o/r',
      params(['good.png', 'huge.png']),
      progress,
      (notice) => notices.push(notice.message),
    );

    expect(notices).toEqual([
      `Task ${ISSUE_URL} was created. 1 file(s) could not be attached and will not be retried; attach them again to the task: huge.png (${POLICY_REASON}).`,
    ]);
    expect(notices[0]).not.toContain('retried automatically');
    expect(Array.from(progress.permanentFailureByFileName)).toEqual([
      ['huge.png', POLICY_REASON],
    ]);
    expect(Array.from(progress.uploadedMarkdownByFileName.keys())).toEqual([
      'good.png',
    ]);
    expect(consoleApi.postConsoleComment).toHaveBeenCalledTimes(1);
    expect(consoleApi.postConsoleComment).toHaveBeenCalledWith(
      expect.objectContaining({
        url: ISSUE_URL,
        body: '![good.png](https://example.com/good.png)',
      }),
    );
  });

  it('does not send a permanently failed file again on a second attempt and states the permanent failure again', async () => {
    reasonByFileName.set(
      'huge.png',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );
    const progress = createEmptyAttachmentSubmissionProgress();
    const files = params(['good.png', 'huge.png']);
    await createIssueWithAttachments('acme', 'o/r', files, progress, () => {});
    attachmentRequests.length = 0;
    const secondNotices: string[] = [];

    await createIssueWithAttachments(
      'acme',
      'o/r',
      files,
      progress,
      (notice) => secondNotices.push(notice.message),
    );

    expect(attachmentRequests).toEqual([]);
    expect(consoleApi.postConsoleComment).toHaveBeenCalledTimes(1);
    expect(secondNotices).toEqual([
      `Task ${ISSUE_URL} was created. 1 file(s) could not be attached and will not be retried; attach them again to the task: huge.png (${POLICY_REASON}).`,
    ]);
  });

  it('states both groups with their reasons and sends only the transient file again in a mixed run', async () => {
    reasonByFileName.set(
      'huge.png',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );
    reasonByFileName.set('limited.png', new Error(RATE_LIMIT_REASON));
    const progress = createEmptyAttachmentSubmissionProgress();
    const files = params(['good.png', 'huge.png', 'limited.png']);
    const firstNotices: string[] = [];

    await createIssueWithAttachments(
      'acme',
      'o/r',
      files,
      progress,
      (notice) => firstNotices.push(notice.message),
    );

    expect(firstNotices).toEqual([
      `Task ${ISSUE_URL} was created. 1 file(s) failed to upload and will be retried automatically until they are delivered: limited.png (${RATE_LIMIT_REASON}). 1 file(s) could not be attached and will not be retried; attach them again to the task: huge.png (${POLICY_REASON}).`,
    ]);

    attachmentRequests.length = 0;
    const secondNotices: string[] = [];
    await createIssueWithAttachments(
      'acme',
      'o/r',
      files,
      progress,
      (notice) => secondNotices.push(notice.message),
    );

    expect(attachmentRequests).toEqual(['limited.png']);
    expect(secondNotices).toEqual([
      `Task ${ISSUE_URL} was created. 1 file(s) failed to upload and will be retried automatically until they are delivered: limited.png (${RATE_LIMIT_REASON}). 1 file(s) could not be attached and will not be retried; attach them again to the task: huge.png (${POLICY_REASON}).`,
    ]);
  });

  it('states the permanent failure alone once the transient file is delivered on a later attempt', async () => {
    reasonByFileName.set(
      'huge.png',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );
    reasonByFileName.set('limited.png', new Error(RATE_LIMIT_REASON));
    const progress = createEmptyAttachmentSubmissionProgress();
    const files = params(['huge.png', 'limited.png']);
    await createIssueWithAttachments('acme', 'o/r', files, progress, () => {});
    reasonByFileName.delete('limited.png');
    attachmentRequests.length = 0;
    const notices: string[] = [];

    await createIssueWithAttachments(
      'acme',
      'o/r',
      files,
      progress,
      (notice) => notices.push(notice.message),
    );

    expect(attachmentRequests).toEqual(['limited.png']);
    expect(notices).toEqual([
      `Task ${ISSUE_URL} was created. 1 file(s) could not be attached and will not be retried; attach them again to the task: huge.png (${POLICY_REASON}).`,
    ]);
    expect(Array.from(progress.commentedFileNames)).toEqual(['limited.png']);
  });

  it('puts a comment post error after the permanent sentence', async () => {
    reasonByFileName.set(
      'huge.png',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );
    jest.spyOn(consoleApi, 'postConsoleComment').mockResolvedValue({
      posted: false,
      error: 'boom',
      rateLimitResetAt: null,
    });
    const notices: string[] = [];

    await createIssueWithAttachments(
      'acme',
      'o/r',
      params(['good.png', 'huge.png']),
      createEmptyAttachmentSubmissionProgress(),
      (notice) => notices.push(notice.message),
    );

    expect(notices).toEqual([
      `Task ${ISSUE_URL} was created. 1 file(s) could not be attached and will not be retried; attach them again to the task: huge.png (${POLICY_REASON}). The summary comment failed to post: boom.`,
    ]);
  });

  it('keeps the transient notice for a failure that is not permanent and records no permanent failure', async () => {
    reasonByFileName.set('limited.png', new Error(RATE_LIMIT_REASON));
    const progress = createEmptyAttachmentSubmissionProgress();
    const notices: string[] = [];

    await createIssueWithAttachments(
      'acme',
      'o/r',
      params(['limited.png']),
      progress,
      (notice) => notices.push(notice.message),
    );

    expect(notices).toEqual([
      `Task ${ISSUE_URL} was created. 1 file(s) failed to upload and will be retried automatically until they are delivered: limited.png (${RATE_LIMIT_REASON}).`,
    ]);
    expect(progress.permanentFailureByFileName.size).toBe(0);
  });

  it('sends only the files not yet uploaded on a second attempt after a transient failure', async () => {
    reasonByFileName.set('limited.png', new Error(RATE_LIMIT_REASON));
    const progress = createEmptyAttachmentSubmissionProgress();
    const files = params(['good.png', 'limited.png']);
    await createIssueWithAttachments('acme', 'o/r', files, progress, () => {});
    reasonByFileName.delete('limited.png');
    attachmentRequests.length = 0;
    const notices: string[] = [];

    await createIssueWithAttachments(
      'acme',
      'o/r',
      files,
      progress,
      (notice) => notices.push(notice.message),
    );

    expect(attachmentRequests).toEqual(['limited.png']);
    expect(notices).toEqual([]);
  });

  it('does not treat a permanent failure as a network failure', async () => {
    reasonByFileName.set(
      'huge.png',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );
    const progress = createEmptyAttachmentSubmissionProgress();

    await createIssueWithAttachments(
      'acme',
      'o/r',
      params(['huge.png']),
      progress,
      () => {},
    );

    expect(progress.networkFailed).toBeUndefined();
  });

  it('notifies the progress listener with the permanent failure recorded', async () => {
    reasonByFileName.set(
      'huge.png',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );
    const progress = createEmptyAttachmentSubmissionProgress();
    const seen: Array<Array<[string, string]>> = [];
    progress.onProgress = (current) => {
      seen.push(Array.from(current.permanentFailureByFileName));
    };

    await createIssueWithAttachments(
      'acme',
      'o/r',
      params(['huge.png']),
      progress,
      () => {},
    );

    expect(seen.at(-1)).toEqual([['huge.png', POLICY_REASON]]);
  });
});

describe('createEmptyAttachmentSubmissionProgress', () => {
  it('starts without permanent failures', () => {
    expect(
      createEmptyAttachmentSubmissionProgress().permanentFailureByFileName.size,
    ).toBe(0);
  });
});

describe('replayCreateTaskWithAttachments with permanent attachment failures', () => {
  const loadAttachments = attachmentBlobStore.loadAttachments as jest.Mock;
  let attachmentRequests: string[];
  let reasonByFileName: Map<string, unknown>;

  const makeAction = (
    requestBody: Record<string, unknown>,
  ): ConsoleOfflineQueuedAction =>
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
        ...requestBody,
      },
      message: 'Create task',
      color: 'blue',
      enqueuedAt: 0,
    }) as unknown as ConsoleOfflineQueuedAction;

  beforeEach(() => {
    attachmentRequests = [];
    reasonByFileName = new Map();
    loadAttachments.mockReset();
    loadAttachments.mockResolvedValue([makeFile('a.txt'), makeFile('b.txt')]);
    jest
      .spyOn(consoleApi, 'postConsoleCreateIssue')
      .mockResolvedValue(ISSUE_URL);
    jest
      .spyOn(consoleApi, 'postConsoleAttachment')
      .mockImplementation(async (request) => {
        attachmentRequests.push(request.fileName);
        const failure = reasonByFileName.get(request.fileName);
        if (failure !== undefined) throw failure;
        return `![${request.fileName}](https://example.com/${request.fileName})`;
      });
    jest
      .spyOn(consoleApi, 'postConsoleComment')
      .mockResolvedValue(commentPosted);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const settled = async (promise: Promise<void>): Promise<unknown> =>
    promise.then(
      () => null,
      (error: unknown) => error,
    );

  it('rejects with a ConsoleAttachmentPermanentFailureError carrying the notice when only a permanent failure remains', async () => {
    reasonByFileName.set(
      'b.txt',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );

    const thrown = await settled(
      replayCreateTaskWithAttachments(makeAction({})),
    );

    expect(thrown).toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect((thrown as Error).message).toBe(
      `Task ${ISSUE_URL} was created. 1 file(s) could not be attached and will not be retried; attach them again to the task: b.txt (${POLICY_REASON}).`,
    );
  });

  it('rejects with a retryable error that is not permanent for a mixed run and keeps the mixed message', async () => {
    reasonByFileName.set(
      'a.txt',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );
    reasonByFileName.set('b.txt', new Error(RATE_LIMIT_REASON));

    const thrown = await settled(
      replayCreateTaskWithAttachments(makeAction({})),
    );

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect((thrown as Error).message).toBe(
      `Task ${ISSUE_URL} was created. 1 file(s) failed to upload and will be retried automatically until they are delivered: b.txt (${RATE_LIMIT_REASON}). 1 file(s) could not be attached and will not be retried; attach them again to the task: a.txt (${POLICY_REASON}).`,
    );
  });

  it('rejects with a ConsoleNetworkError for a mixed run when the transient failure is a transport failure', async () => {
    reasonByFileName.set(
      'a.txt',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );
    reasonByFileName.set('b.txt', new TypeError('Failed to fetch'));

    const thrown = await settled(
      replayCreateTaskWithAttachments(makeAction({})),
    );

    expect(thrown).toBeInstanceOf(consoleApi.ConsoleNetworkError);
    expect(thrown).not.toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
  });

  it('rejects with a retryable error when a permanent failure comes with a comment post error', async () => {
    reasonByFileName.set(
      'b.txt',
      new ConsoleAttachmentPermanentFailureError(POLICY_REASON),
    );
    jest.spyOn(consoleApi, 'postConsoleComment').mockResolvedValue({
      posted: false,
      error: 'boom',
      rateLimitResetAt: null,
    });

    const thrown = await settled(
      replayCreateTaskWithAttachments(makeAction({})),
    );

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect((thrown as Error).message).toContain(
      'The summary comment failed to post: boom.',
    );
  });

  it('never sends a file recorded as permanently failed in the stored progress and rejects permanently again', async () => {
    const thrown = await settled(
      replayCreateTaskWithAttachments(
        makeAction({
          progress: {
            issueUrl: ISSUE_URL,
            uploaded: { 'a.txt': '![a.txt](https://example.com/a.txt)' },
            commented: ['a.txt'],
            permanentFailures: { 'b.txt': POLICY_REASON },
          },
        }),
      ),
    );

    expect(attachmentRequests).toEqual([]);
    expect(consoleApi.postConsoleComment).not.toHaveBeenCalled();
    expect(thrown).toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect((thrown as Error).message).toBe(
      `Task ${ISSUE_URL} was created. 1 file(s) could not be attached and will not be retried; attach them again to the task: b.txt (${POLICY_REASON}).`,
    );
  });

  it('sends only the transient file when the stored progress holds a permanent failure and the other file is pending', async () => {
    const thrown = await settled(
      replayCreateTaskWithAttachments(
        makeAction({
          progress: {
            issueUrl: ISSUE_URL,
            uploaded: {},
            commented: [],
            permanentFailures: { 'b.txt': POLICY_REASON },
          },
        }),
      ),
    );

    expect(attachmentRequests).toEqual(['a.txt']);
    expect(thrown).toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect((thrown as Error).message).toContain(POLICY_REASON);
  });

  it('ignores a stored permanent failure whose reason is not a string', async () => {
    const thrown = await settled(
      replayCreateTaskWithAttachments(
        makeAction({
          progress: {
            issueUrl: ISSUE_URL,
            uploaded: {},
            commented: [],
            permanentFailures: { 'b.txt': 7 },
          },
        }),
      ),
    );

    expect(attachmentRequests.sort()).toEqual(['a.txt', 'b.txt']);
    expect(thrown).toBeNull();
  });

  it('restores a stored progress that has no permanent failures field as before', async () => {
    const thrown = await settled(
      replayCreateTaskWithAttachments(
        makeAction({
          progress: {
            issueUrl: ISSUE_URL,
            uploaded: {},
            commented: [],
          },
        }),
      ),
    );

    expect(attachmentRequests.sort()).toEqual(['a.txt', 'b.txt']);
    expect(thrown).toBeNull();
  });
});
