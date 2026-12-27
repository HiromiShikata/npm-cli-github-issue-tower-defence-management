import { fireEvent, render } from '@testing-library/react';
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

type LoadingCase = {
  description: string;
  loading: boolean;
  readingStoredCopy: boolean | undefined;
  expectedLoadingText: boolean;
  expectedPlaceholder: boolean;
};

const loadingCases: LoadingCase[] = [
  {
    description: 'loading while the stored copy is being read',
    loading: true,
    readingStoredCopy: true,
    expectedLoadingText: true,
    expectedPlaceholder: false,
  },
  {
    description: 'loading with no stored copy read in progress',
    loading: true,
    readingStoredCopy: false,
    expectedLoadingText: true,
    expectedPlaceholder: false,
  },
  {
    description: 'loading with the stored copy flag omitted',
    loading: true,
    readingStoredCopy: undefined,
    expectedLoadingText: true,
    expectedPlaceholder: false,
  },
];

describe('ConsoleItemDetail stored copy read state', () => {
  it('does not show an empty description or reset a user-opened panel while detail data loads', () => {
    const { getByRole, queryByText, rerender } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        body=""
        comments={[]}
        bodyIsLoading={true}
        commentsAreLoading={true}
      />,
    );

    expect(queryByText('No description provided.')).toBeNull();
    const descriptionButton = getByRole('button', { name: /description/i });
    expect(descriptionButton).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(descriptionButton);

    rerender(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        body="## Loaded body"
        comments={consoleCommentsFixture}
        bodyIsLoading={false}
        commentsAreLoading={false}
      />,
    );

    expect(getByRole('button', { name: /description/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(queryByText('No description provided.')).toBeNull();
  });

  it('shows the empty-description message after a loaded item really has no body', () => {
    const { getByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        body=""
        comments={[]}
        bodyIsLoading={false}
        commentsAreLoading={false}
      />,
    );

    expect(getByText('No description provided.')).toBeInTheDocument();
  });

  it('keeps an empty description collapsed while stored copies are being read', () => {
    const { getByRole, queryByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        body=""
        comments={[]}
        bodyIsLoading={false}
        bodyIsReadingStoredCopy={true}
        commentsAreLoading={false}
        commentsAreReadingStoredCopy={true}
      />,
    );

    expect(getByRole('button', { name: /description/i })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(queryByText('No description provided.')).toBeNull();
  });

  it('shows the body and comments after loading an item with no stored copy', () => {
    const { getByRole, getByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        body="## Loaded body"
        comments={consoleCommentsFixture}
        bodyIsLoading={false}
        bodyIsReadingStoredCopy={false}
        commentsAreLoading={false}
        commentsAreReadingStoredCopy={false}
      />,
    );

    expect(getByText(consoleCommentsFixture[0].body)).toBeInTheDocument();
    fireEvent.click(getByRole('button', { name: /description/i }));
    expect(getByText('Loaded body')).toBeInTheDocument();
  });

  it.each(loadingCases)(
    'renders the description loading text and placeholder as expected when $description',
    ({
      loading,
      readingStoredCopy,
      expectedLoadingText,
      expectedPlaceholder,
    }) => {
      const { container, queryByText } = render(
        <ConsoleItemDetail
          item={issueItem}
          {...baseProps}
          comments={[]}
          bodyIsLoading={loading}
          bodyIsReadingStoredCopy={readingStoredCopy}
        />,
      );

      expect(queryByText('Loading description...') !== null).toBe(
        expectedLoadingText,
      );
      expect(
        container.querySelector('.console-detail-body-reading-stored-copy') !==
          null,
      ).toBe(expectedPlaceholder);
    },
  );

  it.each(loadingCases)(
    'renders the comments loading text and placeholder as expected when $description',
    ({
      loading,
      readingStoredCopy,
      expectedLoadingText,
      expectedPlaceholder,
    }) => {
      const { container, queryByText } = render(
        <ConsoleItemDetail
          item={issueItem}
          {...baseProps}
          commentsAreLoading={loading}
          commentsAreReadingStoredCopy={readingStoredCopy}
        />,
      );

      expect(queryByText('Loading comments...') !== null).toBe(
        expectedLoadingText && readingStoredCopy !== true,
      );
      expect(
        container.querySelector('.console-comment-reading-stored-copy') !==
          null,
      ).toBe(expectedPlaceholder || readingStoredCopy === true);
    },
  );

  it('renders the description once it is no longer loading even if the stored copy flag is still set', () => {
    const { getByText, queryByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        comments={[]}
        bodyIsLoading={false}
        bodyIsReadingStoredCopy={true}
      />,
    );

    expect(getByText('Body heading')).toBeInTheDocument();
    expect(queryByText('Loading description...')).toBeNull();
  });
});
