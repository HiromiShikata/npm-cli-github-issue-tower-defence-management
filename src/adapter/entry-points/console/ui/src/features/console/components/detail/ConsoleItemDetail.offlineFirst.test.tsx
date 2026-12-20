import { render } from '@testing-library/react';
import { createElement } from 'react';
import {
  consoleListItemsFixture,
  consoleStatusOptionsFixture,
} from '../../testing/fixtures';
import { ConsoleItemDetail } from './ConsoleItemDetail';

const item = consoleListItemsFixture[2];
const baseProps = {
  item,
  storyName: 'Awaiting Owner',
  storyColorEnum: 'BLUE' as const,
  overlayStatus: null,
  statusOptions: consoleStatusOptionsFixture,
  state: {
    state: 'open' as const,
    merged: false,
    isPullRequest: false,
    title: item.title,
    stateReason: '',
  },
  body: 'Stored body',
  bodyIsLoading: false,
  bodyError: null,
  comments: [
    {
      id: 1,
      author: 'alice',
      body: 'Stored comment',
      createdAt: '2026-12-19T06:04:00.000Z',
    },
  ],
  commentsAreLoading: false,
  commentsError: null,
  files: [],
  filesAreLoading: false,
  filesError: null,
  commits: [],
  commitsAreLoading: false,
  commitsError: null,
  pullRequestStatus: null,
  pullRequestStatusError: null,
  relatedPullRequests: [],
  relatedPullRequestsError: null,
  stateError: null,
  now: Date.parse('2026-12-19T07:04:00.000Z'),
  commentComposer: <div />,
  operationBar: <div />,
};

describe('ConsoleItemDetail offline-first stored copy rendering', () => {
  it('shows stored-copy age and marks incomplete comments without presenting them as empty', () => {
    const props = {
      ...baseProps,
      storedCopySyncedAt: '2026-12-19T06:04:00.000Z',
      commentsComplete: false,
    } as never;
    const { getByText, queryByText } = render(
      createElement(ConsoleItemDetail, props),
    );
    expect(getByText('Stored copy · synced 1h ago')).toBeVisible();
    expect(getByText(/comments.*incomplete/i)).toBeVisible();
    expect(queryByText('No comments.')).toBeNull();
  });
});
