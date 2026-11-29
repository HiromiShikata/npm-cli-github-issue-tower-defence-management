import type { Issue } from '../../entities/Issue';
import type { FieldOption, Project } from '../../entities/Project';
import { GenerateInTmuxByHumanDataUseCase } from './GenerateInTmuxByHumanDataUseCase';

const ASSIGNEE = 'owner-login';
const CONSOLE_BASE_URL = 'https://console.example.test';
const CONSOLE_TOKEN = 'test-token-value';
const NOW = new Date('2026-06-25T12:00:00.000Z');

const storyOption = (
  id: string,
  name: string,
  color: FieldOption['color'],
): FieldOption => ({ id, name, color, description: '' });

const STORY_OPTIONS: FieldOption[] = [
  storyOption('s1', 'Story Alpha', 'BLUE'),
  storyOption('s2', 'Story Beta', 'GREEN'),
];

const STATUS_OPTIONS: FieldOption[] = [
  storyOption('st-aws', 'Awaiting Workspace', 'ORANGE'),
  storyOption('st-tmux', 'In Tmux by human', 'RED'),
  storyOption('st-done', 'Done', 'PURPLE'),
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

const projectWithoutStory: Project = baseProject(null);

let issueCounter = 0;
const makeIssue = (overrides: Partial<Issue>): Issue => {
  issueCounter += 1;
  return {
    nameWithOwner: 'demo/repo',
    number: issueCounter,
    title: `Issue ${issueCounter}`,
    state: 'OPEN',
    status: 'In Tmux by human',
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

describe('GenerateInTmuxByHumanDataUseCase', () => {
  const usecase = new GenerateInTmuxByHumanDataUseCase();

  beforeEach(() => {
    issueCounter = 0;
  });

  const run = (
    issues: Issue[],
    overrides: {
      project?: Project;
      consoleBaseUrl?: string | null;
      consoleToken?: string | null;
      newIssueRepo?: string;
    } = {},
  ) =>
    usecase.run({
      project: overrides.project ?? projectWithStory,
      issues,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      org: 'demo-org',
      repo: 'demo-repo',
      newIssueRepo: overrides.newIssueRepo,
      consoleBaseUrl:
        overrides.consoleBaseUrl === undefined
          ? CONSOLE_BASE_URL
          : overrides.consoleBaseUrl,
      consoleToken:
        overrides.consoleToken === undefined
          ? CONSOLE_TOKEN
          : overrides.consoleToken,
      now: NOW,
    });

  describe('item filter', () => {
    it('keeps In Tmux by human open issues assigned to the assignee login', () => {
      const result = run([makeIssue({ story: 'Story Alpha' })]);
      expect(result.v1).toEqual([
        {
          story: 'Story Alpha',
          urls: ['https://github.com/demo/repo/issues/1'],
        },
      ]);
    });

    it('rejects issues whose status is not In Tmux by human', () => {
      const result = run([makeIssue({ status: 'Awaiting Workspace' })]);
      expect(result.v1).toEqual([]);
    });

    it('rejects closed issues', () => {
      const result = run([makeIssue({ isClosed: true })]);
      expect(result.v1).toEqual([]);
    });

    it('rejects issues not assigned to the assignee login', () => {
      const result = run([makeIssue({ assignees: ['other-person'] })]);
      expect(result.v1).toEqual([]);
    });

    it('rejects issues whose next action date is in the future', () => {
      const result = run([
        makeIssue({
          story: 'Story Alpha',
          nextActionDate: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
        }),
      ]);
      expect(result.v1).toEqual([]);
    });

    it('rejects issues whose next action hour is set', () => {
      const result = run([
        makeIssue({ story: 'Story Alpha', nextActionHour: 9 }),
      ]);
      expect(result.v1).toEqual([]);
    });

    it('rejects issues whose next action date is in the past', () => {
      const result = run([
        makeIssue({
          story: 'Story Alpha',
          nextActionDate: new Date(NOW.getTime() - 24 * 60 * 60 * 1000),
        }),
      ]);
      expect(result.v1).toEqual([]);
    });

    it('rejects issues whose depended issue urls are non-empty', () => {
      const result = run([
        makeIssue({
          story: 'Story Alpha',
          dependedIssueUrls: ['https://github.com/demo/repo/issues/42'],
        }),
      ]);
      expect(result.v1).toEqual([]);
    });
  });

  it('keeps held issues out of the interactive list with every populated hold field', () => {
    for (const hold of [
      { dependedIssueUrls: ['https://github.com/demo/repo/issues/9'] },
      { nextActionDate: new Date('2000-01-01T00:00:00Z') },
      { nextActionDate: NOW },
      { nextActionDate: new Date('2030-01-01T00:00:00Z') },
      { nextActionHour: 0 },
    ]) {
      const heldIssue = makeIssue({ story: 'Story Alpha', ...hold });
      const availableIssue = makeIssue({ story: 'Story Alpha' });
      const result = run([heldIssue, availableIssue]);
      expect(result.v1.flatMap((group) => group.urls)).toEqual([
        availableIssue.url,
      ]);
    }
  });

  describe('story grouping and ordering', () => {
    it('orders groups by the project story option display order', () => {
      const result = run([
        makeIssue({ story: 'Story Beta' }),
        makeIssue({ story: 'Story Alpha' }),
      ]);
      expect(result.v2.map((group) => group.story)).toEqual([
        'Story Alpha',
        'Story Beta',
      ]);
    });

    it('places stories not present in the story options at the tail ordered by story string', () => {
      const result = run([
        makeIssue({ story: 'zzz unknown' }),
        makeIssue({ story: 'Story Alpha' }),
        makeIssue({ story: 'aaa unknown' }),
      ]);
      expect(result.v2.map((group) => group.story)).toEqual([
        'Story Alpha',
        'aaa unknown',
        'zzz unknown',
      ]);
    });

    it('maps a null story to the empty string group', () => {
      const result = run([makeIssue({ story: null })]);
      expect(result.v1.map((group) => group.story)).toEqual(['']);
    });

    it('keeps input order of issues within a group', () => {
      const result = run([
        makeIssue({ story: 'Story Alpha' }),
        makeIssue({ story: 'Story Alpha' }),
      ]);
      expect(result.v2[0].urls).toEqual([
        {
          url: 'https://github.com/demo/repo/issues/1',
          title: 'Issue 1',
        },
        {
          url: 'https://github.com/demo/repo/issues/2',
          title: 'Issue 2',
        },
      ]);
    });

    it('uses an empty story order when the project has no story field', () => {
      const result = run([makeIssue({ story: 'whatever' })], {
        project: projectWithoutStory,
      });
      expect(result.v2.map((group) => group.story)).toEqual(['whatever']);
    });
  });

  describe('story grouping by story option id', () => {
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

    it('groups issues of uniquely named stories under their story in story option display order', () => {
      const result = run([
        makeIssue({ story: 'Story Beta', storyOptionId: 's2' }),
        makeIssue({ story: 'Story Alpha', storyOptionId: 's1' }),
        makeIssue({ story: 'Story Alpha', storyOptionId: 's1' }),
      ]);
      expect(result.v1).toEqual([
        {
          story: 'Story Alpha',
          urls: [
            'https://github.com/demo/repo/issues/2',
            'https://github.com/demo/repo/issues/3',
          ],
        },
        {
          story: 'Story Beta',
          urls: ['https://github.com/demo/repo/issues/1'],
        },
      ]);
      expect(result.v4?.groups).toEqual([
        {
          story: 'Story Alpha',
          sessions: [
            {
              name: 'https://github.com/demo/repo/issues/2',
              description: 'Issue 2',
            },
            {
              name: 'https://github.com/demo/repo/issues/3',
              description: 'Issue 3',
            },
          ],
        },
        {
          story: 'Story Beta',
          sessions: [
            {
              name: 'https://github.com/demo/repo/issues/1',
              description: 'Issue 1',
            },
          ],
        },
      ]);
    });

    it('keeps issues of two same-named stories in separate groups, one per story option', () => {
      const result = run(
        [
          makeIssue({ story: 'Duplicate Story', storyOptionId: 'dup-first' }),
          makeIssue({ story: 'Duplicate Story', storyOptionId: 'dup-second' }),
          makeIssue({ story: 'Duplicate Story', storyOptionId: 'dup-first' }),
        ],
        { project: projectWithDuplicateStoryNames },
      );
      expect(result.v1).toHaveLength(2);
      expect(result.v1).toEqual(
        expect.arrayContaining([
          {
            story: 'Duplicate Story',
            urls: [
              'https://github.com/demo/repo/issues/1',
              'https://github.com/demo/repo/issues/3',
            ],
          },
          {
            story: 'Duplicate Story',
            urls: ['https://github.com/demo/repo/issues/2'],
          },
        ]),
      );
    });

    it.each([
      { storyOptionIdDescription: 'null', storyOptionId: null },
      { storyOptionIdDescription: 'undefined', storyOptionId: undefined },
    ])(
      'never merges an issue whose story option id is $storyOptionIdDescription into the group of a story option, including a same-named one',
      ({ storyOptionId }) => {
        const result = run(
          [
            makeIssue({ story: 'Duplicate Story', storyOptionId: 'dup-first' }),
            makeIssue({
              story: 'Duplicate Story',
              storyOptionId: 'dup-second',
            }),
            makeIssue({ story: 'Duplicate Story', storyOptionId }),
            makeIssue({ story: 'Story Alpha', storyOptionId: 's1' }),
            makeIssue({ story: 'Story Alpha', storyOptionId }),
          ],
          { project: projectWithDuplicateStoryNames },
        );
        const urlListsOfGroupsContaining = (issueNumber: number) => {
          const issueUrl = `https://github.com/demo/repo/issues/${issueNumber}`;
          return result.v1
            .filter((group) => group.urls.includes(issueUrl))
            .map((group) => group.urls);
        };
        expect(urlListsOfGroupsContaining(3)).toEqual([
          ['https://github.com/demo/repo/issues/3'],
        ]);
        expect(urlListsOfGroupsContaining(5)).toEqual([
          ['https://github.com/demo/repo/issues/5'],
        ]);
      },
    );
  });

  describe('v3 document', () => {
    it('builds version 3 with overviewUrl from the project and a token-free console url', () => {
      const result = run([makeIssue({ story: 'Story Alpha' })]);
      expect(result.v3).toEqual({
        version: 3,
        overviewUrl: 'https://github.com/orgs/demo/projects/1',
        tdpmConsoleUrl: 'https://console.example.test/projects/demo',
        groups: result.v2,
      });
    });

    it('is null when the console base url is unset', () => {
      const result = run([makeIssue({ story: 'Story Alpha' })], {
        consoleBaseUrl: null,
      });
      expect(result.v3).toBeNull();
      expect(result.v4).toBeNull();
    });
  });

  describe('v4 document', () => {
    it('builds version 4 with key order version, overviewUrl, tdpmConsoleUrl, newIssueUrl, groups', () => {
      const result = run([makeIssue({ story: 'Story Alpha' })]);
      expect(result.v4).not.toBeNull();
      expect(Object.keys(result.v4 ?? {})).toEqual([
        'version',
        'overviewUrl',
        'tdpmConsoleUrl',
        'newIssueUrl',
        'groups',
      ]);
    });

    it('embeds the token in the console url and derives the new issue url from org and repo', () => {
      const result = run([makeIssue({ story: 'Story Alpha' })]);
      expect(result.v4).toEqual({
        version: 4,
        overviewUrl: 'https://github.com/orgs/demo/projects/1',
        tdpmConsoleUrl:
          'https://console.example.test/projects/demo?k=test-token-value',
        newIssueUrl:
          'https://github.com/demo-org/demo-repo/issues/new?assignees=owner-login',
        groups: [
          {
            story: 'Story Alpha',
            sessions: [
              {
                name: 'https://github.com/demo/repo/issues/1',
                description: 'Issue 1',
              },
            ],
          },
        ],
      });
    });

    it('overrides only the repo segment of the new issue url with newIssueRepo, leaving org and assignee unchanged', () => {
      const result = run([makeIssue({ story: 'Story Alpha' })], {
        newIssueRepo: 'other-repo',
      });
      expect(result.v4?.newIssueUrl).toBe(
        'https://github.com/demo-org/other-repo/issues/new?assignees=owner-login',
      );
    });

    it('maps each session to the issue url as name and the issue title as description', () => {
      const result = run([
        makeIssue({ story: 'Story Alpha' }),
        makeIssue({ story: 'Story Alpha' }),
      ]);
      expect(result.v4?.groups).toEqual([
        {
          story: 'Story Alpha',
          sessions: [
            {
              name: 'https://github.com/demo/repo/issues/1',
              description: 'Issue 1',
            },
            {
              name: 'https://github.com/demo/repo/issues/2',
              description: 'Issue 2',
            },
          ],
        },
      ]);
    });

    it('is null when the console token is unset while v3 is still produced', () => {
      const result = run([makeIssue({ story: 'Story Alpha' })], {
        consoleToken: null,
      });
      expect(result.v4).toBeNull();
      expect(result.v3).not.toBeNull();
    });
  });
});
