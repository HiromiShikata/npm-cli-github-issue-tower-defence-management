import { createIssueWithRetry } from '../lib/createIssueWithRetry';
import { subscribeConsoleCreateTaskDelivered } from '../logic/consoleCreateTaskDelivered';
import {
  type CreateIssueNotice,
  createEmptyAttachmentSubmissionProgress,
  createIssueWithAttachments,
} from './ConsolePage';

jest.mock('../lib/createIssueWithRetry', () => ({
  createIssueWithRetry: jest.fn(),
}));

const ISSUE_URL = 'https://github.com/acme/portal/issues/42';

const createInput = {
  title: 'New task',
  storyName: null,
  agentOptionId: null,
  body: null,
  files: [],
};

describe('createIssueWithAttachments incomplete post-creation step', () => {
  let deliveredUrls: string[];
  let unsubscribe: () => void;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    deliveredUrls = [];
    unsubscribe = subscribeConsoleCreateTaskDelivered((url) => {
      deliveredUrls.push(url);
    });
  });

  afterEach(() => {
    unsubscribe();
    jest.restoreAllMocks();
  });

  it('reports the notice as retried automatically and publishes no delivery', async () => {
    (createIssueWithRetry as jest.Mock).mockResolvedValue({
      kind: 'createdWithIncompleteStep',
      issueUrl: ISSUE_URL,
      failedStep: 'updateStory',
      reason: 'story update failed',
    });
    const notices: CreateIssueNotice[] = [];

    await createIssueWithAttachments(
      'acme',
      'acme/portal',
      createInput,
      createEmptyAttachmentSubmissionProgress(),
      (notice) => notices.push(notice),
    );

    expect(notices).toHaveLength(1);
    expect(notices[0].issueUrl).toBe(ISSUE_URL);
    expect(notices[0].retriedAutomatically).toBe(true);
    expect(notices[0].displayMessage).toBe(notices[0].message);
    expect(notices[0].message).toContain(ISSUE_URL);
    expect(notices[0].message).toContain('updateStory');
    expect(deliveredUrls).toEqual([]);
  });

  it('publishes the delivery when a later attempt on the same progress completes the step', async () => {
    const progress = createEmptyAttachmentSubmissionProgress();
    (createIssueWithRetry as jest.Mock).mockResolvedValueOnce({
      kind: 'createdWithIncompleteStep',
      issueUrl: ISSUE_URL,
      failedStep: 'updateStory',
      reason: 'story update failed',
    });
    await createIssueWithAttachments(
      'acme',
      'acme/portal',
      createInput,
      progress,
    );
    expect(deliveredUrls).toEqual([]);

    (createIssueWithRetry as jest.Mock).mockResolvedValueOnce({
      kind: 'created',
      issueUrl: ISSUE_URL,
    });
    await createIssueWithAttachments(
      'acme',
      'acme/portal',
      createInput,
      progress,
    );

    expect(deliveredUrls).toEqual([ISSUE_URL]);
  });
});
