import type { Issue } from '../../entities/Issue';
import type { FieldOption, Project } from '../../entities/Project';
import { computeBodyDigest } from './consoleBodyDigest';
import { GenerateConsoleListsUseCase } from './GenerateConsoleListsUseCase';

const ASSIGNEE = 'owner-login';

const storyOption = (
  id: string,
  name: string,
  color: FieldOption['color'],
): FieldOption => ({ id, name, color, description: '' });

const STORY_OPTIONS: FieldOption[] = [
  storyOption('s1', 'regular / NO STORY; SET STORY FIELD', 'GRAY'),
  storyOption('s2', 'Story Alpha', 'BLUE'),
  storyOption('s3', 'Story Beta', 'GREEN'),
];

const STATUS_OPTIONS: FieldOption[] = [
  storyOption('st-aw', 'Awaiting Workspace', 'BLUE'),
  storyOption('st-prep', 'Preparation', 'YELLOW'),
  storyOption('st-failed', 'Failed Preparation', 'RED'),
  storyOption('st-aqc', 'Awaiting Owner', 'GREEN'),
  storyOption('st-todo', 'Todo by human', 'PINK'),
  storyOption('st-tmux', 'In Tmux by human', 'RED'),
  storyOption('st-done', 'Done', 'PURPLE'),
  storyOption('st-icebox', 'Icebox', 'GRAY'),
];

const baseProject = (story: Project['story']): Project => ({
  id: 'project-node-id',
  url: 'https://github.com/orgs/demo/projects/1',
  databaseId: 1,
  name: 'demo',
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: STATUS_OPTIONS,
  },
  nextActionDate: null,
  nextActionHour: null,
  story,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
});

const projectWithStory: Project = baseProject({
  name: 'story',
  fieldId: 'story-field',
  databaseId: 2,
  stories: STORY_OPTIONS,
  workflowManagementStory: { id: 'wm', name: 'workflow management' },
});

let issueCounter = 0;
const makeIssue = (overrides: Partial<Issue>): Issue => {
  issueCounter += 1;
  return {
    nameWithOwner: 'demo/repo',
    number: issueCounter,
    title: `Issue ${issueCounter}`,
    state: 'OPEN',
    status: null,
    story: null,
    nextActionDate: null,
    nextActionHour: null,
    estimationMinutes: null,
    dependedIssueUrls: [],
    completionDate50PercentConfidence: null,
    url: `https://github.com/demo/repo/issues/${issueCounter}`,
    assignees: [ASSIGNEE],
    labels: [],
    org: 'demo',
    repo: 'repo',
    body: 'should never be projected',
    itemId: `item-${issueCounter}`,
    isPr: false,
    isInProgress: false,
    isClosed: false,
    createdAt: new Date('2026-06-13T08:18:45.000Z'),
    author: 'someone',
    closingIssueReferenceUrls: [],
    plainCrossRepoIssueReferenceUrls: [],
    agent: null,
    stateReason: null,
    ...overrides,
  };
};

