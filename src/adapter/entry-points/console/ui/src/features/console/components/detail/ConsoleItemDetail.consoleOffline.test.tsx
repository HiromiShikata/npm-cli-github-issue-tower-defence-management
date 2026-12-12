import { render } from '@testing-library/react';
import {
  consoleChangedFilesFixture,
  consoleCommentsFixture,
  consoleCommitsFixture,
  consoleListItemsFixture,
  consoleStatusOptionsFixture,
} from '../../testing/fixtures';
import { ConsoleItemDetail } from './ConsoleItemDetail';

const now = Date.parse('2026-06-19T12:00:00.000Z');
const issueItem = consoleListItemsFixture[2];
const descriptionError = 'HTTP 500';
const savedCopyMessage =
  'Saved copy shown for description: the latest is not confirmed by the server';
const descriptionFailureMessage = `Failed to load description: ${descriptionError}`;

const baseProps = {
  storyName: 'TDPM Console port',
  storyColorEnum: 'BLUE' as const,
  overlayStatus: null,
  statusOptions: consoleStatusOptionsFixture,
  state: {
    state: 'open',
    merged: false,
    isPullRequest: false,
    title: '',
    stateReason: '',
  },
  body: '## Body heading',
  bodyIsLoading: false,
  bodyError: null,
  comments: consoleCommentsFixture,
  commentsAreLoading: false,
  commentsError: null,
  files: consoleChangedFilesFixture,
  filesAreLoading: false,
  filesError: null,
  commits: consoleCommitsFixture,
  commitsAreLoading: false,
  commitsError: null,
  pullRequestStatus: null,
  pullRequestStatusError: null,
  relatedPullRequests: [],
  relatedPullRequestsError: null,
  stateError: null,
  now,
  commentComposer: <div>comment-composer</div>,
  operationBar: <div>operation-bar</div>,
};

const failureProps = {
  ...baseProps,
  bodyError: descriptionError,
  unconfirmedSections: ['description'],
};

describe('ConsoleItemDetail offline fetch failure alert', () => {
  it('does not render body failures or unconfirmed copies while offline', () => {
    const { queryByRole, queryByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...failureProps}
        consoleOnline={false}
      />,
    );

    expect(queryByRole('alert')).toBeNull();
    expect(queryByText(savedCopyMessage)).toBeNull();
    expect(queryByText(descriptionFailureMessage)).toBeNull();
  });

  it('renders body failures and unconfirmed copies when online by default', () => {
    const { getByRole } = render(
      <ConsoleItemDetail item={issueItem} {...failureProps} />,
    );

    expect(getByRole('alert')).toHaveTextContent(savedCopyMessage);
    expect(getByRole('alert')).toHaveTextContent(descriptionFailureMessage);
  });

  it('renders the alert again when the console returns online', () => {
    const { getByRole, queryByRole, rerender } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...failureProps}
        consoleOnline={false}
      />,
    );

    expect(queryByRole('alert')).toBeNull();

    rerender(
      <ConsoleItemDetail
        item={issueItem}
        {...failureProps}
        consoleOnline={true}
      />,
    );

    expect(getByRole('alert')).toHaveTextContent(savedCopyMessage);
    expect(getByRole('alert')).toHaveTextContent(descriptionFailureMessage);
  });
});
