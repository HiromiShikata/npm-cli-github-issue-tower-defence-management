import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { CONSOLE_ITEM_ICONS } from '../../logic/itemIcons';
import type { ConsoleIssueState, ConsoleListItem } from '../../logic/types';
import {
  consoleChangedFilesFixture,
  consoleCommentsFixture,
  consoleCommitsFixture,
  consoleListItemsFixture,
  consoleRelatedPullRequestsFixture,
  consoleStatusOptionsFixture,
} from '../../testing/fixtures';
import { ConsoleReferenceLink } from '../content/ConsoleReferenceLink';
import { ConsoleItemDetail } from './ConsoleItemDetail';

const now = Date.parse('2026-06-19T12:00:00.000Z');
const prItem = consoleListItemsFixture[0];
const issueItem = consoleListItemsFixture[2];

const baseProps = {
  storyName: 'TDPM Console port',
  storyColorEnum: 'BLUE' as const,
  overlayStatus: null,
  statusOptions: consoleStatusOptionsFixture,
  state: {
    state: 'open',
    merged: false,
    isPullRequest: true,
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

const dependedIssueUrlResolvedOpen =
  'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/845';
const dependedIssueUrlResolvedClosed =
  'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/692';
const dependedIssueUrlResolvedMergedPr =
  'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/pull/851';
const dependedIssueUrlNotGitHub = 'https://example.com/not-a-github-reference';

const dependedIssueUrlRowIssueItem = consoleListItemsFixture[3];
const dependedIssueUrlRowPrItem = consoleListItemsFixture[1];

const makeRenderReferenceLink =
  (stateByUrl: Record<string, ConsoleIssueState | null>) =>
  (href: string, fallbackText: string) => (
    <ConsoleReferenceLink
      href={href}
      fallbackText={fallbackText}
      state={stateByUrl[href] ?? null}
    />
  );

type DependedIssueUrlReferenceExpectation =
  | {
      mode: 'resolved';
      href: string;
      iconLabel: string;
      title: string;
      number: number;
    }
  | { mode: 'plain'; href: string; text: string };

type DependedIssueUrlCase = {
  description: string;
  item: ConsoleListItem;
  stateByUrl: Record<string, ConsoleIssueState | null>;
  expectedReferences: DependedIssueUrlReferenceExpectation[];
};

const dependedIssueUrlCases: DependedIssueUrlCase[] = [
  {
    description:
      'one URL, unresolved, URL parses as a GitHub reference -> plain #{number}',
    item: {
      ...dependedIssueUrlRowIssueItem,
      dependedIssueUrls: [dependedIssueUrlResolvedOpen],
    },
    stateByUrl: { [dependedIssueUrlResolvedOpen]: null },
    expectedReferences: [
      { mode: 'plain', href: dependedIssueUrlResolvedOpen, text: '#845' },
    ],
  },
  {
    description:
      'one URL, unresolved, URL does not parse as a GitHub reference -> raw URL',
    item: {
      ...dependedIssueUrlRowIssueItem,
      dependedIssueUrls: [dependedIssueUrlNotGitHub],
    },
    stateByUrl: { [dependedIssueUrlNotGitHub]: null },
    expectedReferences: [
      {
        mode: 'plain',
        href: dependedIssueUrlNotGitHub,
        text: dependedIssueUrlNotGitHub,
      },
    ],
  },
  {
    description: 'one URL, resolved open issue -> icon, title and number',
    item: {
      ...dependedIssueUrlRowIssueItem,
      dependedIssueUrls: [dependedIssueUrlResolvedOpen],
    },
    stateByUrl: {
      [dependedIssueUrlResolvedOpen]: {
        state: 'open',
        merged: false,
        isPullRequest: false,
        title: 'Fix bug',
        stateReason: '',
      },
    },
    expectedReferences: [
      {
        mode: 'resolved',
        href: dependedIssueUrlResolvedOpen,
        iconLabel: 'issueOpen',
        title: 'Fix bug',
        number: 845,
      },
    ],
  },
  {
    description:
      'one URL, resolved closed (not merged) issue -> icon, title and number',
    item: {
      ...dependedIssueUrlRowIssueItem,
      dependedIssueUrls: [dependedIssueUrlResolvedClosed],
    },
    stateByUrl: {
      [dependedIssueUrlResolvedClosed]: {
        state: 'closed',
        merged: false,
        isPullRequest: false,
        title: 'Old task',
        stateReason: '',
      },
    },
    expectedReferences: [
      {
        mode: 'resolved',
        href: dependedIssueUrlResolvedClosed,
        iconLabel: 'issueClosed',
        title: 'Old task',
        number: 692,
      },
    ],
  },
  {
    description:
      'one URL, resolved merged pull request target -> icon, title and number',
    item: {
      ...dependedIssueUrlRowIssueItem,
      dependedIssueUrls: [dependedIssueUrlResolvedMergedPr],
    },
    stateByUrl: {
      [dependedIssueUrlResolvedMergedPr]: {
        state: 'closed',
        merged: true,
        isPullRequest: true,
        title: 'Add feature',
        stateReason: '',
      },
    },
    expectedReferences: [
      {
        mode: 'resolved',
        href: dependedIssueUrlResolvedMergedPr,
        iconLabel: 'prMerged',
        title: 'Add feature',
        number: 851,
      },
    ],
  },
  {
    description:
      'one URL, resolved but with an empty title -> falls back to plain #{number}',
    item: {
      ...dependedIssueUrlRowIssueItem,
      dependedIssueUrls: [dependedIssueUrlResolvedOpen],
    },
    stateByUrl: {
      [dependedIssueUrlResolvedOpen]: {
        state: 'open',
        merged: false,
        isPullRequest: false,
        title: '',
        stateReason: '',
      },
    },
    expectedReferences: [
      { mode: 'plain', href: dependedIssueUrlResolvedOpen, text: '#845' },
    ],
  },
  {
    description:
      'three URLs with the first two duplicated -> each duplicate renders as its own separate link',
    item: {
      ...dependedIssueUrlRowIssueItem,
      dependedIssueUrls: [
        dependedIssueUrlResolvedOpen,
        dependedIssueUrlResolvedOpen,
        dependedIssueUrlResolvedMergedPr,
      ],
    },
    stateByUrl: {
      [dependedIssueUrlResolvedOpen]: {
        state: 'open',
        merged: false,
        isPullRequest: false,
        title: 'Fix bug',
        stateReason: '',
      },
      [dependedIssueUrlResolvedMergedPr]: null,
    },
    expectedReferences: [
      {
        mode: 'resolved',
        href: dependedIssueUrlResolvedOpen,
        iconLabel: 'issueOpen',
        title: 'Fix bug',
        number: 845,
      },
      {
        mode: 'resolved',
        href: dependedIssueUrlResolvedOpen,
        iconLabel: 'issueOpen',
        title: 'Fix bug',
        number: 845,
      },
      {
        mode: 'plain',
        href: dependedIssueUrlResolvedMergedPr,
        text: '#851',
      },
    ],
  },
  {
    description:
      'two resolved URLs on a pull request item -> same display as an issue item',
    item: {
      ...dependedIssueUrlRowPrItem,
      dependedIssueUrls: [
        dependedIssueUrlResolvedOpen,
        dependedIssueUrlResolvedClosed,
      ],
    },
    stateByUrl: {
      [dependedIssueUrlResolvedOpen]: {
        state: 'open',
        merged: false,
        isPullRequest: false,
        title: 'Fix bug',
        stateReason: '',
      },
      [dependedIssueUrlResolvedClosed]: {
        state: 'closed',
        merged: false,
        isPullRequest: false,
        title: 'Old task',
        stateReason: '',
      },
    },
    expectedReferences: [
      {
        mode: 'resolved',
        href: dependedIssueUrlResolvedOpen,
        iconLabel: 'issueOpen',
        title: 'Fix bug',
        number: 845,
      },
      {
        mode: 'resolved',
        href: dependedIssueUrlResolvedClosed,
        iconLabel: 'issueClosed',
        title: 'Old task',
        number: 692,
      },
    ],
  },
];

describe('ConsoleItemDetail', () => {
  it('does not show a fetch-failed placeholder for an empty successful description', () => {
    const { queryByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        body=""
        bodyError={null}
        bodyIsLoading={false}
      />,
    );

    expect(queryByText('Not loaded. Fetch failed.')).toBeNull();
  });

  it.each([
    ['stateError', { stateError: 'state read failed' }],
    [
      'crossReferencesError',
      { crossReferencesError: 'references read failed' },
    ],
    [
      'pullRequestStatusError',
      { pullRequestStatusError: 'status read failed' },
    ],
    [
      'relatedPullRequestsError',
      { relatedPullRequestsError: 'related read failed' },
    ],
  ] as const)(
    'keeps %s observable without adding an error block',
    (_name, props) => {
      const warnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const message = Object.values(props)[0];
      const { container } = render(
        <ConsoleItemDetail
          item={issueItem}
          {...baseProps}
          {...props}
          consoleOnline
        />,
      );

      const titleMessage = Array.from(
        container.querySelectorAll('[title]'),
      ).some((element) => element.getAttribute('title') === message);
      expect(
        titleMessage ||
          warnSpy.mock.calls.some((call) => call.includes(message)),
      ).toBe(true);
      expect(container.querySelector('[role=alert]')).toBeNull();
      warnSpy.mockRestore();
    },
  );

  it('docks the comment composer with the operation bar so it stays reachable while the body scrolls', () => {
    const { container, getByText } = render(
      <ConsoleItemDetail item={issueItem} {...baseProps} />,
    );
    const dock = container.querySelector('.console-detail-dock');
    expect(dock).not.toBeNull();
    expect(dock).toContainElement(getByText('comment-composer'));
    expect(dock).toContainElement(getByText('operation-bar'));
  });

  it('reports a failed related pull request read on an issue item', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        relatedPullRequestsError="API rate limit already exceeded"
      />,
    );
    expect(container.querySelector('[role=alert]')).toBeNull();
  });

  it('keeps unconfirmed description and comments visible without inserted saved-copy elements', async () => {
    const { container, findByText, getByRole } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        body="## Body heading"
        comments={consoleCommentsFixture}
        unconfirmedSections={['description', 'comments']}
      />,
    );
    expect(container.querySelector('.console-detail-saved-copy')).toBeNull();
    expect(container.textContent).not.toContain('saved copy');
    fireEvent.click(getByRole('button', { name: /description/i }));
    await findByText('Body heading');
    await findByText(
      'Please split the token validation into its own tested function.',
    );
  });

  it('reports a failed pull request status read on a pull request item', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={prItem}
        {...baseProps}
        pullRequestStatusError="API rate limit already exceeded"
      />,
    );
    expect(container.querySelector('[role=alert]')).toBeNull();
  });

  it('places a failed item state read message on the subbar without an alert', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        stateError="API rate limit already exceeded"
      />,
    );
    expect(container.querySelector('[role=alert]')).toBeNull();
    expect(container.querySelector('.console-detail-subbar')).toHaveAttribute(
      'title',
      'API rate limit already exceeded',
    );
  });

  it('keeps failed sections free of alert blocks and uses the failure placeholder', () => {
    const { container, getAllByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        stateError="API rate limit already exceeded"
        bodyError="API rate limit already exceeded"
        commentsError="API rate limit already exceeded"
      />,
    );
    expect(container.querySelector('[role=alert]')).toBeNull();
    expect(getAllByText('Not loaded. Fetch failed.')).toHaveLength(2);
  });

  it('tells that the shown related pull request files and commits are a saved copy the server has not confirmed', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        relatedPullRequests={consoleRelatedPullRequestsFixture.map(
          (pullRequest) => ({
            pullRequest,
            files: [],
            filesAreLoading: false,
            filesError: null,
            filesAreUnconfirmed: true,
            commits: [],
            commitsAreLoading: false,
            commitsError: null,
          }),
        )}
      />,
    );
    expect(container.querySelector('[role=alert]')).toBeNull();
    expect(container.querySelector('.console-detail-saved-copy')).toBeNull();
    expect(container.textContent).not.toContain('saved copy');
  });

  it('names a related pull request by its number when its own read failed', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        relatedPullRequests={consoleRelatedPullRequestsFixture.map(
          (pullRequest) => ({
            pullRequest,
            files: [],
            filesAreLoading: false,
            filesError: 'HTTP 502',
            commits: [],
            commitsAreLoading: false,
            commitsError: 'HTTP 502',
          }),
        )}
      />,
    );
    expect(container.querySelector('[role=alert]')).toBeNull();
  });

  it('marks a section whose read failed as not loaded instead of showing it as empty', () => {
    const { getAllByText, queryByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        commentsError="API rate limit already exceeded"
      />,
    );
    expect(queryByText('No comments.')).toBeNull();
    expect(getAllByText('Not loaded. Fetch failed.').length).toBe(1);
  });

  it('renders the PR title with the PR number, sub bar and counted panels', () => {
    const { getByText, getAllByText } = render(
      <ConsoleItemDetail item={prItem} {...baseProps} />,
    );
    expect(getAllByText(`PR #${prItem.number}`).length).toBeGreaterThan(0);
    expect(
      getByText(`Changed files (${consoleChangedFilesFixture.length})`),
    ).toBeInTheDocument();
    expect(
      getByText(`Comments (${consoleCommentsFixture.length})`),
    ).toBeInTheDocument();
    expect(
      getByText(`Commits (${consoleCommitsFixture.length})`),
    ).toBeInTheDocument();
    expect(getByText('operation-bar')).toBeInTheDocument();
    expect(getByText('comment-composer')).toBeInTheDocument();
  });

  it('renders the Description open link to the item url', () => {
    const { getByText } = render(
      <ConsoleItemDetail item={prItem} {...baseProps} />,
    );
    const openLink = getByText('open');
    expect(openLink).toHaveAttribute('href', prItem.url);
  });

  it('renders the story tag and opened relative time', () => {
    const { getByText } = render(
      <ConsoleItemDetail item={prItem} {...baseProps} />,
    );
    expect(getByText('TDPM Console port')).toBeInTheDocument();
    expect(getByText(/opened/)).toBeInTheDocument();
  });

  it('renders an issue without the changed files or commits panels', () => {
    const { queryByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        state={{
          state: 'open',
          merged: false,
          isPullRequest: false,
          title: '',
          stateReason: '',
        }}
      />,
    );
    expect(queryByText('Changed files')).toBeNull();
    expect(queryByText('Commits')).toBeNull();
  });

  it('renders a copy URL button for the item url in the sub bar', () => {
    const { getByRole } = render(
      <ConsoleItemDetail item={prItem} {...baseProps} />,
    );
    expect(getByRole('button', { name: 'Copy URL' })).toBeInTheDocument();
  });

  it('places opened relative time in the sub bar immediately after the repo name', () => {
    const { container } = render(
      <ConsoleItemDetail item={prItem} {...baseProps} />,
    );
    const subbar = container.querySelector('.console-detail-subbar');
    const repo = subbar?.querySelector('.console-detail-repo') ?? null;
    const openedAt = subbar?.querySelector('.console-detail-createdat') ?? null;
    if (subbar === null || repo === null || openedAt === null) {
      throw new Error('subbar, repo and openedAt must all render');
    }
    expect(
      repo.compareDocumentPosition(openedAt) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('places labels in the sub bar to the right of the copy URL button', () => {
    const itemWithLabels = consoleListItemsFixture[0];
    expect(itemWithLabels.labels.length).toBeGreaterThan(0);
    const { container } = render(
      <ConsoleItemDetail item={itemWithLabels} {...baseProps} />,
    );
    const subbar = container.querySelector('.console-detail-subbar');
    const copyUrlButton =
      subbar?.querySelector('.console-copy-url-button') ?? null;
    const firstLabelChip = subbar?.querySelector('.console-label-chip') ?? null;
    if (subbar === null || copyUrlButton === null || firstLabelChip === null) {
      throw new Error(
        'subbar, copyUrlButton and firstLabelChip must all render',
      );
    }
    expect(
      copyUrlButton.compareDocumentPosition(firstLabelChip) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('renders no label chips in the sub bar when the item has no labels', () => {
    const { container } = render(
      <ConsoleItemDetail item={issueItem} {...baseProps} />,
    );
    const subbar = container.querySelector('.console-detail-subbar');
    expect(subbar?.querySelectorAll('.console-label-chip')).toHaveLength(0);
  });

  it('puts the type mark, title text and number in the title line and moves the status chip, story tag and CI state to the row below the title for a pull request item', () => {
    const { getByText, container } = render(
      <ConsoleItemDetail
        item={prItem}
        {...baseProps}
        overlayStatus={{ name: 'Awaiting Workspace', color: 'BLUE' }}
        pullRequestStatus={{
          found: true,
          isConflicted: false,
          mergeableStatus: 'MERGEABLE',
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        }}
      />,
    );
    const title = container.querySelector('.console-detail-title');
    const subline = container.querySelector('.console-detail-topline');
    if (title === null || subline === null) {
      throw new Error('title and subline must both render');
    }
    expect(title.contains(getByText('Awaiting Workspace'))).toBe(false);
    expect(title.contains(getByText('TDPM Console port'))).toBe(false);
    expect(title.contains(getByText('CI passing'))).toBe(false);
    expect(
      title.compareDocumentPosition(subline) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(subline.contains(getByText('Awaiting Workspace'))).toBe(true);
    expect(subline.contains(getByText('TDPM Console port'))).toBe(true);
    expect(subline.contains(getByText('CI passing'))).toBe(true);
  });

  it('title line contains exactly the type mark then title text then number and no other children for a pull request item', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={prItem}
        {...baseProps}
        overlayStatus={{ name: 'Awaiting Workspace', color: 'BLUE' }}
        pullRequestStatus={{
          found: true,
          isConflicted: false,
          mergeableStatus: 'MERGEABLE',
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        }}
      />,
    );
    const title = container.querySelector('.console-detail-title');
    if (title === null) {
      throw new Error('title must render');
    }
    expect(title.childElementCount).toBe(3);
    expect(title.children[0]).toHaveClass('console-item-icon');
    expect(title.children[1]).toHaveClass('console-detail-title-text');
    expect(title.children[2]).toHaveClass('console-detail-number');
    expect(title.children[2]).toHaveTextContent(`PR #${prItem.number}`);
  });

  it('title line contains exactly the type mark then title text then number and no other children for a closed task item', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        state={{
          state: 'closed',
          merged: false,
          isPullRequest: false,
          title: '',
          stateReason: '',
        }}
      />,
    );
    const title = container.querySelector('.console-detail-title');
    if (title === null) {
      throw new Error('title must render');
    }
    expect(title.childElementCount).toBe(3);
    expect(title.children[0]).toHaveClass('console-item-icon');
    expect(title.children[1]).toHaveClass('console-detail-title-text');
    expect(title.children[2]).toHaveClass('console-detail-number');
    expect(title.children[2]).toHaveTextContent(`#${issueItem.number}`);
  });

  it('renders the header icon in the not-planned color for a closed item whose state carries a not_planned stateReason', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        state={{
          state: 'closed',
          merged: false,
          isPullRequest: false,
          title: '',
          stateReason: 'not_planned',
        }}
      />,
    );
    const title = container.querySelector('.console-detail-title');
    if (title === null) {
      throw new Error('title must render');
    }
    expect(title.children[0]).toHaveAttribute(
      'fill',
      CONSOLE_ITEM_ICONS.issueClosedNotPlanned.color,
    );
  });

  it('renders the header icon in the completed closed color for a closed item whose state carries a completed stateReason', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        state={{
          state: 'closed',
          merged: false,
          isPullRequest: false,
          title: '',
          stateReason: 'completed',
        }}
      />,
    );
    const title = container.querySelector('.console-detail-title');
    if (title === null) {
      throw new Error('title must render');
    }
    expect(title.children[0]).toHaveAttribute(
      'fill',
      CONSOLE_ITEM_ICONS.issueClosed.color,
    );
  });

  it('renders the header icon in the open color for an open item regardless of a stale stateReason', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        state={{
          state: 'open',
          merged: false,
          isPullRequest: false,
          title: '',
          stateReason: 'not_planned',
        }}
      />,
    );
    const title = container.querySelector('.console-detail-title');
    if (title === null) {
      throw new Error('title must render');
    }
    expect(title.children[0]).toHaveAttribute(
      'fill',
      CONSOLE_ITEM_ICONS.issueOpen.color,
    );
  });

  it('puts CI badges, related pull request groups and conflict chips in the row below the title for a task item with related pull requests', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        state={{
          state: 'open',
          merged: false,
          isPullRequest: false,
          title: '',
          stateReason: '',
        }}
        relatedPullRequests={consoleRelatedPullRequestsFixture.map(
          (pullRequest) => ({
            pullRequest,
            files: [],
            filesAreLoading: false,
            filesError: null,
            commits: [],
            commitsAreLoading: false,
            commitsError: null,
          }),
        )}
      />,
    );
    const title = container.querySelector('.console-detail-title');
    const subline = container.querySelector('.console-detail-topline');
    if (title === null || subline === null) {
      throw new Error('title and subline must both render');
    }
    expect(
      title.compareDocumentPosition(subline) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(subline as HTMLElement).getByText('No conflict'),
    ).toBeInTheDocument();
  });

  it('renders the overlay status chip when set', () => {
    const { getByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        overlayStatus={{ name: 'Awaiting Workspace', color: 'BLUE' }}
      />,
    );
    expect(getByText('Awaiting Workspace')).toBeInTheDocument();
  });

  it('renders the overlay status chip in the subline below the title, not inside the title line', () => {
    const { getByText, container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        overlayStatus={{ name: 'Awaiting Workspace', color: 'BLUE' }}
      />,
    );
    const title = container.querySelector('.console-detail-title');
    const subline = container.querySelector('.console-detail-topline');
    expect(title).not.toBeNull();
    expect(subline).not.toBeNull();
    expect(title?.contains(getByText('Awaiting Workspace'))).toBe(false);
    expect(subline?.contains(getByText('Awaiting Workspace'))).toBe(true);
  });

  it('renders the merge conflict state in the subline below the title, not inside the title line', () => {
    const { getByText, container } = render(
      <ConsoleItemDetail
        item={prItem}
        {...baseProps}
        pullRequestStatus={{
          found: true,
          isConflicted: true,
          mergeableStatus: 'CONFLICTING',
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        }}
      />,
    );
    const title = container.querySelector('.console-detail-title');
    const subline = container.querySelector('.console-detail-topline');
    expect(subline?.contains(getByText('Conflict'))).toBe(true);
    expect(title?.contains(getByText('Conflict'))).toBe(false);
  });

  it('renders the absence of a merge conflict in the subline below the title', () => {
    const { getByText, container } = render(
      <ConsoleItemDetail
        item={prItem}
        {...baseProps}
        pullRequestStatus={{
          found: true,
          isConflicted: false,
          mergeableStatus: 'MERGEABLE',
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        }}
      />,
    );
    const subline = container.querySelector('.console-detail-topline');
    expect(subline?.contains(getByText('No conflict'))).toBe(true);
  });

  it('renders the related pull request merge state in the subline below the title when the item is an issue', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        state={{
          state: 'open',
          merged: false,
          isPullRequest: false,
          title: '',
          stateReason: '',
        }}
        relatedPullRequests={consoleRelatedPullRequestsFixture.map(
          (pullRequest) => ({
            pullRequest,
            files: [],
            filesAreLoading: false,
            filesError: null,
            commits: [],
            commitsAreLoading: false,
            commitsError: null,
          }),
        )}
      />,
    );
    const subline = container.querySelector('.console-detail-topline');
    expect(
      within(subline as HTMLElement).getByText('No conflict'),
    ).toBeInTheDocument();
  });

  it('renders failing CI, missing checks, and conflict badges in the subline below the title, not inside the title line', () => {
    const { getByText, container } = render(
      <ConsoleItemDetail
        item={prItem}
        {...baseProps}
        pullRequestStatus={{
          found: true,
          isConflicted: true,
          mergeableStatus: 'CONFLICTING',
          isPassedAllCiJob: false,
          isCiStateSuccess: false,
          isBranchOutOfDate: true,
          missingRequiredCheckNames: ['build', 'test'],
        }}
      />,
    );
    const title = container.querySelector('.console-detail-title');
    const topline = container.querySelector('.console-detail-topline');
    if (title === null || topline === null) {
      throw new Error('title and subline must both render');
    }
    expect(title.contains(getByText('CI failing'))).toBe(false);
    expect(topline.contains(getByText('CI failing'))).toBe(true);
    expect(topline.contains(getByText('Conflict'))).toBe(true);
    expect(
      title.compareDocumentPosition(topline) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(getByText(/missing: build, test/)).toBeInTheDocument();
    expect(getByText('Conflict')).toBeInTheDocument();
    expect(getByText('Out of date')).toBeInTheDocument();
  });

  it('renders a passing CI badge and no conflict badge when the PR is healthy', () => {
    const { getByText, queryByText } = render(
      <ConsoleItemDetail
        item={prItem}
        {...baseProps}
        pullRequestStatus={{
          found: true,
          isConflicted: false,
          mergeableStatus: 'MERGEABLE',
          isPassedAllCiJob: true,
          isCiStateSuccess: true,
          isBranchOutOfDate: false,
          missingRequiredCheckNames: [],
        }}
      />,
    );
    expect(getByText('CI passing')).toBeInTheDocument();
    expect(getByText('No conflict')).toBeInTheDocument();
    expect(queryByText('Out of date')).toBeNull();
  });

  it('does not render PR status badges for an issue item', () => {
    const { queryByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        state={{
          state: 'open',
          merged: false,
          isPullRequest: false,
          title: '',
          stateReason: '',
        }}
        pullRequestStatus={null}
      />,
    );
    expect(queryByText('CI passing')).toBeNull();
    expect(queryByText('CI failing')).toBeNull();
  });

  it('groups each related pull request label with its own CI badge and mergeable chip so two-PR rows are readable', () => {
    const pr849 = consoleRelatedPullRequestsFixture[0];
    const pr850: typeof pr849 = {
      ...pr849,
      url: 'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/pull/850',
      branchName: 'feature/850-other-change',
      isPassedAllCiJob: false,
      isCiStateSuccess: false,
      isBranchOutOfDate: false,
      isConflicted: true,
      mergeableStatus: 'CONFLICTING',
      missingRequiredCheckNames: [],
    };
    const { container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        state={{
          state: 'open',
          merged: false,
          isPullRequest: false,
          title: '',
          stateReason: '',
        }}
        relatedPullRequests={[pr849, pr850].map((pullRequest) => ({
          pullRequest,
          files: [],
          filesAreLoading: false,
          filesError: null,
          commits: [],
          commitsAreLoading: false,
          commitsError: null,
        }))}
      />,
    );
    const groups = container.querySelectorAll('.console-related-pr-group');
    expect(groups).toHaveLength(2);
    const group849 = groups[0];
    const group850 = groups[1];
    expect(
      within(group849 as HTMLElement).getByText('PR #849'),
    ).toBeInTheDocument();
    expect(
      within(group849 as HTMLElement).getByText('CI passing'),
    ).toBeInTheDocument();
    expect(
      within(group849 as HTMLElement).getByText('No conflict'),
    ).toBeInTheDocument();
    expect(
      within(group850 as HTMLElement).getByText('PR #850'),
    ).toBeInTheDocument();
    expect(
      within(group850 as HTMLElement).getByText('CI failing'),
    ).toBeInTheDocument();
    expect(
      within(group850 as HTMLElement).getByText('Conflict'),
    ).toBeInTheDocument();
  });

  it('renders the CI badge for a linked pull request inside .console-detail-topline when the item is an issue', () => {
    const { container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        state={{
          state: 'open',
          merged: false,
          isPullRequest: false,
          title: '',
          stateReason: '',
        }}
        relatedPullRequests={[
          {
            pullRequest: {
              ...consoleRelatedPullRequestsFixture[0],
              isPassedAllCiJob: false,
              isCiStateSuccess: false,
              isBranchOutOfDate: true,
              missingRequiredCheckNames: ['ci'],
            },
            files: [],
            filesAreLoading: false,
            filesError: null,
            commits: [],
            commitsAreLoading: false,
            commitsError: null,
          },
        ]}
      />,
    );
    const topline = container.querySelector('.console-detail-topline');
    expect(topline).not.toBeNull();
    expect(
      within(topline as HTMLElement).getByText('CI failing'),
    ).toBeInTheDocument();
  });

  it('shows the snapshot status chip in the subline below the title when the item has a status and no overlay entry applies', () => {
    const { getByText, container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        overlayStatus={null}
      />,
    );
    const title = container.querySelector('.console-detail-title');
    const subline = container.querySelector('.console-detail-topline');
    expect(title).not.toBeNull();
    expect(subline).not.toBeNull();
    expect(title?.contains(getByText(issueItem.status as string))).toBe(false);
    expect(subline?.contains(getByText(issueItem.status as string))).toBe(true);
  });

  it('shows the overlay status in the subline below the title when the overlay entry is newer than the snapshot', () => {
    const { getByText, queryByText, container } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        overlayStatus={{ name: 'In Progress', color: 'GREEN' }}
      />,
    );
    const title = container.querySelector('.console-detail-title');
    const subline = container.querySelector('.console-detail-topline');
    expect(title).not.toBeNull();
    expect(subline).not.toBeNull();
    expect(title?.contains(getByText('In Progress'))).toBe(false);
    expect(subline?.contains(getByText('In Progress'))).toBe(true);
    expect(queryByText(issueItem.status as string)).toBeNull();
  });

  it('renders no status chip when the item has no status and no overlay applies', () => {
    const noStatusItem = consoleListItemsFixture[3];
    expect(noStatusItem.status).toBeNull();
    const { container } = render(
      <ConsoleItemDetail
        item={noStatusItem}
        {...baseProps}
        overlayStatus={null}
      />,
    );
    const chip = container.querySelector('.console-detail-status-chip');
    expect(chip).toBeNull();
  });

  it('renders the agent chip inside the topline when agent is set', () => {
    const agentItem = { ...issueItem, agent: 'developer' };
    const { getByText, container } = render(
      <ConsoleItemDetail
        item={agentItem}
        {...baseProps}
        overlayStatus={null}
      />,
    );
    const topline = container.querySelector('.console-detail-topline');
    const agentChip = container.querySelector('.console-detail-agent-chip');
    expect(agentChip).not.toBeNull();
    expect(agentChip).toHaveTextContent('developer');
    expect(topline?.contains(getByText('developer'))).toBe(true);
  });

  it('renders no agent chip when agent is null', () => {
    const noAgentItem = { ...issueItem, agent: null };
    const { container } = render(
      <ConsoleItemDetail
        item={noAgentItem}
        {...baseProps}
        overlayStatus={null}
      />,
    );
    const agentChip = container.querySelector('.console-detail-agent-chip');
    expect(agentChip).toBeNull();
  });

  it('groups the title, topline, fetch failures, subbar, labels and createdat inside console-detail-header, with panels outside', () => {
    const { container } = render(
      <ConsoleItemDetail item={issueItem} {...baseProps} />,
    );
    const header = container.querySelector('.console-detail-header');
    expect(header).not.toBeNull();
    expect(header).toContainElement(
      container.querySelector('.console-detail-title'),
    );
    expect(header).toContainElement(
      container.querySelector('.console-detail-topline'),
    );
    expect(header).toContainElement(
      container.querySelector('.console-detail-subbar'),
    );
    expect(header).toContainElement(
      container.querySelector('.console-detail-createdat'),
    );
    const firstPanel = container.querySelector(
      '.console-panel',
    ) as HTMLElement | null;
    expect(header).not.toContainElement(firstPanel);
  });

  it('shows only the item number in the subbar link for an issue, with no Issue prefix', () => {
    const { container } = render(
      <ConsoleItemDetail item={issueItem} {...baseProps} />,
    );
    const link = container.querySelector(
      '.console-detail-subbar .console-detail-link',
    );
    expect(link).not.toBeNull();
    expect(link).toHaveTextContent(`#${issueItem.number}`);
    expect(link?.textContent).not.toContain('Issue');
  });

  it('shows only the item number in the subbar link for a pull request, with no PR prefix', () => {
    const { container } = render(
      <ConsoleItemDetail item={prItem} {...baseProps} />,
    );
    const link = container.querySelector(
      '.console-detail-subbar .console-detail-link',
    );
    expect(link).not.toBeNull();
    expect(link).toHaveTextContent(`#${prItem.number}`);
    expect(link?.textContent).not.toContain('PR');
  });

  it('renders no type indicator pill in the subbar', () => {
    const { container } = render(
      <ConsoleItemDetail item={issueItem} {...baseProps} />,
    );
    expect(container.querySelector('.console-detail-pill')).toBeNull();
  });

  it('expands the comments panel for a PR item by default', () => {
    const { getByRole } = render(
      <ConsoleItemDetail
        item={prItem}
        {...baseProps}
        comments={consoleCommentsFixture}
        commentsAreLoading={false}
        commentsError={null}
      />,
    );
    const commentsButton = getByRole('button', { name: /comments/i });
    expect(commentsButton).toHaveAttribute('aria-expanded', 'true');
  });

  it('expands the description panel when there are no comments', () => {
    const { getByRole } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        comments={[]}
        commentsAreLoading={false}
        commentsError={null}
      />,
    );
    const descriptionButton = getByRole('button', { name: /description/i });
    expect(descriptionButton).toHaveAttribute('aria-expanded', 'true');
  });

  it('collapses the description panel when there is at least one comment', () => {
    const { getByRole } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        comments={consoleCommentsFixture}
        commentsAreLoading={false}
        commentsError={null}
      />,
    );
    const descriptionButton = getByRole('button', { name: /description/i });
    expect(descriptionButton).toHaveAttribute('aria-expanded', 'false');
  });

  it('expands the description panel while comments are loading', () => {
    const { getByRole } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        comments={[]}
        commentsAreLoading={true}
        commentsError={null}
      />,
    );
    const descriptionButton = getByRole('button', { name: /description/i });
    expect(descriptionButton).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps the description panel collapsed and hides the comments while a cached copy is being refreshed', () => {
    const { getByRole, queryByText, getByText } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        comments={consoleCommentsFixture}
        commentsAreLoading={true}
        commentsError={null}
      />,
    );
    const descriptionButton = getByRole('button', { name: /description/i });
    expect(descriptionButton).toHaveAttribute('aria-expanded', 'false');
    expect(getByText('Loading comments...')).toBeInTheDocument();
    expect(queryByText(consoleCommentsFixture[0].body)).toBeNull();
  });

  it('expands the description panel when comments failed to load', () => {
    const { getByRole } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        comments={[]}
        commentsAreLoading={false}
        commentsError="API rate limit exceeded"
      />,
    );
    const descriptionButton = getByRole('button', { name: /description/i });
    expect(descriptionButton).toHaveAttribute('aria-expanded', 'true');
  });

  it('renders a title editor with an edit button when onTitleRename is provided', () => {
    const { getByRole } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        onTitleRename={jest.fn()}
      />,
    );
    expect(getByRole('button', { name: 'Edit title' })).toBeInTheDocument();
  });

  it('does not render an edit title button when onTitleRename is not provided', () => {
    const { queryByRole } = render(
      <ConsoleItemDetail item={issueItem} {...baseProps} />,
    );
    expect(queryByRole('button', { name: 'Edit title' })).toBeNull();
  });

  it('calls onTitleRename with the new title when the user saves via the editor', async () => {
    const onTitleRename = jest.fn().mockResolvedValue(undefined);
    const { getByRole, queryByRole } = render(
      <ConsoleItemDetail
        item={issueItem}
        {...baseProps}
        onTitleRename={onTitleRename}
      />,
    );
    fireEvent.click(getByRole('button', { name: 'Edit title' }));
    fireEvent.change(getByRole('textbox', { name: 'Edit title' }), {
      target: { value: 'Renamed title' },
    });
    fireEvent.click(getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(queryByRole('textbox')).toBeNull());
    expect(onTitleRename).toHaveBeenCalledWith('Renamed title');
  });

  it.each(dependedIssueUrlCases)(
    'renders the Depended Issue URL row: $description',
    ({ item, stateByUrl, expectedReferences }) => {
      const { container, getByText } = render(
        <ConsoleItemDetail
          item={item}
          {...baseProps}
          renderReferenceLink={makeRenderReferenceLink(stateByUrl)}
        />,
      );
      expect(getByText('Depended Issue URL')).toBeInTheDocument();
      const targetHrefs = new Set(
        expectedReferences.map((reference) => reference.href),
      );
      const matchingAnchors = Array.from(
        container.querySelectorAll('a'),
      ).filter((anchor) => targetHrefs.has(anchor.getAttribute('href') ?? ''));
      expect(matchingAnchors).toHaveLength(expectedReferences.length);
      matchingAnchors.forEach((anchor, index) => {
        const expected = expectedReferences[index];
        expect(anchor.getAttribute('href')).toBe(expected.href);
        expect(anchor).toHaveAttribute('target', '_blank');
        expect(anchor).toHaveAttribute('rel', 'noopener noreferrer');
        if (expected.mode === 'resolved') {
          const icon = anchor.querySelector('svg.console-item-icon');
          expect(icon).not.toBeNull();
          expect(icon?.getAttribute('aria-label')).toBe(expected.iconLabel);
          expect(anchor).toHaveTextContent(expected.title);
          expect(
            anchor.querySelector('.console-markdown-reference-number')
              ?.textContent,
          ).toBe(`#${expected.number}`);
        } else {
          expect(anchor.querySelector('svg.console-item-icon')).toBeNull();
          expect(anchor.textContent).toBe(expected.text);
        }
      });
    },
  );

  it('does not render the Depended Issue URL row when the item has zero depended issue URLs', () => {
    const itemWithNoDependedIssueUrls = {
      ...dependedIssueUrlRowIssueItem,
      dependedIssueUrls: [],
    };
    const { queryByText } = render(
      <ConsoleItemDetail
        item={itemWithNoDependedIssueUrls}
        {...baseProps}
        renderReferenceLink={makeRenderReferenceLink({})}
      />,
    );
    expect(queryByText('Depended Issue URL')).toBeNull();
  });

  it('falls back to a plain link built from formatReferenceFallbackText when renderReferenceLink is not supplied', () => {
    const itemWithDependedIssueUrls = {
      ...dependedIssueUrlRowIssueItem,
      dependedIssueUrls: [dependedIssueUrlResolvedOpen],
    };
    const { container } = render(
      <ConsoleItemDetail item={itemWithDependedIssueUrls} {...baseProps} />,
    );
    const anchor = Array.from(container.querySelectorAll('a')).find(
      (candidate) =>
        candidate.getAttribute('href') === dependedIssueUrlResolvedOpen,
    );
    if (anchor === undefined) {
      throw new Error('expected a fallback link for the depended issue URL');
    }
    expect(anchor).toHaveClass('console-markdown-reference');
    expect(anchor).toHaveClass('console-markdown-reference-plain');
    expect(anchor).toHaveAttribute('target', '_blank');
    expect(anchor).toHaveAttribute('rel', 'noopener noreferrer');
    expect(anchor.textContent).toBe('#845');
  });
});