describe('GenerateConsoleListsUseCase', () => {
  const usecase = new GenerateConsoleListsUseCase();
  const generatedAt = '2026-06-14T07:22:33Z';
  const NOW = new Date('2026-06-14T10:00:00Z');

  beforeEach(() => {
    issueCounter = 0;
  });

  const run = (
    issues: Issue[],
    project: Project = projectWithStory,
    workflowBlockerStoryName: string | null = 'regular / WORKFLOW BLOCKER',
    urlOfStoryView: string | null = null,
    now: Date = NOW,
  ) =>
    usecase.run({
      project,
      issues,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      generatedAt,
      workflowBlockerStoryName,
      urlOfStoryView,
      now,
    });

  describe('common actionable filter', () => {
    it('rejects closed issues', () => {
      const result = run([
        makeIssue({ status: 'Todo by human', isClosed: true }),
      ]);
      expect(result['todo-by-human'].items).toHaveLength(0);
    });

    it('rejects issues not assigned to the assignee login', () => {
      const result = run([
        makeIssue({ status: 'Todo by human', assignees: ['other-person'] }),
      ]);
      expect(result['todo-by-human'].items).toHaveLength(0);
    });

    it('rejects issues with a depended issue url', () => {
      const result = run([
        makeIssue({
          status: 'Todo by human',
          dependedIssueUrls: ['https://github.com/demo/repo/issues/99'],
        }),
      ]);
      expect(result['todo-by-human'].items).toHaveLength(0);
    });

    it('rejects issues with a next action date', () => {
      const result = run([
        makeIssue({
          status: 'Todo by human',
          nextActionDate: new Date('2026-07-01T00:00:00.000Z'),
        }),
      ]);
      expect(result['todo-by-human'].items).toHaveLength(0);
    });

    it('rejects issues with a next action hour', () => {
      const result = run([
        makeIssue({ status: 'Todo by human', nextActionHour: 9 }),
      ]);
      expect(result['todo-by-human'].items).toHaveLength(0);
    });

    it('accepts an issue that passes every actionable condition', () => {
      const result = run([makeIssue({ status: 'Todo by human' })]);
      expect(result['todo-by-human'].items).toHaveLength(1);
    });
  });

  describe('per-tab selectors', () => {
    it('selects awaiting owner items case-insensitively for prs', () => {
      const result = run([
        makeIssue({ status: 'awaiting owner' }),
        makeIssue({ status: 'Awaiting Owner' }),
        makeIssue({ status: 'Awaiting Workspace' }),
      ]);
      expect(result.prs.items).toHaveLength(2);
    });

    it('shows prs items with nextActionDate set', () => {
      const result = run([
        makeIssue({
          status: 'Awaiting Owner',
          nextActionDate: new Date('2026-07-01T00:00:00.000Z'),
        }),
      ]);
      expect(result.prs.items).toHaveLength(1);
    });

    it('shows prs items with nextActionHour set', () => {
      const result = run([
        makeIssue({
          status: 'Awaiting Owner',
          nextActionHour: 9,
        }),
      ]);
      expect(result.prs.items).toHaveLength(1);
    });

    it('selects failed preparation items only with exact case', () => {
      const result = run([
        makeIssue({ status: 'Failed Preparation' }),
        makeIssue({ status: 'failed preparation' }),
        makeIssue({ status: 'FAILED PREPARATION' }),
      ]);
      expect(result['failed-preparation'].items).toHaveLength(1);
      expect(result['failed-preparation'].items[0].number).toBe(1);
    });

    it('includes failed preparation items that have depended issue urls', () => {
      const result = run([
        makeIssue({
          status: 'Failed Preparation',
          dependedIssueUrls: ['https://github.com/demo/repo/issues/99'],
        }),
      ]);
      expect(result['failed-preparation'].items).toHaveLength(1);
    });

    it('selects todo-by-human items for the current and legacy status with exact case', () => {
      const result = run([
        makeIssue({ status: 'Todo by human' }),
        makeIssue({ status: 'Todo' }),
        makeIssue({ status: 'todo by human' }),
        makeIssue({ status: 'Awaiting Workspace' }),
      ]);
      expect(result['todo-by-human'].items.map((item) => item.number)).toEqual([
        1, 2,
      ]);
    });

    it('rejects a non-actionable todo-by-human issue', () => {
      const result = run([
        makeIssue({ status: 'Todo by human', nextActionHour: 9 }),
      ]);
      expect(result['todo-by-human'].items).toHaveLength(0);
    });
  });

  describe('workflow-blocker tab', () => {
    it('selects items whose story matches the configured name case-insensitively', () => {
      const result = run([
        makeIssue({ story: 'regular / WORKFLOW BLOCKER' }),
        makeIssue({ story: 'regular / workflow blocker' }),
        makeIssue({ story: 'Story Alpha', storyOptionId: 's2' }),
        makeIssue({ story: null }),
      ]);
      expect(result['workflow-blocker'].items).toHaveLength(2);
    });

    it('includes matching items regardless of their status', () => {
      const result = run([
        makeIssue({ story: 'regular / WORKFLOW BLOCKER', status: 'Unread' }),
        makeIssue({
          story: 'regular / WORKFLOW BLOCKER',
          status: 'Awaiting Owner',
        }),
        makeIssue({ story: 'regular / WORKFLOW BLOCKER', status: null }),
      ]);
      expect(result['workflow-blocker'].items).toHaveLength(3);
    });

    it('includes matching items that are not actionable', () => {
      const result = run([
        makeIssue({
          story: 'regular / WORKFLOW BLOCKER',
          nextActionDate: new Date('2026-07-01T00:00:00.000Z'),
        }),
        makeIssue({
          story: 'regular / WORKFLOW BLOCKER',
          nextActionHour: 9,
        }),
        makeIssue({
          story: 'regular / WORKFLOW BLOCKER',
          dependedIssueUrls: ['https://github.com/demo/repo/issues/99'],
        }),
      ]);
      expect(result['workflow-blocker'].items).toHaveLength(3);
    });

    it('excludes closed matching items', () => {
      const result = run([
        makeIssue({ story: 'regular / WORKFLOW BLOCKER', isClosed: true }),
        makeIssue({ story: 'regular / WORKFLOW BLOCKER', isClosed: false }),
      ]);
      expect(result['workflow-blocker'].items).toHaveLength(1);
      expect(result['workflow-blocker'].items[0].number).toBe(2);
    });

    it('returns no items when the workflow blocker story name is not configured', () => {
      const result = run(
        [makeIssue({ story: 'regular / WORKFLOW BLOCKER' })],
        projectWithStory,
        null,
      );
      expect(result['workflow-blocker'].items).toHaveLength(0);
    });
  });

  describe('common item projection', () => {
    it('projects the expected keys and never includes a body field', () => {
      const result = run([
        makeIssue({
          status: 'Awaiting Owner',
          story: 'Story Alpha',
          storyOptionId: 's2',
          labels: ['bug', 'p1'],
          isPr: true,
        }),
      ]);
      const item = result.prs.items[0];
      expect(Object.keys(item).sort()).toEqual(
        [
          'agent',
          'agentOptionId',
          'bodyDigest',
          'commentCount',
          'createdAt',
          'dependedIssueUrls',
          'isPr',
          'itemId',
          'labels',
          'lastCommentId',
          'lastCommentUpdatedAt',
          'nameWithOwner',
          'nextActionDate',
          'nextActionHour',
          'number',
          'projectItemId',
          'relatedOpenPullRequestUrls',
          'repo',
          'status',
          'story',
          'storyOptionId',
          'title',
          'updatedAt',
          'url',
        ].sort(),
      );
      expect(item).not.toHaveProperty('body');
      expect(item.repo).toBe('demo/repo');
      expect(item.nameWithOwner).toBe('demo/repo');
      expect(item.projectItemId).toBe(item.itemId);
      expect(item.isPr).toBe(true);
      expect(item.story).toBe('Story Alpha');
      expect(item).toHaveProperty('storyOptionId', 's2');
      expect(item.labels).toEqual(['bug', 'p1']);
    });

    it('emits the status, reactivation-trigger and depended issue url fields', () => {
      const result = run([
        makeIssue({
          story: 'regular / WORKFLOW BLOCKER',
          status: 'Unread',
          nextActionDate: new Date('2026-06-20T07:00:00.000Z'),
          nextActionHour: 9,
          dependedIssueUrls: [
            'https://github.com/demo/repo/issues/10',
            'https://github.com/demo/repo/issues/11',
          ],
        }),
      ]);
      const item = result['workflow-blocker'].items[0];
      expect(item.status).toBe('Unread');
      expect(item.nextActionDate).toBe('2026-06-20T07:00:00.000Z');
      expect(item.nextActionHour).toBe(9);
      expect(item.dependedIssueUrls).toEqual([
        'https://github.com/demo/repo/issues/10',
        'https://github.com/demo/repo/issues/11',
      ]);
    });

    it('emits the pure body digest for the issue body', () => {
      const result = run([
        makeIssue({ status: 'Awaiting Owner', body: 'digest me' }),
      ]);

      expect(result.prs.items[0]?.bodyDigest).toBe(
        computeBodyDigest('digest me'),
      );
      expect(result.prs.items[0]?.bodyDigest).not.toBe(
        computeBodyDigest('different body'),
      );
    });

    it('emits comment-change signals for issues without updatedAt', () => {
      const base = makeIssue({ status: 'Awaiting Owner' });
      const withComments = run([
        Object.assign(base, {
          commentCount: 1,
          lastCommentId: 10,
          lastCommentUpdatedAt: new Date('2026-06-14T09:00:00Z'),
        }),
      ]).prs.items.find((item) => item.url === base.url);
      expect(withComments).toEqual(
        expect.objectContaining({
          commentCount: 1,
          lastCommentId: 10,
          lastCommentUpdatedAt: '2026-06-14T09:00:00.000Z',
        }),
      );
    });

    it('emits null reactivation-trigger fields and an empty depended url array when absent', () => {
      const result = run([
        makeIssue({
          status: 'Awaiting Owner',
          nextActionDate: null,
          nextActionHour: null,
          dependedIssueUrls: [],
        }),
      ]);
      const item = result.prs.items[0];
      expect(item.status).toBe('Awaiting Owner');
      expect(item.nextActionDate).toBeNull();
      expect(item.nextActionHour).toBeNull();
      expect(item.dependedIssueUrls).toEqual([]);
    });

    it('maps a null story to an empty string', () => {
      const result = run([
        makeIssue({ status: 'Awaiting Owner', story: null }),
      ]);
      expect(result.prs.items[0].story).toBe('');
    });

    it('serializes createdAt as an ISO string keeping milliseconds', () => {
      const result = run([
        makeIssue({
          status: 'Awaiting Owner',
          createdAt: new Date('2026-06-13T08:18:45.000Z'),
        }),
      ]);
      expect(result.prs.items[0].createdAt).toBe('2026-06-13T08:18:45.000Z');
    });

    it.each([
      [
        'a set updatedAt as an ISO string keeping milliseconds',
        new Date('2026-06-14T09:00:01.250Z'),
        '2026-06-14T09:00:01.250Z',
      ],
      ['an absent updatedAt as null', undefined, null],
    ])('serializes updatedAt: %s', (_name, updatedAt, expected) => {
      const result = run([makeIssue({ status: 'Awaiting Owner', updatedAt })]);
      expect(result.prs.items[0].updatedAt).toBe(expected);
    });
  });

  describe('story order stable sort', () => {
    it('sorts by story field order and places unknown stories last', () => {
      const result = run([
        makeIssue({
          status: 'Todo by human',
          story: 'Story Beta',
          storyOptionId: 's3',
        }),
        makeIssue({ status: 'Todo by human', story: 'Unmapped Story' }),
        makeIssue({
          status: 'Todo by human',
          story: 'Story Alpha',
          storyOptionId: 's2',
        }),
        makeIssue({
          status: 'Todo by human',
          story: 'Story Beta',
          storyOptionId: 's3',
        }),
      ]);
      expect(result['todo-by-human'].items.map((i) => i.story)).toEqual([
        'Story Alpha',
        'Story Beta',
        'Story Beta',
        'Unmapped Story',
      ]);
    });

    it('keeps original order between items sharing the same story (stable)', () => {
      const result = run([
        makeIssue({
          status: 'Todo by human',
          story: 'Story Alpha',
          storyOptionId: 's2',
          title: 'first',
        }),
        makeIssue({
          status: 'Todo by human',
          story: 'Story Alpha',
          storyOptionId: 's2',
          title: 'second',
        }),
      ]);
      expect(result['todo-by-human'].items.map((i) => i.title)).toEqual([
        'first',
        'second',
      ]);
    });

    it('groups items of different unknown stories contiguously even when interleaved by original position', () => {
      const result = run([
        makeIssue({ status: 'Todo by human', story: 'Unknown Story A' }),
        makeIssue({ status: 'Todo by human', story: 'Unknown Story B' }),
        makeIssue({ status: 'Todo by human', story: 'Unknown Story A' }),
      ]);
      expect(result['todo-by-human'].items.map((i) => i.story)).toEqual([
        'Unknown Story A',
        'Unknown Story A',
        'Unknown Story B',
      ]);
    });
  });

  describe('options construction', () => {
    it('excludes awaiting quality check and done from prs status options', () => {
      const names = run([]).prs.statusOptions.map((o) => o.name);
      expect(names).not.toContain('Awaiting Owner');
      expect(names).not.toContain('Done');
      expect(names).toContain('Awaiting Workspace');
    });

    it('excludes the failed-preparation routing-excluded set', () => {
      const names = run([])['failed-preparation'].statusOptions.map(
        (o) => o.name,
      );
      for (const excluded of [
        'Failed Preparation',
        'Done',
        'Preparation',
        'Icebox',
        'In Tmux by human',
      ]) {
        expect(names).not.toContain(excluded);
      }
      expect(names).toContain('Awaiting Workspace');
    });

    it('includes todo by human but excludes done from todo-by-human status options', () => {
      const names = run([])['todo-by-human'].statusOptions.map((o) => o.name);
      expect(names).toContain('Todo by human');
      expect(names).not.toContain('Done');
      expect(names).toContain('Awaiting Workspace');
    });

    it('builds storyOrder from story field option order', () => {
      expect(run([]).prs.storyOrder).toEqual([
        'regular / NO STORY; SET STORY FIELD',
        'Story Alpha',
        'Story Beta',
      ]);
    });
  });

  describe('storyColors shape per tab', () => {
    it('uses object color values for prs and failed-preparation', () => {
      const result = run([]);
      expect(result.prs.storyColors['s2']).toEqual({ color: 'BLUE' });
      expect(result['failed-preparation'].storyColors['s2']).toEqual({
        color: 'BLUE',
      });
    });
  });

  describe('generatedAt and pjcode passthrough', () => {
    it('writes the provided generatedAt without milliseconds on every tab', () => {
      const result = run([]);
      expect(result.prs.generatedAt).toBe(generatedAt);
      expect(result['failed-preparation'].generatedAt).toBe(generatedAt);
      expect(generatedAt).not.toMatch(/\.\d{3}Z$/);
    });

    it('writes the configured pjcode on every tab', () => {
      const result = run([]);
      expect(result.prs.pjcode).toBe('demo');
      expect(result['failed-preparation'].pjcode).toBe('demo');
    });
  });

  describe('related open pull requests', () => {
    const awaitingOwnerIssue = (): Issue =>
      makeIssue({ status: 'Awaiting Owner' });

    it('projects the open pull request that closes the issue', () => {
      const issue = awaitingOwnerIssue();
      const pullRequest = makeIssue({
        status: 'Awaiting Owner',
        isPr: true,
        url: 'https://github.com/demo/repo/pull/501',
        closingIssueReferenceUrls: [issue.url],
      });
      const result = run([issue, pullRequest]);
      const projected = result.prs.items.find((item) => item.url === issue.url);
      expect(projected?.relatedOpenPullRequestUrls).toEqual([
        'https://github.com/demo/repo/pull/501',
      ]);
    });

    it('ignores a closed pull request that closes the issue', () => {
      const issue = awaitingOwnerIssue();
      const pullRequest = makeIssue({
        isPr: true,
        isClosed: true,
        url: 'https://github.com/demo/repo/pull/502',
        closingIssueReferenceUrls: [issue.url],
      });
      const result = run([issue, pullRequest]);
      const projected = result.prs.items.find((item) => item.url === issue.url);
      expect(projected?.relatedOpenPullRequestUrls).toEqual([]);
    });

    it('collects the linkage from a pull request that no tab shows', () => {
      const issue = awaitingOwnerIssue();
      const pullRequest = makeIssue({
        status: 'In Tmux by human',
        assignees: ['another-person'],
        isPr: true,
        url: 'https://github.com/demo/repo/pull/503',
        closingIssueReferenceUrls: [issue.url],
      });
      const result = run([issue, pullRequest]);
      const projected = result.prs.items.find((item) => item.url === issue.url);
      expect(projected?.relatedOpenPullRequestUrls).toEqual([
        'https://github.com/demo/repo/pull/503',
      ]);
    });

    it('leaves the list empty when no open pull request closes the issue', () => {
      const issue = awaitingOwnerIssue();
      const unrelatedPullRequest = makeIssue({
        isPr: true,
        url: 'https://github.com/demo/repo/pull/504',
        closingIssueReferenceUrls: ['https://github.com/demo/repo/issues/999'],
      });
      const result = run([issue, unrelatedPullRequest]);
      const projected = result.prs.items.find((item) => item.url === issue.url);
      expect(projected?.relatedOpenPullRequestUrls).toEqual([]);
    });

    it.each([
      {
        name: 'adds a warmed pull request when no pull request is derived',
        build: () => {
          const issue = awaitingOwnerIssue();
          return {
            issues: [issue],
            taskUrl: issue.url,
            relatedOpenPullRequestUrlsByIssueUrl: {
              [issue.url]: ['https://github.com/demo/repo/pull/505'],
            },
            expected: ['https://github.com/demo/repo/pull/505'],
          };
        },
      },
      {
        name: 'keeps a derived pull request only once when it is also warmed',
        build: () => {
          const issue = awaitingOwnerIssue();
          const pullRequest = makeIssue({
            isPr: true,
            url: 'https://github.com/demo/repo/pull/506',
            closingIssueReferenceUrls: [issue.url],
          });
          return {
            issues: [issue, pullRequest],
            taskUrl: issue.url,
            relatedOpenPullRequestUrlsByIssueUrl: {
              [issue.url]: [pullRequest.url],
            },
            expected: [pullRequest.url],
          };
        },
      },
      {
        name: 'ignores a warmed pull request for a task outside the issue set',
        build: () => {
          const issue = awaitingOwnerIssue();
          return {
            issues: [issue],
            taskUrl: 'https://github.com/demo/repo/issues/999',
            relatedOpenPullRequestUrlsByIssueUrl: {
              'https://github.com/demo/repo/issues/999': [
                'https://github.com/demo/repo/pull/507',
              ],
            },
            expected: [],
          };
        },
      },
    ])('$name', ({ build }) => {
      const input = build();
      const result = usecase.run({
        project: projectWithStory,
        issues: input.issues,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        generatedAt,
        workflowBlockerStoryName: 'regular / WORKFLOW BLOCKER',
        urlOfStoryView: null,
        now: NOW,
        relatedOpenPullRequestUrlsByIssueUrl:
          input.relatedOpenPullRequestUrlsByIssueUrl,
      });
      const projected = result.prs.items.find(
        (item) => item.url === input.taskUrl,
      );
      expect(projected?.relatedOpenPullRequestUrls ?? []).toEqual(
        input.expected,
      );
    });
  });

  describe('project without a story field', () => {
    const projectNoStory = baseProject(null);

    it('degrades story order and colors gracefully', () => {
      const result = run([makeIssue({ story: 'no story' })], projectNoStory);
      expect(result.prs.storyOrder).toEqual([]);
      expect(result.prs.storyColors).toEqual({});
    });
  });

  describe('stories tab', () => {
    it('includes one entry per story option including GRAY', () => {
      const result = run([]);
      expect(result.stories.stories).toHaveLength(3);
      expect(result.stories.stories.map((s) => s.storyName)).toEqual([
        'regular / NO STORY; SET STORY FIELD',
        'Story Alpha',
        'Story Beta',
      ]);
    });

    it('includes story options whose color is GRAY', () => {
      const result = run([]);
      const names = result.stories.stories.map((s) => s.storyName);
      expect(names).toContain('regular / NO STORY; SET STORY FIELD');
    });

    it('counts open items per story from all open issues on the board', () => {
      const result = run([
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          isClosed: false,
        }),
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          isClosed: false,
        }),
        makeIssue({
          story: 'Story Beta',
          storyOptionId: 's3',
          isClosed: false,
        }),
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          isClosed: true,
        }),
      ]);
      const alpha = result.stories.stories.find(
        (s) => s.storyName === 'Story Alpha',
      );
      const beta = result.stories.stories.find(
        (s) => s.storyName === 'Story Beta',
      );
      expect(alpha?.openItemCount).toBe(2);
      expect(beta?.openItemCount).toBe(1);
    });

    it('counts open items regardless of assignee or actionability', () => {
      const result = run([
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          assignees: ['other-person'],
          isClosed: false,
        }),
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          nextActionDate: new Date('2026-07-01T00:00:00.000Z'),
          isClosed: false,
        }),
      ]);
      const alpha = result.stories.stories.find(
        (s) => s.storyName === 'Story Alpha',
      );
      expect(alpha?.openItemCount).toBe(2);
    });

    it('exposes the storyOptionId from the project field option', () => {
      const result = run([]);
      const alpha = result.stories.stories.find(
        (s) => s.storyName === 'Story Alpha',
      );
      expect(alpha?.storyOptionId).toBe('s2');
    });

    it('provides the nameWithOwner of the first issue as defaultNameWithOwner', () => {
      const result = run([makeIssue({ nameWithOwner: 'demo/repo' })]);
      expect(result.stories.defaultNameWithOwner).toBe('demo/repo');
    });

    it('sets defaultNameWithOwner to null when no issues are present', () => {
      const result = run([]);
      expect(result.stories.defaultNameWithOwner).toBeNull();
    });

    it('uses defaultTaskNameWithOwner from input when provided, ignoring issue heuristic', () => {
      const result = usecase.run({
        project: projectWithStory,
        issues: [makeIssue({ nameWithOwner: 'demo/repo' })],
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        generatedAt,
        workflowBlockerStoryName: null,
        urlOfStoryView: null,
        now: NOW,
        defaultTaskNameWithOwner: 'config/repo',
      });
      expect(result.stories.defaultNameWithOwner).toBe('config/repo');
    });

    it('falls back to issue heuristic when defaultTaskNameWithOwner is null', () => {
      const result = usecase.run({
        project: projectWithStory,
        issues: [makeIssue({ nameWithOwner: 'demo/repo' })],
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        generatedAt,
        workflowBlockerStoryName: null,
        urlOfStoryView: null,
        now: NOW,
        defaultTaskNameWithOwner: null,
      });
      expect(result.stories.defaultNameWithOwner).toBe('demo/repo');
    });

    it('preserves the storyOrder in the stories tab', () => {
      const result = run([]);
      expect(result.stories.storyOrder).toEqual([
        'regular / NO STORY; SET STORY FIELD',
        'Story Alpha',
        'Story Beta',
      ]);
    });

    it('produces an empty stories list when the project has no story field', () => {
      const result = run([], baseProject(null));
      expect(result.stories.stories).toEqual([]);
    });

    it('sets storyViewUrl to null for every entry when urlOfStoryView is null', () => {
      const result = run([], projectWithStory, null, null);
      for (const entry of result.stories.stories) {
        expect(entry.storyViewUrl).toBeNull();
      }
    });

    it('computes storyViewUrl with sliceBy query param for each entry when urlOfStoryView is provided', () => {
      const result = run(
        [],
        projectWithStory,
        null,
        'https://github.com/orgs/demo/projects/1/views/1',
      );
      const alpha = result.stories.stories.find(
        (s) => s.storyName === 'Story Alpha',
      );
      const beta = result.stories.stories.find(
        (s) => s.storyName === 'Story Beta',
      );
      expect(alpha?.storyViewUrl).toBe(
        'https://github.com/orgs/demo/projects/1/views/1?sliceBy%5Bvalue%5D=Story%20Alpha',
      );
      expect(beta?.storyViewUrl).toBe(
        'https://github.com/orgs/demo/projects/1/views/1?sliceBy%5Bvalue%5D=Story%20Beta',
      );
    });

    it('encodes special characters in the story name when building storyViewUrl', () => {
      const specialStoryOptions: FieldOption[] = [
        storyOption('sp1', 'Story #1 & More', 'BLUE'),
      ];
      const specialProject = baseProject({
        name: 'story',
        fieldId: 'story-field',
        databaseId: 2,
        stories: specialStoryOptions,
        workflowManagementStory: { id: 'wm', name: 'workflow management' },
      });
      const result = run(
        [],
        specialProject,
        null,
        'https://github.com/orgs/demo/projects/1/views/1',
      );
      const entry = result.stories.stories[0];
      expect(entry.storyViewUrl).toBe(
        'https://github.com/orgs/demo/projects/1/views/1?sliceBy%5Bvalue%5D=Story%20%231%20%26%20More',
      );
    });

    it('populates items with all open and closed issues belonging to each story', () => {
      const result = run([
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          isClosed: false,
        }),
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          isClosed: false,
        }),
        makeIssue({
          story: 'Story Beta',
          storyOptionId: 's3',
          isClosed: false,
        }),
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          isClosed: true,
        }),
      ]);
      const alpha = result.stories.stories.find(
        (s) => s.storyName === 'Story Alpha',
      );
      const beta = result.stories.stories.find(
        (s) => s.storyName === 'Story Beta',
      );
      expect(alpha?.items).toHaveLength(3);
      expect(beta?.items).toHaveLength(1);
    });

    it('includes a closed issue with a storyOptionId in story items while leaving openItemCount unaffected', () => {
      const result = run([
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          isClosed: true,
          number: 42,
          url: 'https://github.com/demo/repo/issues/42',
        }),
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          isClosed: false,
        }),
      ]);
      const alpha = result.stories.stories.find(
        (s) => s.storyName === 'Story Alpha',
      );
      expect(alpha?.items.map((item) => item.number)).toContain(42);
      expect(alpha?.items).toHaveLength(2);
      expect(alpha?.openItemCount).toBe(1);
    });

    it('includes issues in story items regardless of assignee or actionability', () => {
      const result = run([
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          assignees: ['other-person'],
          isClosed: false,
        }),
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          nextActionDate: new Date('2026-07-01T00:00:00.000Z'),
          isClosed: false,
        }),
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          dependedIssueUrls: ['https://github.com/demo/repo/issues/99'],
          isClosed: false,
        }),
      ]);
      const alpha = result.stories.stories.find(
        (s) => s.storyName === 'Story Alpha',
      );
      expect(alpha?.items).toHaveLength(3);
    });

    it('story items carry agent, nextActionDate, nextActionHour and dependedIssueUrls', () => {
      const result = run([
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          isClosed: false,
          agent: 'developer',
          nextActionDate: new Date('2026-07-10T00:00:00.000Z'),
          nextActionHour: 9,
          dependedIssueUrls: [
            'https://github.com/demo/repo/issues/10',
            'https://github.com/demo/repo/issues/11',
          ],
        }),
      ]);
      const alpha = result.stories.stories.find(
        (s) => s.storyName === 'Story Alpha',
      );
      const item = alpha?.items[0];
      expect(item?.agent).toBe('developer');
      expect(item?.nextActionDate).toBe('2026-07-10T00:00:00.000Z');
      expect(item?.nextActionHour).toBe(9);
      expect(item?.dependedIssueUrls).toEqual([
        'https://github.com/demo/repo/issues/10',
        'https://github.com/demo/repo/issues/11',
      ]);
    });

    it('produces an empty items array for a story with no open issues', () => {
      const result = run([]);
      for (const entry of result.stories.stories) {
        expect(entry.items).toEqual([]);
      }
    });

    it('exposes statusOptions unconditionally, via the same no-exclusion call as the queued tab', () => {
      const result = run([]);
      expect(result.stories.statusOptions.map((o) => o.name)).toEqual([
        'Awaiting Workspace',
        'Preparation',
        'Failed Preparation',
        'Awaiting Owner',
        'Todo by human',
        'In Tmux by human',
        'Done',
        'Icebox',
      ]);
    });
  });

  describe('agent field propagation', () => {
    it('copies the agent value from the issue into the list item', () => {
      const result = run([
        makeIssue({ status: 'Awaiting Owner', agent: 'developer' }),
      ]);
      expect(result.prs.items[0].agent).toBe('developer');
    });

    it('preserves null when the issue has no agent set', () => {
      const result = run([
        makeIssue({ status: 'Awaiting Owner', agent: null }),
      ]);
      expect(result.prs.items[0].agent).toBeNull();
    });

    it('copies the agent into every tab that shows the issue', () => {
      const result = run([
        makeIssue({ status: 'Awaiting Owner', agent: 'chore' }),
      ]);
      expect(result.prs.items[0].agent).toBe('chore');
    });
  });

  describe('agentOptionId propagation', () => {
    it('copies the agentOptionId value from the issue into the list item', () => {
      const overrides = {
        status: 'Awaiting Owner',
        agent: 'developer',
        agentOptionId: 'AGENT_OPTION_ID_X',
      };
      const result = run([makeIssue(overrides)]);
      expect(result.prs.items[0]).toHaveProperty(
        'agentOptionId',
        'AGENT_OPTION_ID_X',
      );
    });

    it('defaults the list item agentOptionId to null when the issue has no agentOptionId', () => {
      const result = run([
        makeIssue({ status: 'Awaiting Owner', agent: 'developer' }),
      ]);
      expect(result.prs.items[0]).toHaveProperty('agentOptionId', null);
    });
  });

  describe('queued tab', () => {
    it('includes Awaiting Workspace issues', () => {
      const result = run([
        makeIssue({
          status: 'Awaiting Workspace',
          assignees: [ASSIGNEE],
        }),
      ]);
      expect(result.queued.items).toHaveLength(1);
    });

    it('keeps an Awaiting Workspace issue with a matching status label in queued', () => {
      const result = run([
        makeIssue({
          status: 'Awaiting Workspace',
          labels: ['status:awaiting-workspace'],
        }),
      ]);

      expect(result.queued.items).toHaveLength(1);
      expect(result['todo-by-human'].items).toHaveLength(0);
    });

    it('places an Awaiting Workspace issue with a Todo by human status label in todo-by-human, not queued', () => {
      const result = run([
        makeIssue({
          status: 'Awaiting Workspace',
          labels: ['status:todo-by-human'],
        }),
      ]);

      expect(result['todo-by-human'].items).toHaveLength(1);
      expect(result.queued.items).toHaveLength(0);
    });

    it('includes Preparation issues', () => {
      const result = run([
        makeIssue({ status: 'Preparation', assignees: [ASSIGNEE] }),
      ]);
      expect(result.queued.items).toHaveLength(1);
    });

    it('excludes Awaiting Owner issues', () => {
      const result = run([
        makeIssue({ status: 'Awaiting Owner', assignees: ['other-person'] }),
      ]);
      expect(result.queued.items).toHaveLength(0);
    });

    it('excludes issues with statuses other than Awaiting Workspace and Preparation', () => {
      const result = run([
        makeIssue({ status: 'Todo by human' }),
        makeIssue({ status: 'In Tmux by human' }),
        makeIssue({ status: 'Awaiting Owner' }),
        makeIssue({ status: 'Done' }),
        makeIssue({ status: 'Failed Preparation' }),
      ]);
      expect(result.queued.items).toHaveLength(0);
    });

    it('excludes closed issues', () => {
      const result = run([
        makeIssue({ status: 'Awaiting Workspace', isClosed: true }),
        makeIssue({ status: 'Preparation', isClosed: true }),
      ]);
      expect(result.queued.items).toHaveLength(0);
    });

    it('excludes issues with dependedIssueUrls', () => {
      const result = run([
        makeIssue({
          status: 'Awaiting Workspace',
          dependedIssueUrls: ['https://github.com/demo/repo/issues/99'],
        }),
        makeIssue({
          status: 'Preparation',
          dependedIssueUrls: ['https://github.com/demo/repo/issues/100'],
        }),
      ]);
      expect(result.queued.items).toHaveLength(0);
    });

    it('includes only issues assigned to the assignee login', () => {
      const assigneeIssue = makeIssue({
        status: 'Awaiting Workspace',
        assignees: [ASSIGNEE],
      });
      const otherPersonIssue = makeIssue({
        status: 'Preparation',
        assignees: ['other-person'],
      });
      const unassignedIssue = makeIssue({
        status: 'Awaiting Workspace',
        assignees: [],
      });
      const result = run([assigneeIssue, otherPersonIssue, unassignedIssue]);
      expect(result.queued.items).toHaveLength(1);
      expect(result.queued.items[0].url).toBe(assigneeIssue.url);
    });

    it('propagates agentOptions from project.agent field', () => {
      const agentOptions: FieldOption[] = [
        storyOption('ag1', 'developer', 'GRAY'),
        storyOption('ag2', 'chore', 'GRAY'),
      ];
      const projectWithAgent: Project = {
        ...baseProject(projectWithStory.story),
        agent: { name: 'Agent', fieldId: 'agent-field', options: agentOptions },
      };
      const result = run([], projectWithAgent);
      expect(result.queued.agentOptions).toEqual(
        agentOptions.map((o) => ({ id: o.id, name: o.name, color: o.color })),
      );
    });

    it('propagates agentOptions from project.agent field to the stories tab', () => {
      const agentOptions: FieldOption[] = [
        storyOption('ag1', 'developer', 'GRAY'),
        storyOption('ag2', 'chore', 'GRAY'),
      ];
      const projectWithAgent: Project = {
        ...baseProject(projectWithStory.story),
        agent: { name: 'Agent', fieldId: 'agent-field', options: agentOptions },
      };
      const result = run([], projectWithAgent);
      expect(result.stories.agentOptions).toEqual(
        agentOptions.map((o) => ({ id: o.id, name: o.name, color: o.color })),
      );
    });

    it('provides empty agentOptions when project.agent is null', () => {
      const result = run([]);
      expect(result.queued.agentOptions).toEqual([]);
    });

    it('propagates storyOptions from project.story field to queued tab', () => {
      const result = run([]);
      expect(result.queued.storyOptions).toEqual(
        STORY_OPTIONS.map((o) => ({ id: o.id, name: o.name, color: o.color })),
      );
    });

    it('provides empty storyOptions for queued tab when project.story is null', () => {
      const result = run([], baseProject(null));
      expect(result.queued.storyOptions).toEqual([]);
    });

    it('excludes Awaiting Workspace issues with a future next action date', () => {
      const now = new Date('2026-06-14T10:00:00Z');
      const result = run(
        [
          makeIssue({
            status: 'Awaiting Workspace',
            nextActionDate: new Date('2026-06-15T00:00:00Z'),
          }),
        ],
        undefined,
        undefined,
        undefined,
        now,
      );
      expect(result.queued.items).toHaveLength(0);
    });

    it('excludes Preparation issues with a future next action date', () => {
      const now = new Date('2026-06-14T10:00:00Z');
      const result = run(
        [
          makeIssue({
            status: 'Preparation',
            nextActionDate: new Date('2026-06-15T00:00:00Z'),
          }),
        ],
        undefined,
        undefined,
        undefined,
        now,
      );
      expect(result.queued.items).toHaveLength(0);
    });

    it('excludes issues with an unreached next action hour', () => {
      const now = new Date('2026-06-14T10:00:00Z');
      const result = run(
        [makeIssue({ status: 'Awaiting Workspace', nextActionHour: 15 })],
        undefined,
        undefined,
        undefined,
        now,
      );
      expect(result.queued.items).toHaveLength(0);
    });

    it('includes issues with a next action date set to today (trigger no longer pending)', () => {
      const now = new Date('2026-06-14T10:00:00Z');
      const result = run(
        [
          makeIssue({
            status: 'Awaiting Workspace',
            nextActionDate: new Date('2026-06-14T00:00:00Z'),
          }),
        ],
        undefined,
        undefined,
        undefined,
        now,
      );
      expect(result.queued.items).toHaveLength(1);
    });

    it('includes issues with a next action hour already reached', () => {
      const now = new Date('2026-06-14T10:00:00Z');
      const result = run(
        [makeIssue({ status: 'Awaiting Workspace', nextActionHour: 5 })],
        undefined,
        undefined,
        undefined,
        now,
      );
      expect(result.queued.items).toHaveLength(1);
    });
  });

  describe('prs agentOptions', () => {
    it('propagates agentOptions from project.agent field to prs tab', () => {
      const agentOptions: FieldOption[] = [
        storyOption('ag1', 'developer', 'GRAY'),
        storyOption('ag2', 'pr-reviewer', 'GRAY'),
      ];
      const projectWithAgent: Project = {
        ...baseProject(projectWithStory.story),
        agent: { name: 'Agent', fieldId: 'agent-field', options: agentOptions },
      };
      const result = run([], projectWithAgent);
      expect(result.prs.agentOptions).toEqual(
        agentOptions.map((o) => ({ id: o.id, name: o.name, color: o.color })),
      );
    });

    it('provides empty agentOptions for prs tab when project.agent is null', () => {
      const result = run([]);
      expect(result.prs.agentOptions).toEqual([]);
    });
  });

  describe('prs storyOptions', () => {
    it('propagates storyOptions from project.story field to prs tab', () => {
      const result = run([]);
      expect(result.prs.storyOptions).toEqual(
        STORY_OPTIONS.map((o) => ({ id: o.id, name: o.name, color: o.color })),
      );
    });

    it('provides empty storyOptions for prs tab when project.story is null', () => {
      const result = run([], baseProject(null));
      expect(result.prs.storyOptions).toEqual([]);
    });
  });

  describe('workflow-blocker storyOptions', () => {
    it('propagates storyOptions from project.story field to workflow-blocker tab', () => {
      const result = run([]);
      expect(result['workflow-blocker'].storyOptions).toEqual(
        STORY_OPTIONS.map((o) => ({ id: o.id, name: o.name, color: o.color })),
      );
    });

    it('provides empty storyOptions for workflow-blocker tab when project.story is null', () => {
      const result = run([], baseProject(null));
      expect(result['workflow-blocker'].storyOptions).toEqual([]);
    });
  });

  describe('failed-preparation storyOptions', () => {
    it('propagates storyOptions from project.story field to failed-preparation tab', () => {
      const result = run([]);
      expect(result['failed-preparation'].storyOptions).toEqual(
        STORY_OPTIONS.map((o) => ({ id: o.id, name: o.name, color: o.color })),
      );
    });

    it('provides empty storyOptions for failed-preparation tab when project.story is null', () => {
      const result = run([], baseProject(null));
      expect(result['failed-preparation'].storyOptions).toEqual([]);
    });
  });

  describe('todo-by-human storyOptions', () => {
    it('propagates storyOptions from project.story field to todo-by-human tab', () => {
      const result = run([]);
      expect(result['todo-by-human'].storyOptions).toEqual(
        STORY_OPTIONS.map((o) => ({ id: o.id, name: o.name, color: o.color })),
      );
    });

    it('provides empty storyOptions for todo-by-human tab when project.story is null', () => {
      const result = run([], baseProject(null));
      expect(result['todo-by-human'].storyOptions).toEqual([]);
    });
  });

  describe('story option id keying', () => {
    const projectWithDuplicateStoryNames: Project = baseProject({
      name: 'story',
      fieldId: 'story-field',
      databaseId: 2,
      stories: [
        storyOption('s1', 'Story Alpha', 'BLUE'),
        storyOption('dup-first', 'Duplicate Story', 'YELLOW'),
        storyOption('dup-second', 'Duplicate Story', 'RED'),
      ],
      workflowManagementStory: { id: 'wm', name: 'workflow management' },
    });

    const summarizeStoryEntries = (lists: ReturnType<typeof run>) =>
      lists.stories.stories.map((entry) => ({
        storyOptionId: entry.storyOptionId,
        storyName: entry.storyName,
        openItemCount: entry.openItemCount,
        itemUrls: entry.items.map((item) => item.url),
      }));

    const tabsWithStoryColors = [
      'workflow-blocker',
      'prs',
      'failed-preparation',
      'todo-by-human',
      'queued',
      'stories',
    ] as const;

    it('counts open issues and lists all issues of uniquely named stories under their own story entry', () => {
      const result = run([
        makeIssue({ story: 'Story Alpha', storyOptionId: 's2' }),
        makeIssue({ story: 'Story Alpha', storyOptionId: 's2' }),
        makeIssue({ story: 'Story Beta', storyOptionId: 's3' }),
        makeIssue({
          story: 'Story Alpha',
          storyOptionId: 's2',
          isClosed: true,
        }),
      ]);
      expect(summarizeStoryEntries(result)).toEqual([
        {
          storyOptionId: 's1',
          storyName: 'regular / NO STORY; SET STORY FIELD',
          openItemCount: 0,
          itemUrls: [],
        },
        {
          storyOptionId: 's2',
          storyName: 'Story Alpha',
          openItemCount: 2,
          itemUrls: [
            'https://github.com/demo/repo/issues/1',
            'https://github.com/demo/repo/issues/2',
            'https://github.com/demo/repo/issues/4',
          ],
        },
        {
          storyOptionId: 's3',
          storyName: 'Story Beta',
          openItemCount: 1,
          itemUrls: ['https://github.com/demo/repo/issues/3'],
        },
      ]);
    });

    it('counts and lists open issues of two same-named stories under the story entry of the option each issue references', () => {
      const result = run(
        [
          makeIssue({ story: 'Duplicate Story', storyOptionId: 'dup-first' }),
          makeIssue({ story: 'Duplicate Story', storyOptionId: 'dup-first' }),
          makeIssue({ story: 'Duplicate Story', storyOptionId: 'dup-second' }),
        ],
        projectWithDuplicateStoryNames,
      );
      expect(summarizeStoryEntries(result)).toEqual([
        {
          storyOptionId: 's1',
          storyName: 'Story Alpha',
          openItemCount: 0,
          itemUrls: [],
        },
        {
          storyOptionId: 'dup-first',
          storyName: 'Duplicate Story',
          openItemCount: 2,
          itemUrls: [
            'https://github.com/demo/repo/issues/1',
            'https://github.com/demo/repo/issues/2',
          ],
        },
        {
          storyOptionId: 'dup-second',
          storyName: 'Duplicate Story',
          openItemCount: 1,
          itemUrls: ['https://github.com/demo/repo/issues/3'],
        },
      ]);
    });

    it.each([
      { storyOptionIdDescription: 'null', storyOptionId: null },
      { storyOptionIdDescription: 'undefined', storyOptionId: undefined },
    ])(
      'leaves an open issue whose story option id is $storyOptionIdDescription out of the story entry matching its story name',
      ({ storyOptionId }) => {
        const result = run([
          makeIssue({ story: 'Story Alpha', storyOptionId: 's2' }),
          makeIssue({ story: 'Story Alpha', storyOptionId }),
        ]);
        const alpha = summarizeStoryEntries(result).find(
          (entry) => entry.storyOptionId === 's2',
        );
        expect(alpha).toEqual({
          storyOptionId: 's2',
          storyName: 'Story Alpha',
          openItemCount: 1,
          itemUrls: ['https://github.com/demo/repo/issues/1'],
        });
      },
    );

    it.each(tabsWithStoryColors)(
      'emits one story color per uniquely named story option in option order on the %s tab',
      (tabName) => {
        const storyColors = run([])[tabName].storyColors;
        expect(Object.values(storyColors)).toEqual([
          { color: 'GRAY' },
          { color: 'GRAY' },
          { color: 'BLUE' },
          { color: 'BLUE' },
          { color: 'GREEN' },
          { color: 'GREEN' },
        ]);
      },
    );

    it.each(tabsWithStoryColors)(
      'keys story colors by story option id so two same-named options keep their own colors on the %s tab',
      (tabName) => {
        const storyColors = run([], projectWithDuplicateStoryNames)[tabName]
          .storyColors;
        expect(storyColors).toEqual({
          s1: { color: 'BLUE' },
          'Story Alpha': { color: 'BLUE' },
          'dup-first': { color: 'YELLOW' },
          'dup-second': { color: 'RED' },
          'Duplicate Story': { color: 'RED' },
        });
      },
    );
  });

  describe('stories tab issue open state', () => {
    const isClosedOf = (item: object): unknown => Reflect.get(item, 'isClosed');

    it('flags each stories item with whether its issue is closed and counts only the open one', () => {
      const result = run([
        makeIssue({
          number: 101,
          story: 'Story Alpha',
          storyOptionId: 's2',
          status: 'Todo by human',
          isClosed: false,
        }),
        makeIssue({
          number: 102,
          story: 'Story Alpha',
          storyOptionId: 's2',
          status: 'Todo by human',
          isClosed: true,
        }),
      ]);
      const alpha = result.stories.stories.find(
        (s) => s.storyName === 'Story Alpha',
      );
      expect(
        alpha?.items.map((item) => ({
          number: item.number,
          isClosed: isClosedOf(item),
        })),
      ).toEqual([
        { number: 101, isClosed: false },
        { number: 102, isClosed: true },
      ]);
      expect(alpha?.openItemCount).toBe(1);
    });
  });
});

