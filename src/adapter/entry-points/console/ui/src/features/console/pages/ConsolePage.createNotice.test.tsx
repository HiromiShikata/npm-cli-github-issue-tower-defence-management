import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import * as consoleApi from '../lib/consoleApi';
import { ConsoleAttachmentPermanentFailureError } from '../lib/consoleApi';
import { subscribeConsoleCreateTaskDelivered } from '../logic/consoleCreateTaskDelivered';
import {
  buildCreatedWithAttachmentFailureMessage,
  type CreateIssueNotice,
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

const ISSUE_URL = 'https://github.com/o/r/issues/555';
const RATE_LIMIT_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets was rate-limited (HTTP 429)';
const PERMANENT_REASON =
  'asset upload policy request to https://github.com/upload/policies/assets failed with HTTP 422';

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

describe('createIssueWithAttachments notices and delivery', () => {
  let failureByFileName: Map<string, unknown>;
  let commentResult: Awaited<ReturnType<typeof consoleApi.postConsoleComment>>;
  let deliveredUrls: string[];
  let unsubscribe: () => void;
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    failureByFileName = new Map();
    commentResult = commentPosted;
    deliveredUrls = [];
    unsubscribe = subscribeConsoleCreateTaskDelivered((url) => {
      deliveredUrls.push(url);
    });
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
    jest
      .spyOn(consoleApi, 'postConsoleComment')
      .mockImplementation(async () => commentResult);
    consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    unsubscribe();
    jest.restoreAllMocks();
  });

  const params = (names: string[]) => ({
    storyName: null,
    agentOptionId: null,
    title: 'Task',
    body: null,
    files: names.map(makeFile),
  });

  const run = async (
    names: string[],
    progress = createEmptyAttachmentSubmissionProgress(),
  ): Promise<CreateIssueNotice[]> => {
    const notices: CreateIssueNotice[] = [];
    await createIssueWithAttachments(
      'acme',
      'o/r',
      params(names),
      progress,
      (notice) => notices.push(notice),
    );
    return notices;
  };

  it('shows the main rate-limit text when task creation is queued', async () => {
    const rateLimitMessage = 'HTTP 403 GitHub API rate limit exceeded';
    jest.spyOn(consoleApi, 'postConsoleCreateIssue').mockResolvedValue({
      httpStatus: 200,
      body: {
        ok: false,
        error: rateLimitMessage,
        rateLimitResetAt: '2026-09-05T15:20:00.000Z',
      },
    });

    const error = await run([]).then(
      () => null,
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(rateLimitMessage);
    expect((error as Error).message).not.toContain('could not be confirmed');
  });

  it('reports a transient upload failure as retried automatically with the full message logged', async () => {
    failureByFileName.set('limited.png', new Error(RATE_LIMIT_REASON));

    const notices = await run(['limited.png']);

    const fullMessage = buildCreatedWithAttachmentFailureMessage(
      ISSUE_URL,
      [{ fileName: 'limited.png', reason: RATE_LIMIT_REASON }],
      null,
      [],
    );
    expect(notices).toEqual([
      {
        issueUrl: ISSUE_URL,
        message: fullMessage,
        displayMessage: buildCreatedWithAttachmentFailureMessage(
          ISSUE_URL,
          [],
          null,
          [],
        ),
        retriedAutomatically: true,
      },
    ]);
    expect(consoleErrorSpy).toHaveBeenCalledWith(fullMessage);
    expect(deliveredUrls).toEqual([]);
  });

  it('reports a comment post failure as not retried automatically', async () => {
    commentResult = {
      posted: false,
      error: 'boom',
      rateLimitResetAt: null,
    };

    const notices = await run(['good.png']);

    expect(notices).toHaveLength(1);
    expect(notices[0].issueUrl).toBe(ISSUE_URL);
    expect(notices[0].retriedAutomatically).toBe(false);
    expect(notices[0].displayMessage).toBe(
      buildCreatedWithAttachmentFailureMessage(ISSUE_URL, [], 'boom', []),
    );
    expect(notices[0].displayMessage).toContain(
      'The summary comment failed to post: boom',
    );
    expect(deliveredUrls).toEqual([]);
  });

  it('reports a permanent failure as not retried automatically and displays only the permanent sentence', async () => {
    failureByFileName.set(
      'huge.png',
      new ConsoleAttachmentPermanentFailureError(PERMANENT_REASON),
    );

    const notices = await run(['good.png', 'huge.png']);

    expect(notices).toHaveLength(1);
    expect(notices[0].retriedAutomatically).toBe(false);
    expect(notices[0].displayMessage).toBe(
      `Task ${ISSUE_URL} was created. 1 file(s) could not be attached and will not be retried; attach them again to the task: huge.png (${PERMANENT_REASON}).`,
    );
    expect(notices[0].displayMessage).not.toContain('retried automatically');
    expect(deliveredUrls).toEqual([]);
  });

  it('displays only the permanent sentence and treats the notice as not retried in a mixed run', async () => {
    failureByFileName.set(
      'huge.png',
      new ConsoleAttachmentPermanentFailureError(PERMANENT_REASON),
    );
    failureByFileName.set('limited.png', new Error(RATE_LIMIT_REASON));

    const notices = await run(['huge.png', 'limited.png']);

    expect(notices).toHaveLength(1);
    expect(notices[0].retriedAutomatically).toBe(false);
    expect(notices[0].displayMessage).toContain('will not be retried');
    expect(notices[0].displayMessage).toContain('huge.png');
    expect(notices[0].displayMessage).not.toContain('limited.png');
    expect(notices[0].displayMessage).not.toContain('retried automatically');
    expect(notices[0].message).toContain('limited.png');
    expect(deliveredUrls).toEqual([]);
  });

  it('publishes the delivery exactly once when every file and the comment succeed', async () => {
    const notices = await run(['a.png', 'b.png']);

    expect(notices).toEqual([]);
    expect(deliveredUrls).toEqual([ISSUE_URL]);
  });

  it('publishes the delivery for a task without files', async () => {
    const notices = await run([]);

    expect(notices).toEqual([]);
    expect(deliveredUrls).toEqual([ISSUE_URL]);
  });

  it('publishes the delivery once, on the second call that replays the same progress after a transient failure', async () => {
    failureByFileName.set('limited.png', new Error(RATE_LIMIT_REASON));
    const progress = createEmptyAttachmentSubmissionProgress();
    const files = ['good.png', 'limited.png'];

    const firstNotices = await run(files, progress);
    expect(firstNotices).toHaveLength(1);
    expect(deliveredUrls).toEqual([]);

    failureByFileName.delete('limited.png');
    const secondNotices = await run(files, progress);

    expect(secondNotices).toEqual([]);
    expect(deliveredUrls).toEqual([ISSUE_URL]);
  });

  it('does not publish the delivery while a transient failure remains on a later attempt', async () => {
    failureByFileName.set('limited.png', new Error(RATE_LIMIT_REASON));
    const progress = createEmptyAttachmentSubmissionProgress();

    await run(['limited.png'], progress);
    await run(['limited.png'], progress);

    expect(deliveredUrls).toEqual([]);
  });

  it('does not publish the delivery while a comment post error remains', async () => {
    commentResult = { posted: false, error: 'boom', rateLimitResetAt: null };

    await run(['good.png']);

    expect(deliveredUrls).toEqual([]);
  });
});

