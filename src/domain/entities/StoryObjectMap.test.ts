import { buildStoryObjectMap, findStoryIssueForOption } from './StoryObjectMap';
import { Issue } from './Issue';
import { Project } from './Project';

const basicStoryField: NonNullable<Project['story']> = {
  name: 'Story',
  fieldId: 'story-field-1',
  databaseId: 1,
  stories: [
    {
      id: 'story-1',
      name: 'Story A: implement feature',
      color: 'BLUE',
      description: 'Desc',
    },
    {
      id: 'story-2',
      name: 'Story B: fix bug',
      color: 'GREEN',
      description: 'Desc',
    },
  ],
  workflowManagementStory: {
    id: 'wf-story',
    name: 'Workflow',
  },
};

const basicProject: Project = {
  id: 'project-1',
  url: 'https://github.com/users/user/projects/1',
  databaseId: 1,
  name: 'Test Project',
  status: {
    name: 'Status',
    fieldId: 'status-field-1',
    statuses: [],
  },
  nextActionDate: null,
  nextActionHour: null,
  story: basicStoryField,
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: null,
};

const duplicateDisplayNameProject: Project = {
  ...basicProject,
  story: {
    ...basicStoryField,
    stories: [
      {
        id: 'story-dup-closed',
        name: 'testing base',
        color: 'GRAY',
        description:
          'Duplicate option created by a project-sync replication delay, later closed/disabled',
      },
      {
        id: 'story-dup-open',
        name: 'testing base',
        color: 'BLUE',
        description: 'Active option that stays open',
      },
    ],
  },
};

const createBasicIssue = (overrides: Partial<Issue> = {}): Issue => ({
  nameWithOwner: 'org/repo',
  number: 1,
  title: 'Test Issue',
  state: 'OPEN',
  status: null,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/org/repo/issues/1',
  assignees: [],
  labels: [],
  org: 'org',
  repo: 'repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(),
  author: '',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  ...overrides,
});

const createProjectWithStoryOptionNames = (
  storyOptionNames: string[],
): Project => ({
  ...basicProject,
  story: {
    ...basicStoryField,
    stories: storyOptionNames.map((name, index) => ({
      ...basicStoryField.stories[0],
      id: `story-${index}`,
      name,
    })),
  },
});