describe('GenerateConsoleListsUseCase without a visible assignee restriction', () => {
  const usecase = new GenerateConsoleListsUseCase();
  const generatedAt = '2026-06-14T07:22:33Z';
  const NOW = new Date('2026-06-14T10:00:00Z');
  const OTHER_LOGIN = 'other-login';

  beforeEach(() => {
    issueCounter = 0;
  });

  const runWithoutRestriction = (issues: Issue[]) =>
    usecase.run({
      project: projectWithStory,
      issues,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      generatedAt,
      workflowBlockerStoryName: 'regular / WORKFLOW BLOCKER',
      urlOfStoryView: null,
      now: NOW,
    });

  it('lists workflow-blocker items assigned only to another login', () => {
    const otherAssigned = makeIssue({
      story: 'regular / WORKFLOW BLOCKER',
      assignees: [OTHER_LOGIN],
    });
    const result = runWithoutRestriction([otherAssigned]);
    expect(result['workflow-blocker'].items.map((i) => i.url)).toEqual([
      otherAssigned.url,
    ]);
  });

  it('lists story items and counts open items assigned only to another login', () => {
    const openOther = makeIssue({
      storyOptionId: 's2',
      assignees: [OTHER_LOGIN],
    });
    const closedOther = makeIssue({
      storyOptionId: 's2',
      assignees: [OTHER_LOGIN],
      isClosed: true,
    });
    const result = runWithoutRestriction([openOther, closedOther]);
    const storyAlpha = result.stories.stories.find(
      (story) => story.storyOptionId === 's2',
    );
    expect(storyAlpha?.items.map((i) => i.url)).toEqual([
      openOther.url,
      closedOther.url,
    ]);
    expect(storyAlpha?.openItemCount).toBe(1);
  });

  it('keeps the prs tab limited to the assignee login', () => {
    const result = runWithoutRestriction([
      makeIssue({ status: 'Awaiting Owner', assignees: [OTHER_LOGIN] }),
    ]);
    expect(result.prs.items).toHaveLength(0);
  });
});

