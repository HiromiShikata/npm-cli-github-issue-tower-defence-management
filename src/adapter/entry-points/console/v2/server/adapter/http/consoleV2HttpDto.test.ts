import type { ConsoleProjectItem } from '../../domain/consoleProjectItem';
import type { ConsoleProjectItemDetail } from '../../domain/consoleProjectItemDetail';
import type {
  ConsoleChangeLogEntry,
  ConsoleLogChange,
} from '../../domain/consoleChangeLog';
import {
  consoleV2ChangeEntryDtoOf,
  consoleV2ChangesBodyOf,
  consoleV2ProjectItemDtoOf,
  consoleV2SnapshotBodyOf,
  consoleV2ProjectItemDetailDtoOf,
  consoleV2ProjectsBodyOf,
} from './consoleV2HttpDto';

const projectItem: ConsoleProjectItem & { extra: string } = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 7,
  title: 'Example item',
  status: 'Todo',
  storyOptionId: 'story-1',
  agent: 'example-agent',
  nextActionDate: '2026-12-24',
  nextActionHour: 9,
  updatedAt: '2026-12-24T00:00:00.000Z',
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
  url: 'https://github.com/owner/repository/issues/7',
  repositoryNameWithOwner: 'owner/repository',
  labels: ['bug'],
  relatedOpenPullRequestUrls: ['https://github.com/owner/repository/pull/8'],
  createdAt: '2026-12-23T00:00:00.000Z',
  executiveSummary: 'Summary',
  extra: 'not transported',
};

describe('consoleV2ProjectItemDtoOf', () => {
  it('maps exactly the public project item fields', () => {
    expect(consoleV2ProjectItemDtoOf(projectItem)).toEqual({
      projectItemId: 'item-1',
      kind: 'Issue',
      number: 7,
      title: 'Example item',
      status: 'Todo',
      storyOptionId: 'story-1',
      agent: 'example-agent',
      nextActionDate: '2026-12-24',
      nextActionHour: 9,
      updatedAt: '2026-12-24T00:00:00.000Z',
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
      url: 'https://github.com/owner/repository/issues/7',
      repositoryNameWithOwner: 'owner/repository',
      labels: ['bug'],
      relatedOpenPullRequestUrls: [
        'https://github.com/owner/repository/pull/8',
      ],
      createdAt: '2026-12-23T00:00:00.000Z',
      executiveSummary: 'Summary',
    });
  });
});

describe('consoleV2ProjectsBodyOf', () => {
  it('maps preparation limits in source order', () => {
    expect(
      consoleV2ProjectsBodyOf([
        { pjcode: 'project-b', maximumPreparingIssuesCount: 12 },
        { pjcode: 'project-a', maximumPreparingIssuesCount: null },
      ]),
    ).toEqual({
      projects: [
        { pjcode: 'project-b', maximumPreparingIssuesCount: 12 },
        { pjcode: 'project-a', maximumPreparingIssuesCount: null },
      ],
    });
  });
});

describe('consoleV2ChangeEntryDtoOf', () => {
  it('maps upsert and delete entries without changing their revisions', () => {
    const cases: ConsoleChangeLogEntry<ConsoleLogChange>[] = [
      { revision: 2, change: { kind: 'upsert', projectItem } },
      { revision: 3, change: { kind: 'delete', projectItemId: 'item-2' } },
      {
        revision: 4,
        change: {
          kind: 'upsertStory',
          story: {
            storyOptionId: 'story-1',
            name: 'Story',
            color: 'RED',
            description: 'Description',
            order: 0,
          },
        },
      },
      {
        revision: 5,
        change: { kind: 'deleteStory', storyOptionId: 'story-2' },
      },
      {
        revision: 6,
        change: {
          kind: 'upsertProject',
          project: {
            pjcode: 'PROJECT-1',
            name: 'Project',
            githubProjectUrl: 'https://github.com/users/owner/projects/1',
          },
        },
      },
    ];

    expect(cases.map(consoleV2ChangeEntryDtoOf)).toEqual([
      {
        revision: 2,
        change: {
          kind: 'upsert',
          projectItem: consoleV2ProjectItemDtoOf(projectItem),
        },
      },
      { revision: 3, change: { kind: 'delete', projectItemId: 'item-2' } },
      {
        revision: 4,
        change: {
          kind: 'upsertStory',
          story: {
            storyOptionId: 'story-1',
            name: 'Story',
            color: 'RED',
            description: 'Description',
            order: 0,
          },
        },
      },
      {
        revision: 5,
        change: { kind: 'deleteStory', storyOptionId: 'story-2' },
      },
      {
        revision: 6,
        change: {
          kind: 'upsertProject',
          project: {
            pjcode: 'PROJECT-1',
            name: 'Project',
            githubProjectUrl: 'https://github.com/users/owner/projects/1',
          },
        },
      },
    ]);
  });
});

