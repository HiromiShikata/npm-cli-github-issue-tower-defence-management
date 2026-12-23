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
  body: '',
  bodyError: descriptionError,
};

describe('ConsoleItemDetail offline fetch failure alert', () => {
  it('does not render body failures or unconfirmed copies while offline', () => {
    const { queryByRole, queryByText, getByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...failureProps}
        consoleOnline={false}
      />,
    );

    expect(queryByRole('alert')).toBeNull();
    expect(queryByText('saved copy')).toBeNull();
    expect(getByText('Not loaded. Fetch failed.')).toHaveAttribute(
      'title',
      descriptionError,
    );
  });

  it('places the failure on the empty description placeholder when online', () => {
    const { container, getByText } = render(
      <ConsoleItemDetail item={issueItem} {...failureProps} />,
    );

    expect(container.querySelector('[role=alert]')).toBeNull();
    expect(getByText('Not loaded. Fetch failed.')).toHaveAttribute(
      'title',
      descriptionError,
    );
  });

  it('does not add an alert when the console returns online', () => {
    const { queryByRole, rerender } = render(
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

    expect(queryByRole('alert')).toBeNull();
  });
});
