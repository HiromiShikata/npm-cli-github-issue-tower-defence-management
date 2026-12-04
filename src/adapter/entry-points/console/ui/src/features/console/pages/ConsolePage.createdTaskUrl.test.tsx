import { createIssueWithRetry } from '../lib/createIssueWithRetry';
import {
  createEmptyAttachmentSubmissionProgress,
  createIssueWithAttachments,
} from './ConsolePage';
import { subscribeConsoleCreatedTaskUrl } from '../logic/consoleCreatedTaskUrl';

jest.mock('../lib/createIssueWithRetry', () => ({
  createIssueWithRetry: jest.fn(),
}));

const CREATED_ISSUE_URL = 'https://github.com/acme/portal/issues/42';

const createInput = {
  title: 'New task',
  storyName: null,
  agentOptionId: null,
  body: null,
  files: [],
};

describe('createIssueWithAttachments created task URL publication', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    {
      name: 'a created issue',
      outcome: { kind: 'created', issueUrl: CREATED_ISSUE_URL },
      expectedUrls: [CREATED_ISSUE_URL],
    },
    {
      name: 'an issue created before a later step failed',
      outcome: {
        kind: 'createdWithIncompleteStep',
        issueUrl: CREATED_ISSUE_URL,
      },
      expectedUrls: [CREATED_ISSUE_URL],
    },
    {
      name: 'a failed creation',
      outcome: { kind: 'notCreated', reason: 'request failed' },
      expectedUrls: [],
    },
  ])('$name', async ({ outcome, expectedUrls }) => {
    (createIssueWithRetry as jest.Mock).mockResolvedValue(outcome);
    const publishedUrls: string[] = [];
    const unsubscribe = subscribeConsoleCreatedTaskUrl((url: string) => {
      publishedUrls.push(url);
    });

    await createIssueWithAttachments(
      'acme',
      'acme/portal',
      createInput,
      createEmptyAttachmentSubmissionProgress(),
    );

    unsubscribe();
    expect(publishedUrls).toEqual(expectedUrls);
  });

  it('does not publish again when progress already contains the created issue URL', async () => {
    (createIssueWithRetry as jest.Mock).mockResolvedValue({
      kind: 'created',
      issueUrl: CREATED_ISSUE_URL,
    });
    const progress = createEmptyAttachmentSubmissionProgress();
    progress.issueUrl = CREATED_ISSUE_URL;
    const publishedUrls: string[] = [];
    const unsubscribe = subscribeConsoleCreatedTaskUrl((url: string) => {
      publishedUrls.push(url);
    });

    await createIssueWithAttachments('acme', 'acme/portal', createInput, progress);

    unsubscribe();
    expect(publishedUrls).toEqual([]);
  });
});