describe('buildStoryObjectMap', () => {
  it('creates one map entry per story option instance, keyed by id, when two options share the same display name', () => {
    const result = buildStoryObjectMap({
      project: duplicateDisplayNameProject,
      issues: [],
    });

    expect(result.size).toBe(2);
    expect(result.get('story-dup-closed')?.story.id).toBe('story-dup-closed');
    expect(result.get('story-dup-open')?.story.id).toBe('story-dup-open');
  });

  const storyIssueResolutionCases: {
    name: string;
    matchingIssueIsClosed: boolean;
    labels: string[];
    expectStoryIssueSelected: boolean;
  }[] = [
    {
      name: 'excludes a closed issue whose title is a prefix-match of the option name from storyIssue',
      matchingIssueIsClosed: true,
      labels: ['story'],
      expectStoryIssueSelected: false,
    },
    {
      name: 'selects an open issue whose title is a prefix-match of the option name as storyIssue',
      matchingIssueIsClosed: false,
      labels: ['story'],
      expectStoryIssueSelected: true,
    },
  ];
  it.each(storyIssueResolutionCases)(
    '$name',
    ({ matchingIssueIsClosed, labels, expectStoryIssueSelected }) => {
      const matchingIssue = createBasicIssue({
        number: 1,
        title: 'Story A',
        isClosed: matchingIssueIsClosed,
        labels,
      });

      const result = buildStoryObjectMap({
        project: basicProject,
        issues: [matchingIssue],
      });

      const storyAObject = result.get('story-1');
      expect(storyAObject?.storyIssue).toEqual(
        expectStoryIssueSelected ? matchingIssue : null,
      );
    },
  );

  it.each([
    {
      name: 'a general issue with another label',
      labels: ['bug'],
      expectStoryIssueSelected: false,
    },
    {
      name: 'a general issue with no labels',
      labels: [],
      expectStoryIssueSelected: false,
    },
    {
      name: 'a story issue with the Story label',
      labels: ['story'],
      expectStoryIssueSelected: true,
    },
  ])(
    'matches an exact story title only when $name has the Story label',
    ({ labels, expectStoryIssueSelected }) => {
      const matchingIssue = createBasicIssue({
        title: 'Story A: implement feature',
        labels,
      });
      const result = buildStoryObjectMap({
        project: basicProject,
        issues: [matchingIssue],
      });

      expect(result.get('story-1')?.storyIssue).toEqual(
        expectStoryIssueSelected ? matchingIssue : null,
      );
    },
  );

  it.each([
    {
      name: 'chooses an exact title over a story-labelled prefix title',
      issues: [
        createBasicIssue({
          number: 1,
          title: 'Story A',
          labels: ['story'],
        }),
        createBasicIssue({
          number: 2,
          title: 'Story A: implement feature',
          labels: ['story'],
        }),
      ],
      expectedIssueNumber: 2,
    },
    {
      name: 'does not choose a closed exact-title issue',
      issues: [
        createBasicIssue({
          title: 'Story A: implement feature',
          labels: ['story'],
          isClosed: true,
          state: 'CLOSED',
        }),
      ],
      expectedIssueNumber: null,
    },
    {
      name: 'does not choose an exact-title issue without the story label',
      issues: [
        createBasicIssue({
          title: 'Story A: implement feature',
          labels: ['bug'],
        }),
      ],
      expectedIssueNumber: null,
    },
  ])('$name', ({ issues, expectedIssueNumber }) => {
    const result = buildStoryObjectMap({
      project: basicProject,
      issues,
    });

    expect(result.get('story-1')?.storyIssue?.number ?? null).toBe(
      expectedIssueNumber,
    );
  });

  const storyIssuePrefixResolutionCases: {
    name: string;
    storyOptionNames: string[];
    issues: Issue[];
    expectedStoryIssueUrlsByOptionId: Record<string, string | null>;
  }[] = [
    {
      name: 'assigns an open issue equal to a single option title',
      storyOptionNames: ['Expo'],
      issues: [createBasicIssue({ title: 'Expo', labels: ['story'] })],
      expectedStoryIssueUrlsByOptionId: {
        'story-0': 'https://github.com/org/repo/issues/1',
      },
    },
    {
      name: 'does not assign an open prefix issue to a single suffixed option',
      storyOptionNames: ['X 6/5(金)'],
      issues: [createBasicIssue({ title: 'X' })],
      expectedStoryIssueUrlsByOptionId: {
        'story-0': null,
      },
    },
    {
      name: 'assigns an exact option and excludes all of its children',
      storyOptionNames: ['Expo', 'Expo payment', 'Expo panel'],
      issues: [createBasicIssue({ title: 'Expo', labels: ['story'] })],
      expectedStoryIssueUrlsByOptionId: {
        'story-0': 'https://github.com/org/repo/issues/1',
        'story-1': null,
        'story-2': null,
      },
    },
    {
      name: 'does not assign a prefix issue to the shorter child when no exact option exists',
      storyOptionNames: ['Expo payment', 'Expo panel'],
      issues: [createBasicIssue({ title: 'Expo' })],
      expectedStoryIssueUrlsByOptionId: {
        'story-0': null,
        'story-1': null,
      },
    },
  ];

  it.each(storyIssuePrefixResolutionCases)(
    '$name',
    ({ storyOptionNames, issues, expectedStoryIssueUrlsByOptionId }) => {
      expect('Expo panel'.length).toBeLessThan('Expo payment'.length);
      const result = buildStoryObjectMap({
        project: createProjectWithStoryOptionNames(storyOptionNames),
        issues,
      });

      for (const [optionId, expectedStoryIssueUrl] of Object.entries(
        expectedStoryIssueUrlsByOptionId,
      )) {
        expect(result.get(optionId)?.storyIssue?.url ?? null).toBe(
          expectedStoryIssueUrl,
        );
      }
    },
  );

  const strictPrefixAmbiguityCases: {
    name: string;
    storyOptionNames: string[];
    issueTitle: string;
    expectedIssueUrlsByOptionId: Record<string, string | null>;
  }[] = [
    {
      name: 'rejects a strict prefix shared by same-length-class options',
      storyOptionNames: [
        'umino / Close Monthly Accounting for 202610',
        'umino / Close Monthly Accounting for 202611',
      ],
      issueTitle: 'umino / Close Monthly Accounting',
      expectedIssueUrlsByOptionId: {
        'story-0': null,
        'story-1': null,
      },
    },
    {
      name: 'keeps resolving a strict prefix with one matching option',
      storyOptionNames: ['feature / Alpha'],
      issueTitle: 'feature / Alp',
      expectedIssueUrlsByOptionId: {
        'story-0': 'https://github.com/org/repo/issues/1',
      },
    },
  ];

  it.each(strictPrefixAmbiguityCases)(
    '$name',
    ({ storyOptionNames, issueTitle, expectedIssueUrlsByOptionId }) => {
      const matchingIssue = createBasicIssue({
        title: issueTitle,
        labels: ['story'],
      });
      const project = createProjectWithStoryOptionNames(storyOptionNames);

      storyOptionNames.forEach((optionName, index) => {
        const optionId = `story-${index}`;
        expect(
          findStoryIssueForOption({
            optionName,
            allOptionNames: storyOptionNames,
            candidateIssues: [matchingIssue],
          })?.url ?? null,
        ).toBe(expectedIssueUrlsByOptionId[optionId]);
      });

      const result = buildStoryObjectMap({
        project,
        issues: [matchingIssue],
      });
      for (const [optionId, expectedIssueUrl] of Object.entries(
        expectedIssueUrlsByOptionId,
      )) {
        expect(result.get(optionId)?.storyIssue?.url ?? null).toBe(
          expectedIssueUrl,
        );
      }
    },
  );

  const issueGroupingByStoryOptionIdCases: {
    name: string;
    storyOptionId: string | null | undefined;
    story: string | null;
    expectedStory1Issues: boolean;
    expectedStory2Issues: boolean;
  }[] = [
    {
      name: 'attaches an issue to the option whose id matches storyOptionId, even when the display-name story field points to a different option',
      storyOptionId: 'story-1',
      story: 'Story B: fix bug',
      expectedStory1Issues: true,
      expectedStory2Issues: false,
    },
    {
      name: 'does not attach an issue with an undefined storyOptionId to any option',
      storyOptionId: undefined,
      story: 'Story A: implement feature',
      expectedStory1Issues: false,
      expectedStory2Issues: false,
    },
    {
      name: 'does not attach an issue with a null storyOptionId to any option',
      storyOptionId: null,
      story: 'Story A: implement feature',
      expectedStory1Issues: false,
      expectedStory2Issues: false,
    },
  ];
  it.each(issueGroupingByStoryOptionIdCases)(
    '$name',
    ({ storyOptionId, story, expectedStory1Issues, expectedStory2Issues }) => {
      const issue = createBasicIssue({
        number: 1,
        title: 'Some issue',
        story,
        storyOptionId,
      });

      const result = buildStoryObjectMap({
        project: basicProject,
        issues: [issue],
      });

      expect(result.get('story-1')?.issues).toEqual(
        expectedStory1Issues ? [issue] : [],
      );
      expect(result.get('story-2')?.issues).toEqual(
        expectedStory2Issues ? [issue] : [],
      );
    },
  );

  it('attaches an issue to the correct option instance by id, not by display name, when two options share the same name', () => {
    const issue = createBasicIssue({
      number: 1,
      title: 'Some issue',
      story: 'testing base',
      storyOptionId: 'story-dup-open',
    });

    const result = buildStoryObjectMap({
      project: duplicateDisplayNameProject,
      issues: [issue],
    });

    expect(result.get('story-dup-open')?.issues).toEqual([issue]);
    expect(result.get('story-dup-closed')?.issues).toEqual([]);
  });
});
