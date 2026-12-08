import * as consoleApi from '../lib/consoleApi';
import {
  buildCreatedWithAttachmentFailureMessage,
  createEmptyAttachmentSubmissionProgress,
  createIssueWithAttachments,
} from './ConsolePage';

const ISSUE_URL = 'https://github.com/o/r/issues/321';

describe('buildCreatedWithAttachmentFailureMessage', () => {
  it.each([
    {
      name: 'one failed file with its reason',
      failedAttachments: [{ fileName: 'A.png', reason: 'HTTP 429' }],
      commentPostError: null,
      expected: `Task ${ISSUE_URL} was created. 1 file(s) failed to upload and will be retried automatically until they are delivered: A.png (HTTP 429).`,
    },
    {
      name: 'several failed files each with its own reason',
      failedAttachments: [
        { fileName: 'A.png', reason: 'HTTP 429' },
        { fileName: 'B.txt', reason: 'ERR_NETWORK_CHANGED' },
      ],
      commentPostError: null,
      expected: `Task ${ISSUE_URL} was created. 2 file(s) failed to upload and will be retried automatically until they are delivered: A.png (HTTP 429), B.txt (ERR_NETWORK_CHANGED).`,
    },
    {
      name: 'a failed file and a comment post error',
      failedAttachments: [{ fileName: 'A.png', reason: 'HTTP 429' }],
      commentPostError: 'boom',
      expected: `Task ${ISSUE_URL} was created. 1 file(s) failed to upload and will be retried automatically until they are delivered: A.png (HTTP 429). The summary comment failed to post: boom.`,
    },
    {
      name: 'only a comment post error',
      failedAttachments: [],
      commentPostError: 'boom',
      expected: `Task ${ISSUE_URL} was created. The summary comment failed to post: boom.`,
    },
  ])('$name', ({ failedAttachments, commentPostError, expected }) => {
    expect(
      buildCreatedWithAttachmentFailureMessage(
        ISSUE_URL,
        failedAttachments,
        commentPostError,
      ),
    ).toBe(expected);
  });
});

describe('createIssueWithAttachments attachment failure notice', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const makeFile = (name: string): File => {
    const file = new File(['x'], name);
    (
      file as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }
    ).arrayBuffer = async () => new Uint8Array([120]).buffer;
    return file;
  };

  it('shows the server reason of each failed file and says it is retried automatically', async () => {
    jest
      .spyOn(consoleApi, 'postConsoleCreateIssue')
      .mockResolvedValue(ISSUE_URL);
    jest
      .spyOn(consoleApi, 'postConsoleAttachment')
      .mockImplementation(async (request) => {
        if (request.fileName === 'bad.png') {
          throw new Error(
            'The asset upload policy request was rate-limited (HTTP 429)',
          );
        }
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
    const notices: string[] = [];

    await createIssueWithAttachments(
      'acme',
      'o/r',
      {
        storyName: null,
        agentOptionId: null,
        title: 'Task',
        body: null,
        files: [makeFile('good.png'), makeFile('bad.png')],
      },
      createEmptyAttachmentSubmissionProgress(),
      (notice) => notices.push(notice.message),
    );

    expect(notices).toEqual([
      `Task ${ISSUE_URL} was created. 1 file(s) failed to upload and will be retried automatically until they are delivered: bad.png (The asset upload policy request was rate-limited (HTTP 429)).`,
    ]);
    expect(notices[0]).not.toContain('must be attached again');
  });
});
