import { render, waitFor, within } from '@testing-library/react';
import { ConsoleCreatedTaskUrlToastStack } from '../components/operations/ConsoleCreatedTaskUrlToastStack';
import { useConsoleCreatedTaskUrls } from '../hooks/useConsoleCreatedTaskUrls';
import { createIssueWithRetry } from '../lib/createIssueWithRetry';
import {
  publishConsoleCreatedTaskUrl,
  subscribeConsoleCreatedTaskUrl,
} from '../logic/consoleCreatedTaskUrl';
import {
  createEmptyAttachmentSubmissionProgress,
  createIssueWithAttachments,
} from './ConsolePage';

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

const CreatedTaskUrlPageHarness = () => {
  const { createdTaskUrls, dismissCreatedTaskUrl } =
    useConsoleCreatedTaskUrls();
  return (
    <ConsoleCreatedTaskUrlToastStack
      urls={createdTaskUrls}
      onDismiss={dismissCreatedTaskUrl}
    />
  );
};

describe('createIssueWithAttachments created task URL publication', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    {
      name: 'a created issue',
      outcome: { kind: 'created', issueUrl: CREATED_ISSUE_URL },
      expectedError: false,
      expectedUrls: [CREATED_ISSUE_URL],
    },
    {
      name: 'an issue created before a later step failed',
      outcome: {
        kind: 'createdWithIncompleteStep',
        issueUrl: CREATED_ISSUE_URL,
      },
      expectedError: false,
      expectedUrls: [CREATED_ISSUE_URL],
    },
    {
      name: 'a failed creation',
      outcome: { kind: 'notCreated', reason: 'request failed' },
      expectedError: true,
      expectedUrls: [],
    },
  ])('$name', async ({ outcome, expectedError, expectedUrls }) => {
    (createIssueWithRetry as jest.Mock).mockResolvedValue(outcome);
    const publishedUrls: string[] = [];
    const unsubscribe = subscribeConsoleCreatedTaskUrl((url: string) => {
      publishedUrls.push(url);
    });

    const creation = createIssueWithAttachments(
      'acme',
      'acme/portal',
      createInput,
      createEmptyAttachmentSubmissionProgress(),
    );
    if (expectedError) {
      await expect(creation).rejects.toBeDefined();
    } else {
      await expect(creation).resolves.toBeUndefined();
    }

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

    await createIssueWithAttachments(
      'acme',
      'acme/portal',
      createInput,
      progress,
    );

    unsubscribe();
    expect(publishedUrls).toEqual([]);
  });

  it('shows two copy buttons in one created-task group after two tasks are created', async () => {
    const firstIssueUrl = 'https://github.com/acme/portal/issues/42';
    const secondIssueUrl = 'https://github.com/acme/portal/issues/43';
    const view = render(<CreatedTaskUrlPageHarness />);

    publishConsoleCreatedTaskUrl(firstIssueUrl);
    publishConsoleCreatedTaskUrl(secondIssueUrl);

    const group = await waitFor(() =>
      view.getByRole('group', { name: 'Created tasks' }),
    );
    expect(
      within(group).getAllByRole('button', { name: 'Copy URL' }),
    ).toHaveLength(2);
  });

  it('shows an Open link to the created issue URL after a task is created', async () => {
    const view = render(<CreatedTaskUrlPageHarness />);

    publishConsoleCreatedTaskUrl(CREATED_ISSUE_URL);

    const openLink = await waitFor(() =>
      view.getByRole('link', { name: 'Open' }),
    );
    expect(openLink.getAttribute('href')).toBe(CREATED_ISSUE_URL);
    expect(openLink.getAttribute('target')).toBe('_blank');
  });
});