describe('replayCreateTaskWithAttachments notices and delivery', () => {
  const loadAttachments = attachmentBlobStore.loadAttachments as jest.Mock;
  let rateLimited: boolean;
  let deliveredUrls: string[];
  let unsubscribe: () => void;

  beforeEach(() => {
    rateLimited = true;
    deliveredUrls = [];
    unsubscribe = subscribeConsoleCreateTaskDelivered((url) => {
      deliveredUrls.push(url);
    });
    loadAttachments.mockReset();
    loadAttachments.mockResolvedValue([makeFile('a.txt')]);
    jest
      .spyOn(consoleApi, 'postConsoleCreateIssue')
      .mockResolvedValue(ISSUE_URL);
    jest
      .spyOn(consoleApi, 'postConsoleAttachment')
      .mockImplementation(async (request) => {
        if (rateLimited) throw new Error(RATE_LIMIT_REASON);
        return `![${request.fileName}](https://example.com/${request.fileName})`;
      });
    jest
      .spyOn(consoleApi, 'postConsoleComment')
      .mockResolvedValue(commentPosted);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    unsubscribe();
    jest.restoreAllMocks();
  });

  const replay = (progressSnapshot: Record<string, unknown>) =>
    replayCreateTaskWithAttachments({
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
        attachmentCount: 1,
        ...progressSnapshot,
      },
      message: 'Create task',
      color: 'blue',
      enqueuedAt: 0,
    } as unknown as Parameters<typeof replayCreateTaskWithAttachments>[0]);

  it('rejects with the full message while a transient failure remains and publishes no delivery', async () => {
    const error = await replay({}).then(
      () => null,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('retried automatically');
    expect((error as Error).message).toContain('a.txt');
    expect(deliveredUrls).toEqual([]);
  });

  it('publishes the delivery once the replay finally completes everything', async () => {
    rateLimited = false;

    await replay({});

    expect(deliveredUrls).toEqual([ISSUE_URL]);
  });
});