describe('consoleV2ChangesBodyOf', () => {
  it('maps every valid change log result', () => {
    const cases = [
      {
        input: { kind: 'upToDate' as const, latestRevision: 4 },
        expected: { kind: 'upToDate', latestRevision: 4 },
      },
      {
        input: {
          kind: 'changes' as const,
          latestRevision: 4,
          entries: [
            {
              revision: 4,
              change: { kind: 'delete' as const, projectItemId: 'item-2' },
            },
          ],
        },
        expected: {
          kind: 'changes',
          latestRevision: 4,
          entries: [
            {
              revision: 4,
              change: { kind: 'delete', projectItemId: 'item-2' },
            },
          ],
        },
      },
      {
        input: {
          kind: 'changes' as const,
          latestRevision: 4,
          generatedAt: '2026-12-25T00:00:00Z',
          entries: [],
        },
        expected: {
          kind: 'changes',
          latestRevision: 4,
          generatedAt: '2026-12-25T00:00:00Z',
          entries: [],
        },
      },
      {
        input: {
          kind: 'fullResyncRequired' as const,
          latestRevision: 8,
          reason: 'cursorOlderThanRetainedRange' as const,
        },
        expected: {
          kind: 'fullResyncRequired',
          latestRevision: 8,
          reason: 'cursorOlderThanRetainedRange',
        },
      },
    ];

    for (const testCase of cases) {
      expect(consoleV2ChangesBodyOf(testCase.input)).toEqual(testCase.expected);
    }
  });
});

describe('consoleV2SnapshotBodyOf', () => {
  it('maps the revision and project item DTOs', () => {
    expect(
      consoleV2SnapshotBodyOf({
        latestRevision: 5,
        project: {
          pjcode: 'PROJECT-1',
          name: 'Project',
          githubProjectUrl: 'https://github.com/users/owner/projects/1',
        },
        stories: [
          {
            storyOptionId: 'story-1',
            name: 'Story',
            color: 'RED',
            description: 'Description',
            order: 0,
          },
        ],
        projectItems: [projectItem],
        generatedAt: '2026-12-25T00:00:00Z',
      }),
    ).toEqual({
      latestRevision: 5,
      project: {
        pjcode: 'PROJECT-1',
        name: 'Project',
        githubProjectUrl: 'https://github.com/users/owner/projects/1',
      },
      stories: [
        {
          storyOptionId: 'story-1',
          name: 'Story',
          color: 'RED',
          description: 'Description',
          order: 0,
        },
      ],
      projectItems: [consoleV2ProjectItemDtoOf(projectItem)],
      generatedAt: '2026-12-25T00:00:00Z',
    });
  });
});

describe('consoleV2ProjectItemDetailDtoOf', () => {
  it('serializes every detail date while preserving the detail contract', () => {
    const detail: ConsoleProjectItemDetail = {
      projectItemId: 'item-7',
      url: 'https://github.com/example/repository/issues/7',
      title: 'Issue title',
      body: 'Body',
      labels: ['bug'],
      state: 'closed',
      stateReason: 'not_planned',
      comments: [
        {
          commentId: '12',
          author: 'author',
          body: 'Comment',
          createdAt: new Date('2026-12-22T00:00:00.000Z'),
        },
      ],
      crossReferences: [
        {
          referencedAt: new Date('2026-12-21T00:00:00.000Z'),
          source: {
            kind: 'Issue',
            repositoryNameWithOwner: 'example/other',
            number: 8,
            title: 'Referenced issue',
            state: 'open',
            stateReason: null,
            url: 'https://github.com/example/other/issues/8',
          },
        },
      ],
      pullRequest: {
        mergeStatus: null,
        files: [],
        commits: [],
      },
      relatedPullRequests: [
        {
          url: 'https://github.com/example/repository/pull/9',
          branchName: 'feature/detail',
          createdAt: new Date('2026-12-20T00:00:00.000Z'),
          isDraft: false,
          isResolvedAllReviewComments: true,
          isCiStatusAvailable: true,
          mergeStatus: {
            isConflicted: false,
            mergeableStatus: 'MERGEABLE',
            isPassedAllCiJob: true,
            isCiStateSuccess: true,
            isBranchOutOfDate: false,
            missingRequiredCheckNames: [],
          },
          summary: null,
          files: [],
          commits: [],
        },
      ],
      issueOperationsEnabled: true,
      updatedAt: new Date('2026-12-24T01:02:03.000Z'),
    };

    expect(consoleV2ProjectItemDetailDtoOf(detail)).toEqual({
      ...detail,
      comments: [
        { ...detail.comments[0], createdAt: '2026-12-22T00:00:00.000Z' },
      ],
      crossReferences: [
        {
          ...detail.crossReferences[0],
          referencedAt: '2026-12-21T00:00:00.000Z',
        },
      ],
      relatedPullRequests: [
        {
          ...detail.relatedPullRequests[0],
          createdAt: '2026-12-20T00:00:00.000Z',
        },
      ],
      updatedAt: '2026-12-24T01:02:03.000Z',
    });
  });
});
