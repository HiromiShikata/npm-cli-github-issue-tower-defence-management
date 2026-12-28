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

type UnconfirmedSectionsCase = {
  description: string;
  unconfirmedSections?: string[];
  isUnconfirmed: boolean;
};

const unconfirmedSectionsCases: UnconfirmedSectionsCase[] = [
  {
    description: 'body is unconfirmed',
    unconfirmedSections: ['body'],
    isUnconfirmed: true,
  },
  {
    description: 'description is unconfirmed',
    unconfirmedSections: ['description'],
    isUnconfirmed: true,
  },
  {
    description: 'comments are unconfirmed',
    unconfirmedSections: ['comments'],
    isUnconfirmed: true,
  },
  {
    description: 'body, description and comments are unconfirmed',
    unconfirmedSections: ['body', 'description', 'comments'],
    isUnconfirmed: true,
  },
  {
    description: 'no sections are unconfirmed',
    unconfirmedSections: [],
    isUnconfirmed: false,
  },
  {
    description: 'only another section is unconfirmed',
    unconfirmedSections: ['files'],
    isUnconfirmed: false,
  },
  {
    description: 'unconfirmed sections are omitted',
    isUnconfirmed: false,
  },
];

it('marks the detail root while body, description or comments are unconfirmed', () => {
  const confirmedView = render(
    <ConsoleItemDetail item={issueItem} {...baseProps} />,
  );
  const confirmedArticle = confirmedView.container.querySelector('article');
  if (confirmedArticle === null) throw new Error('article was not rendered');
  const confirmedElementCount = confirmedArticle.querySelectorAll('*').length;

  for (const testCase of unconfirmedSectionsCases) {
    const view = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        {...(testCase.unconfirmedSections === undefined
          ? {}
          : { unconfirmedSections: testCase.unconfirmedSections })}
      />,
    );
    const article = view.container.querySelector('article');
    if (article === null) throw new Error('article was not rendered');

    if (testCase.isUnconfirmed) {
      expect(article).toHaveAttribute('data-unconfirmed', 'true');
      expect(article).toHaveAttribute('aria-busy', 'true');
    } else {
      expect(article).not.toHaveAttribute('data-unconfirmed');
      expect(article).not.toHaveAttribute('aria-busy');
    }
    expect(article.querySelectorAll('*').length).toBe(confirmedElementCount);
  }
});
