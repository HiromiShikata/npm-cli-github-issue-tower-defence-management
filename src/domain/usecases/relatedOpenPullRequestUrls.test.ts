import type { Issue } from '../entities/Issue';
import { buildRelatedOpenPullRequestUrlsByIssueUrl } from './relatedOpenPullRequestUrls';

let issueNumber = 0;

const makeIssue = (overrides: Partial<Issue>): Issue => {
  issueNumber += 1;
  return {
    nameWithOwner: 'demo/repository',
    number: issueNumber,
    title: 'Issue',
    state: 'OPEN',
    status: null,
    story: null,
    nextActionDate: null,
    nextActionHour: null,
    estimationMinutes: null,
    dependedIssueUrls: [],
    completionDate50PercentConfidence: null,
    isPr: false,
    isClosed: false,
    url: `https://github.com/demo/repository/issues/${issueNumber}`,
    assignees: [],
    labels: [],
    org: 'demo',
    repo: 'repository',
    body: '',
    itemId: `item-${issueNumber}`,
    isInProgress: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    author: 'author',
    closingIssueReferenceUrls: [],
    plainCrossRepoIssueReferenceUrls: [],
    agent: null,
    stateReason: null,
    ...overrides,
  };
};

describe('buildRelatedOpenPullRequestUrlsByIssueUrl', () => {
  beforeEach(() => {
    issueNumber = 0;
  });

  it.each([
    {
      name: 'combines closing and cross-repository references in source order',
      issues: [
        makeIssue({
          isPr: true,
          url: 'https://github.com/demo/repository/pull/10',
          closingIssueReferenceUrls: [
            'https://github.com/demo/repository/issues/1',
          ],
          plainCrossRepoIssueReferenceUrls: [
            'https://github.com/other/repository/issues/2',
          ],
        }),
      ],
      expected: new Map([
        [
          'https://github.com/demo/repository/issues/1',
          ['https://github.com/demo/repository/pull/10'],
        ],
        [
          'https://github.com/other/repository/issues/2',
          ['https://github.com/demo/repository/pull/10'],
        ],
      ]),
    },
    {
      name: 'deduplicates repeated references from one pull request',
      issues: [
        makeIssue({
          isPr: true,
          url: 'https://github.com/demo/repository/pull/11',
          closingIssueReferenceUrls: [
            'https://github.com/demo/repository/issues/3',
          ],
          plainCrossRepoIssueReferenceUrls: [
            'https://github.com/demo/repository/issues/3',
          ],
        }),
      ],
      expected: new Map([
        [
          'https://github.com/demo/repository/issues/3',
          ['https://github.com/demo/repository/pull/11'],
        ],
      ]),
    },
    {
      name: 'keeps open pull requests in input order for one issue',
      issues: [
        makeIssue({
          isPr: true,
          url: 'https://github.com/demo/repository/pull/12',
          closingIssueReferenceUrls: [
            'https://github.com/demo/repository/issues/4',
          ],
        }),
        makeIssue({
          isPr: true,
          url: 'https://github.com/demo/repository/pull/13',
          closingIssueReferenceUrls: [
            'https://github.com/demo/repository/issues/4',
          ],
        }),
      ],
      expected: new Map([
        [
          'https://github.com/demo/repository/issues/4',
          [
            'https://github.com/demo/repository/pull/12',
            'https://github.com/demo/repository/pull/13',
          ],
        ],
      ]),
    },
  ])('$name', ({ issues, expected }) => {
    expect(buildRelatedOpenPullRequestUrlsByIssueUrl(issues)).toEqual(expected);
  });

  it('excludes closed pull requests and non-pull-request issues', () => {
    const referencedIssueUrl = 'https://github.com/demo/repository/issues/5';
    const closedPullRequest = makeIssue({
      isPr: true,
      isClosed: true,
      url: 'https://github.com/demo/repository/pull/14',
      closingIssueReferenceUrls: [referencedIssueUrl],
    });
    const issue = makeIssue({
      url: 'https://github.com/demo/repository/issues/15',
      closingIssueReferenceUrls: [referencedIssueUrl],
    });

    expect(
      buildRelatedOpenPullRequestUrlsByIssueUrl([closedPullRequest, issue]),
    ).toEqual(new Map());
  });
});