describe('GenerateConsoleListsUseCase visibleAssigneeLogins restriction', () => {
  const usecase = new GenerateConsoleListsUseCase();
  const generatedAt = '2026-06-14T07:22:33Z';
  const NOW = new Date('2026-06-14T10:00:00Z');
  const OTHER_LOGIN = 'other-login';
  const WORKFLOW_BLOCKER_STORY = 'regular / WORKFLOW BLOCKER';
  const STORY_ALPHA_OPTION_ID = 's2';

  type TabCase = {
    tab: string;
    fixture: Partial<Issue>;
    items: (result: ReturnType<GenerateConsoleListsUseCase['run']>) => {
      url: string;
    }[];
  };

  const tabCases: TabCase[] = [
    {
      tab: 'workflow-blocker',
      fixture: { story: WORKFLOW_BLOCKER_STORY },
      items: (result) => result['workflow-blocker'].items,
    },
    {
      tab: 'prs',
      fixture: { status: 'Awaiting Owner' },
      items: (result) => result.prs.items,
    },
    {
      tab: 'failed-preparation',
      fixture: { status: 'Failed Preparation' },
      items: (result) => result['failed-preparation'].items,
    },
    {
      tab: 'todo-by-human',
      fixture: { status: 'Todo by human' },
      items: (result) => result['todo-by-human'].items,
    },
    {
      tab: 'queued',
      fixture: { status: 'Awaiting Workspace' },
      items: (result) => result.queued.items,
    },
    {
      tab: 'stories',
      fixture: { storyOptionId: STORY_ALPHA_OPTION_ID },
      items: (result) =>
        result.stories.stories.find(
          (story) => story.storyOptionId === STORY_ALPHA_OPTION_ID,
        )?.items ?? [],
    },
  ];

  beforeEach(() => {
    issueCounter = 0;
  });

  const run = (
    issues: Issue[],
    visibleAssigneeLogins?: string[] | null,
  ): ReturnType<GenerateConsoleListsUseCase['run']> =>
    usecase.run({
      project: projectWithStory,
      issues,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      generatedAt,
      workflowBlockerStoryName: WORKFLOW_BLOCKER_STORY,
      urlOfStoryView: null,
      now: NOW,
      visibleAssigneeLogins,
    });

  it('keeps only items whose assignees include a visible login on every tab', () => {
    const cases = tabCases.map((tabCase) => {
      const visible = makeIssue({
        ...tabCase.fixture,
        assignees: [ASSIGNEE],
      });
      const shared = makeIssue({
        ...tabCase.fixture,
        assignees: [OTHER_LOGIN, ASSIGNEE],
      });
      const other = makeIssue({
        ...tabCase.fixture,
        assignees: [OTHER_LOGIN],
      });
      const unassigned = makeIssue({ ...tabCase.fixture, assignees: [] });
      const result = run([visible, shared, other, unassigned], [ASSIGNEE]);
      return {
        tab: tabCase.tab,
        urls: tabCase.items(result).map((item) => item.url),
        expected: [visible.url, shared.url].sort(),
      };
    });
    for (const { tab, urls, expected } of cases) {
      expect({ tab, urls: [...urls].sort() }).toEqual({ tab, urls: expected });
    }
  });

  it('counts only visible open items in each story and lists visible closed items', () => {
    const openVisible = makeIssue({
      storyOptionId: STORY_ALPHA_OPTION_ID,
      assignees: [ASSIGNEE],
    });
    const openShared = makeIssue({
      storyOptionId: STORY_ALPHA_OPTION_ID,
      assignees: [OTHER_LOGIN, ASSIGNEE],
    });
    const openOther = makeIssue({
      storyOptionId: STORY_ALPHA_OPTION_ID,
      assignees: [OTHER_LOGIN],
    });
    const closedVisible = makeIssue({
      storyOptionId: STORY_ALPHA_OPTION_ID,
      assignees: [ASSIGNEE],
      isClosed: true,
    });
    const closedOther = makeIssue({
      storyOptionId: STORY_ALPHA_OPTION_ID,
      assignees: [OTHER_LOGIN],
      isClosed: true,
    });
    const result = run(
      [openVisible, openShared, openOther, closedVisible, closedOther],
      [ASSIGNEE],
    );
    const storyAlpha = result.stories.stories.find(
      (story) => story.storyOptionId === STORY_ALPHA_OPTION_ID,
    );
    expect(storyAlpha?.items.map((item) => item.url).sort()).toEqual(
      [openVisible.url, openShared.url, closedVisible.url].sort(),
    );
    expect(storyAlpha?.openItemCount).toBe(2);
    expect(
      storyAlpha?.items.find((item) => item.url === closedVisible.url)
        ?.isClosed,
    ).toBe(true);
  });

  it('keeps an item visible when any one of several listed logins is an assignee', () => {
    const assignedToSecondLogin = makeIssue({
      storyOptionId: STORY_ALPHA_OPTION_ID,
      assignees: [OTHER_LOGIN],
    });
    const result = run([assignedToSecondLogin], [ASSIGNEE, OTHER_LOGIN]);
    const storyAlpha = result.stories.stories.find(
      (story) => story.storyOptionId === STORY_ALPHA_OPTION_ID,
    );
    expect(storyAlpha?.items.map((item) => item.url)).toEqual([
      assignedToSecondLogin.url,
    ]);
    expect(storyAlpha?.openItemCount).toBe(1);
  });

  it('applies no restriction when visibleAssigneeLogins is null or an empty list', () => {
    const issues = [
      makeIssue({ story: WORKFLOW_BLOCKER_STORY, assignees: [OTHER_LOGIN] }),
      makeIssue({ storyOptionId: STORY_ALPHA_OPTION_ID, assignees: [] }),
    ];
    const baseline = run(issues);
    const restrictions: (string[] | null)[] = [null, []];
    for (const restriction of restrictions) {
      expect({
        restriction,
        result: run(issues, restriction),
      }).toEqual({ restriction, result: baseline });
    }
  });
});
