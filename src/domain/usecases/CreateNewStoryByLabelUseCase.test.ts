import { mock } from 'jest-mock-extended';
import { CreateNewStoryByLabelUseCase } from './CreateNewStoryByLabelUseCase';
import { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { Issue } from '../entities/Issue';
import { FieldOption, Project, StoryOption } from '../entities/Project';
import { StoryObject } from '../entities/StoryObjectMap';

describe('CreateNewStoryByLabelUseCase', () => {
  const mockProjectRepository = mock<ProjectRepository>();
  const mockIssueRepository = mock<IssueRepository>();

  const basicProject: Project = {
    ...mock<Project>(),
    id: 'project1',
    story: {
      name: 'Story Field',
      fieldId: 'storyFieldId',
      databaseId: 123,
      stories: [
        { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
        { id: 'story2', name: 'Middle Story', color: 'GREEN', description: '' },
        { id: 'story3', name: 'Last Story', color: 'YELLOW', description: '' },
      ],
      workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
    },
  };

  const issueWithNewStoryLabel: Issue = {
    ...mock<Issue>(),
    url: 'https://github.com/org/repo/issues/999',
    title: 'New Feature Request',
    number: 999,
    story: 'Existing Story',
    labels: ['bug', 'new-story', 'priority-high'],
  };

  const issueWithNewStoryLabelVariant: Issue = {
    ...mock<Issue>(),
    url: 'https://github.com/org/repo/issues/1000',
    title: 'Another New Story',
    number: 1000,
    story: 'Existing Story',
    labels: ['newstory', 'enhancement'],
  };

  const regularIssue: Issue = {
    ...mock<Issue>(),
    url: 'https://github.com/org/repo/issues/888',
    title: 'Regular Issue',
    number: 888,
    story: 'Existing Story',
    labels: ['bug', 'priority-low'],
  };

  const unassignedIssueWithNewStoryLabel: Issue = {
    ...mock<Issue>(),
    url: 'https://github.com/org/repo/issues/1383',
    title: 'Unassigned Story Issue',
    number: 1383,
    story: null,
    labels: ['new-story'],
  };

  const unassignedRegularIssue: Issue = {
    ...mock<Issue>(),
    url: 'https://github.com/org/repo/issues/1384',
    title: 'Unassigned Regular Issue',
    number: 1384,
    story: null,
    labels: ['bug'],
  };

  const storyObjectWithNewStoryIssues: StoryObject = {
    story: {
      ...mock<StoryOption>(),
      id: 'story1',
      name: 'Existing Story',
      color: 'BLUE',
    },
    storyIssue: mock<Issue>(),
    issues: [
      issueWithNewStoryLabel,
      issueWithNewStoryLabelVariant,
      regularIssue,
    ],
  };

  let useCase: CreateNewStoryByLabelUseCase;

  beforeEach(() => {
    jest.clearAllMocks();
    mockProjectRepository.getProject.mockResolvedValue(basicProject);
    useCase = new CreateNewStoryByLabelUseCase(
      mockProjectRepository,
      mockIssueRepository,
    );
  });

  describe('logging', () => {
    let logSpy: jest.SpyInstance;
    const lines: string[] = [];

    beforeEach(() => {
      lines.length = 0;
      logSpy = jest
        .spyOn(console, 'log')
        .mockImplementation((...args: unknown[]) => {
          lines.push(args.map((arg) => String(arg)).join(' '));
        });
    });

    afterEach(() => {
      logSpy.mockRestore();
    });

    const loggedLines = (): string[] => lines;

    it('should record that the option list was left unchanged because every labelled issue title already names a story option', async () => {
      const projectWithExistingOption: Project = {
        ...basicProject,
        story: {
          name: 'Story Field',
          fieldId: 'storyFieldId',
          databaseId: 123,
          stories: [
            {
              id: 'existingNewStoryId',
              name: 'New Feature Request',
              color: 'RED',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
        },
      };

      await useCase.run({
        project: projectWithExistingOption,
        cacheUsed: false,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: new Map([
          [
            'Story 1',
            {
              story: mock<StoryOption>(),
              storyIssue: mock<Issue>(),
              issues: [issueWithNewStoryLabel],
            },
          ],
        ]),
        issues: [],
      });

      expect(mockProjectRepository.updateStoryList).not.toHaveBeenCalled();
      expect(
        loggedLines().some((line) =>
          line.includes(
            'every labelled issue title already names a story option',
          ),
        ),
      ).toBe(true);
    });

    it('should record that the run found no labelled issue so that the absence of work is distinguishable from the step never running', async () => {
      const storyObjectWithoutNewStoryIssues: StoryObject = {
        story: mock<StoryOption>(),
        storyIssue: mock<Issue>(),
        issues: [regularIssue],
      };

      await useCase.run({
        project: basicProject,
        cacheUsed: false,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: new Map([
          ['Story 1', storyObjectWithoutNewStoryIssues],
        ]),
        issues: [regularIssue],
      });

      expect(
        loggedLines().some((line) =>
          line.includes('found 0 issues carrying the new story label'),
        ),
      ).toBe(true);
    });

    it('should record the project having no story field', async () => {
      await useCase.run({
        project: { ...basicProject, story: null },
        cacheUsed: false,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: new Map([['Story 1', storyObjectWithNewStoryIssues]]),
        issues: [],
      });

      expect(
        loggedLines().some((line) =>
          line.includes('the project has no story field'),
        ),
      ).toBe(true);
    });

    it('should record the labelled issues, the submitted options, the story link and the label removal', async () => {
      mockProjectRepository.updateStoryList.mockResolvedValue([
        { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
        {
          id: 'newStoryId1',
          name: 'New Feature Request',
          color: 'RED',
          description: '',
        },
      ]);
      const storyObject: StoryObject = {
        story: {
          ...mock<StoryOption>(),
          id: 'story1',
          name: 'Existing Story',
          color: 'BLUE',
        },
        storyIssue: mock<Issue>(),
        issues: [issueWithNewStoryLabel],
      };

      await useCase.run({
        project: basicProject,
        cacheUsed: false,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: new Map([['Story 1', storyObject]]),
        issues: [],
      });

      const lines = loggedLines();
      expect(
        lines.some((line) =>
          line.includes('found 1 issues carrying the new story label'),
        ),
      ).toBe(true);
      expect(
        lines.some(
          (line) =>
            line.includes('labelled issues') &&
            line.includes(issueWithNewStoryLabel.url),
        ),
      ).toBe(true);
      expect(
        lines.some(
          (line) =>
            line.includes('submitting 1 new story options') &&
            line.includes('New Feature Request'),
        ),
      ).toBe(true);
      expect(
        lines.some(
          (line) =>
            line.includes('linked') &&
            line.includes(issueWithNewStoryLabel.url) &&
            line.includes('newStoryId1'),
        ),
      ).toBe(true);
      expect(
        lines.some(
          (line) =>
            line.includes('removed the new story label') &&
            line.includes(issueWithNewStoryLabel.url),
        ),
      ).toBe(true);
    });

    it('should record that an issue kept its label because no story option matches its title', async () => {
      const issueWithUnmatchedTitle: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/org/repo/issues/1401',
        title: 'Unmatched Title',
        number: 1401,
        story: 'Existing Story',
        labels: ['new-story'],
      };
      mockProjectRepository.updateStoryList.mockResolvedValue([
        { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
      ]);

      await useCase.run({
        project: basicProject,
        cacheUsed: false,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: new Map([
          [
            'Story 1',
            {
              story: mock<StoryOption>(),
              storyIssue: mock<Issue>(),
              issues: [issueWithUnmatchedTitle],
            },
          ],
        ]),
        issues: [],
      });

      expect(
        loggedLines().some(
          (line) =>
            line.includes('no story option matches the title') &&
            line.includes(issueWithUnmatchedTitle.url),
        ),
      ).toBe(true);
    });
  });

  describe('run', () => {
    it('creates a RED option before an existing RED option', async () => {
      const basicStory = basicProject.story;
      if (basicStory === null) {
        throw new Error('fixture must carry a story field');
      }
      const projectWithRegularAndRedStory: Project = {
        ...basicProject,
        story: {
          ...basicStory,
          stories: [
            { id: 'regular', name: 'No story', color: 'GRAY', description: '' },
            {
              id: 'existing-red',
              name: 'Existing red',
              color: 'RED',
              description: '',
            },
            {
              id: 'yellow',
              name: 'Yellow story',
              color: 'YELLOW',
              description: '',
            },
          ],
        },
      };
      const issue = {
        ...issueWithNewStoryLabel,
        title: 'Created red story',
      };

      mockProjectRepository.getProject.mockResolvedValue(
        projectWithRegularAndRedStory,
      );
      mockProjectRepository.updateStoryList.mockResolvedValue([]);

      await useCase.run({
        project: projectWithRegularAndRedStory,
        cacheUsed: false,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: new Map([
          [
            'Story 1',
            {
              story: mock<StoryOption>(),
              storyIssue: mock<Issue>(),
              issues: [issue],
            },
          ],
        ]),
        issues: [],
      });

      expect(mockProjectRepository.updateStoryList).toHaveBeenCalledWith(
        projectWithRegularAndRedStory,
        [
          { id: 'regular', name: 'No story', color: 'GRAY', description: '' },
          {
            id: null,
            name: 'Created red story',
            color: 'RED',
            description: '',
          },
          {
            id: 'existing-red',
            name: 'Existing red',
            color: 'RED',
            description: '',
          },
          {
            id: 'yellow',
            name: 'Yellow story',
            color: 'YELLOW',
            description: '',
          },
        ],
      );
    });

    it('should not process anything when project has no story field', async () => {
      const projectWithoutStory: Project = {
        ...basicProject,
        story: null,
      };

      await useCase.run({
        project: projectWithoutStory,
        cacheUsed: false,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: new Map([['Story 1', storyObjectWithNewStoryIssues]]),
        issues: [],
      });

      expect(mockProjectRepository.updateStoryList).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateLabels).not.toHaveBeenCalled();
    });

    it('should not process anything when no issues have new-story labels', async () => {
      const storyObjectWithoutNewStoryIssues: StoryObject = {
        story: mock<StoryOption>(),
        storyIssue: mock<Issue>(),
        issues: [regularIssue],
      };

      await useCase.run({
        project: basicProject,
        cacheUsed: false,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: new Map([
          ['Story 1', storyObjectWithoutNewStoryIssues],
        ]),
        issues: [regularIssue, unassignedRegularIssue],
      });

      expect(mockProjectRepository.updateStoryList).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateLabels).not.toHaveBeenCalled();
    });

    it('should create new stories for issues with new-story labels', async () => {
      const savedStories: FieldOption[] = [
        { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
        {
          id: 'newStoryId1',
          name: 'New Feature Request',
          description: '',
          color: 'RED',
        },
        {
          id: 'newStoryId2',
          name: 'Another New Story',
          description: '',
          color: 'RED',
        },
        { id: 'story2', name: 'Middle Story', color: 'GREEN', description: '' },
        { id: 'story3', name: 'Last Story', color: 'YELLOW', description: '' },
      ];

      mockProjectRepository.updateStoryList.mockResolvedValue(savedStories);

      await useCase.run({
        project: basicProject,
        cacheUsed: false,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: new Map([['Story 1', storyObjectWithNewStoryIssues]]),
        issues: [],
      });

      expect(mockProjectRepository.updateStoryList).toHaveBeenCalledTimes(1);
      expect(mockProjectRepository.updateStoryList).toHaveBeenCalledWith(
        basicProject,
        [
          {
            id: 'story1',
            name: 'First Story',
            color: 'BLUE',
            description: '',
          },
          {
            id: null,
            name: 'New Feature Request',
            description: '',
            color: 'RED',
          },
          {
            id: null,
            name: 'Another New Story',
            description: '',
            color: 'RED',
          },
          {
            id: 'story2',
            name: 'Middle Story',
            color: 'GREEN',
            description: '',
          },
          {
            id: 'story3',
            name: 'Last Story',
            color: 'YELLOW',
            description: '',
          },
        ],
      );

      expect(mockIssueRepository.updateStory).toHaveBeenCalledTimes(2);
      expect(mockIssueRepository.updateStory).toHaveBeenNthCalledWith(
        1,
        { ...basicProject, story: basicProject.story },
        issueWithNewStoryLabel,
        'newStoryId1',
      );
      expect(mockIssueRepository.updateStory).toHaveBeenNthCalledWith(
        2,
        { ...basicProject, story: basicProject.story },
        issueWithNewStoryLabelVariant,
        'newStoryId2',
      );

      expect(mockIssueRepository.updateLabels).toHaveBeenCalledTimes(2);
      expect(mockIssueRepository.updateLabels).toHaveBeenNthCalledWith(
        1,
        issueWithNewStoryLabel,
        ['bug', 'priority-high'],
      );
      expect(mockIssueRepository.updateLabels).toHaveBeenNthCalledWith(
        2,
        issueWithNewStoryLabelVariant,
        ['enhancement'],
      );
    });

    it('should create new story for an unassigned issue with new-story label', async () => {
      const savedStories: FieldOption[] = [
        { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
        {
          id: 'newStoryId1',
          name: 'Unassigned Story Issue',
          description: '',
          color: 'RED',
        },
        { id: 'story2', name: 'Middle Story', color: 'GREEN', description: '' },
        { id: 'story3', name: 'Last Story', color: 'YELLOW', description: '' },
      ];

      mockProjectRepository.updateStoryList.mockResolvedValue(savedStories);

      const emptyStoryObjectMap = new Map<string, StoryObject>();

      await useCase.run({
        project: basicProject,
        cacheUsed: false,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: emptyStoryObjectMap,
        issues: [unassignedIssueWithNewStoryLabel, unassignedRegularIssue],
      });

      expect(mockProjectRepository.updateStoryList).toHaveBeenCalledTimes(1);
      expect(mockProjectRepository.updateStoryList).toHaveBeenCalledWith(
        basicProject,
        [
          {
            id: 'story1',
            name: 'First Story',
            color: 'BLUE',
            description: '',
          },
          {
            id: null,
            name: 'Unassigned Story Issue',
            description: '',
            color: 'RED',
          },
          {
            id: 'story2',
            name: 'Middle Story',
            color: 'GREEN',
            description: '',
          },
          {
            id: 'story3',
            name: 'Last Story',
            color: 'YELLOW',
            description: '',
          },
        ],
      );

      expect(mockIssueRepository.updateStory).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.updateStory).toHaveBeenCalledWith(
        { ...basicProject, story: basicProject.story },
        unassignedIssueWithNewStoryLabel,
        'newStoryId1',
      );

      expect(mockIssueRepository.updateLabels).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.updateLabels).toHaveBeenCalledWith(
        unassignedIssueWithNewStoryLabel,
        [],
      );
    });

    it('should skip issues when no matching story is found in saved list', async () => {
      const issueWithUnmatchedTitle: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/org/repo/issues/1001',
        title: 'Unmatched Title',
        number: 1001,
        story: 'Existing Story',
        labels: ['new-story'],
      };

      const storyObject: StoryObject = {
        story: mock<StoryOption>(),
        storyIssue: mock<Issue>(),
        issues: [issueWithUnmatchedTitle],
      };

      mockProjectRepository.updateStoryList.mockResolvedValue([
        { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
        {
          id: 'differentId',
          name: 'Different Name',
          color: 'RED',
          description: '',
        },
      ]);

      await useCase.run({
        project: basicProject,
        cacheUsed: false,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: new Map([['Story 1', storyObject]]),
        issues: [],
      });

      expect(mockProjectRepository.updateStoryList).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateLabels).not.toHaveBeenCalled();
    });

    it('should preserve story options added to GitHub after cache was written when cacheUsed is true', async () => {
      const staleProject: Project = {
        ...basicProject,
        story: {
          name: 'Story Field',
          fieldId: 'storyFieldId',
          databaseId: 123,
          stories: [
            {
              id: 'story1',
              name: 'First Story',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
        },
      };

      const freshProject: Project = {
        ...basicProject,
        story: {
          name: 'Story Field',
          fieldId: 'storyFieldId',
          databaseId: 123,
          stories: [
            {
              id: 'story1',
              name: 'First Story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'story-added-after-cache',
              name: 'Story Added After Cache',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
        },
      };

      const issueWithNewStory: Issue = {
        ...mock<Issue>(),
        url: 'https://github.com/org/repo/issues/2000',
        title: 'Brand New Story',
        number: 2000,
        story: null,
        labels: ['new-story'],
      };

      mockProjectRepository.getProject.mockResolvedValue(freshProject);
      mockProjectRepository.updateStoryList.mockResolvedValue([
        { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
        {
          id: 'new-brand',
          name: 'Brand New Story',
          color: 'RED',
          description: '',
        },
        {
          id: 'story-added-after-cache',
          name: 'Story Added After Cache',
          color: 'GREEN',
          description: '',
        },
      ]);

      await useCase.run({
        project: staleProject,
        cacheUsed: true,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: new Map(),
        issues: [issueWithNewStory],
      });

      expect(mockProjectRepository.updateStoryList).toHaveBeenCalledWith(
        freshProject,
        [
          {
            id: 'story1',
            name: 'First Story',
            color: 'BLUE',
            description: '',
          },
          {
            id: null,
            name: 'Brand New Story',
            color: 'RED',
            description: '',
          },
          {
            id: 'story-added-after-cache',
            name: 'Story Added After Cache',
            color: 'GREEN',
            description: '',
          },
        ],
      );
    });

    it('should link the issue to the existing option and remove the label without rewriting the option list when an option already carries the issue title', async () => {
      const projectWithExistingOption: Project = {
        ...basicProject,
        story: {
          name: 'Story Field',
          fieldId: 'storyFieldId',
          databaseId: 123,
          stories: [
            {
              id: 'story1',
              name: 'First Story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'existingNewStoryId',
              name: 'New Feature Request',
              color: 'RED',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
        },
      };

      const storyObject: StoryObject = {
        story: {
          ...mock<StoryOption>(),
          id: 'story1',
          name: 'Existing Story',
          color: 'BLUE',
        },
        storyIssue: mock<Issue>(),
        issues: [issueWithNewStoryLabel],
      };

      await useCase.run({
        project: projectWithExistingOption,
        cacheUsed: false,
        org: 'testOrg',
        repo: 'testRepo',
        storyObjectMap: new Map([['Story 1', storyObject]]),
        issues: [],
      });

      expect(mockProjectRepository.updateStoryList).not.toHaveBeenCalled();
      expect(mockIssueRepository.updateStory).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.updateStory).toHaveBeenCalledWith(
        {
          ...projectWithExistingOption,
          story: projectWithExistingOption.story,
        },
        issueWithNewStoryLabel,
        'existingNewStoryId',
      );
      expect(mockIssueRepository.updateLabels).toHaveBeenCalledWith(
        issueWithNewStoryLabel,
        ['bug', 'priority-high'],
      );
    });
  });

  describe('findNewStoryIssues', () => {
    const issueWithNoHyphen: Issue = {
      ...mock<Issue>(),
      url: 'https://github.com/org/repo/issues/1002',
      title: 'No Hyphen Issue',
      number: 1002,
      story: 'Some Story',
      labels: ['newstory'],
    };

    const issueWithMixedCase: Issue = {
      ...mock<Issue>(),
      url: 'https://github.com/org/repo/issues/1003',
      title: 'Mixed Case Issue',
      number: 1003,
      story: 'Some Story',
      labels: ['NEW-STORY'],
    };

    const anotherIssueWithLabel: Issue = {
      ...mock<Issue>(),
      url: 'https://github.com/org/repo/issues/1004',
      title: 'Another Issue',
      number: 1004,
      story: 'Some Story',
      labels: ['newstory'],
    };

    const storyObjectWithRegularIssue: StoryObject = {
      story: mock<StoryOption>(),
      storyIssue: mock<Issue>(),
      issues: [regularIssue],
    };

    const storyObjectWithNoHyphen: StoryObject = {
      story: mock<StoryOption>(),
      storyIssue: mock<Issue>(),
      issues: [issueWithNoHyphen],
    };

    const storyObjectWithMixedCase: StoryObject = {
      story: mock<StoryOption>(),
      storyIssue: mock<Issue>(),
      issues: [issueWithMixedCase],
    };

    const storyObjectWithAnotherIssue: StoryObject = {
      story: mock<StoryOption>(),
      storyIssue: mock<Issue>(),
      issues: [anotherIssueWithLabel],
    };

    const testCases: Array<{
      description: string;
      storyObjectMap: Map<string, StoryObject>;
      issues: Issue[];
      expectedLength: number;
      expectedIssues: Issue[];
    }> = [
      {
        description:
          'should return empty array when no issues have new-story label',
        storyObjectMap: new Map([['Story 1', storyObjectWithRegularIssue]]),
        issues: [unassignedRegularIssue],
        expectedLength: 0,
        expectedIssues: [],
      },
      {
        description: 'should find issues with "new-story" label (with hyphen)',
        storyObjectMap: new Map([['Story 1', storyObjectWithNewStoryIssues]]),
        issues: [],
        expectedLength: 2,
        expectedIssues: [issueWithNewStoryLabel, issueWithNewStoryLabelVariant],
      },
      {
        description: 'should find issues with "newstory" label (no hyphen)',
        storyObjectMap: new Map([['Story 1', storyObjectWithNoHyphen]]),
        issues: [],
        expectedLength: 1,
        expectedIssues: [issueWithNoHyphen],
      },
      {
        description: 'should find issues with mixed case "NEW-STORY" label',
        storyObjectMap: new Map([['Story 1', storyObjectWithMixedCase]]),
        issues: [],
        expectedLength: 1,
        expectedIssues: [issueWithMixedCase],
      },
      {
        description: 'should find issues across multiple story objects',
        storyObjectMap: new Map([
          ['Story 1', storyObjectWithNewStoryIssues],
          ['Story 2', storyObjectWithAnotherIssue],
        ]),
        issues: [],
        expectedLength: 3,
        expectedIssues: [
          issueWithNewStoryLabel,
          issueWithNewStoryLabelVariant,
          anotherIssueWithLabel,
        ],
      },
      {
        description:
          'should find unassigned issues with new-story label not present in storyObjectMap',
        storyObjectMap: new Map<string, StoryObject>(),
        issues: [unassignedIssueWithNewStoryLabel, unassignedRegularIssue],
        expectedLength: 1,
        expectedIssues: [unassignedIssueWithNewStoryLabel],
      },
      {
        description:
          'should not duplicate issue that appears in both storyObjectMap and issues array',
        storyObjectMap: new Map([['Story 1', storyObjectWithNewStoryIssues]]),
        issues: [issueWithNewStoryLabel, unassignedIssueWithNewStoryLabel],
        expectedLength: 3,
        expectedIssues: [
          issueWithNewStoryLabel,
          issueWithNewStoryLabelVariant,
          unassignedIssueWithNewStoryLabel,
        ],
      },
    ];

    test.each(testCases)(
      '$description',
      ({ storyObjectMap, issues, expectedLength, expectedIssues }) => {
        const result = useCase.findNewStoryIssues(storyObjectMap, issues);

        expect(result).toHaveLength(expectedLength);
        expectedIssues.forEach((issue) => {
          expect(result).toContain(issue);
        });
      },
    );
  });

  describe('createNewStoryList', () => {
    const storyObjectWithSingleNewStory: StoryObject = {
      story: mock<StoryOption>(),
      storyIssue: mock<Issue>(),
      issues: [issueWithNewStoryLabel],
    };

    const storyObjectWithRegularIssueOnly: StoryObject = {
      story: mock<StoryOption>(),
      storyIssue: mock<Issue>(),
      issues: [regularIssue],
    };

    const testCases: Array<{
      description: string;
      projectStory: NonNullable<Project['story']>;
      storyObjectMap: Map<string, StoryObject>;
      issues: Issue[];
      expected: (Omit<FieldOption, 'id'> & { id: FieldOption['id'] | null })[];
    }> = [
      {
        description:
          'should create new story list with single new story at the beginning',
        projectStory: {
          name: 'Story Field',
          fieldId: 'storyFieldId',
          databaseId: 123,
          stories: [
            {
              id: 'story1',
              name: 'First Story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'story2',
              name: 'Middle Story',
              color: 'GREEN',
              description: '',
            },
            {
              id: 'story3',
              name: 'Last Story',
              color: 'YELLOW',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
        },
        storyObjectMap: new Map([['Story 1', storyObjectWithSingleNewStory]]),
        issues: [],
        expected: [
          { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
          {
            id: null,
            name: 'New Feature Request',
            color: 'RED',
            description: '',
          },
          {
            id: 'story2',
            name: 'Middle Story',
            color: 'GREEN',
            description: '',
          },
          {
            id: 'story3',
            name: 'Last Story',
            color: 'YELLOW',
            description: '',
          },
        ],
      },
      {
        description: 'should create new story list with multiple new stories',
        projectStory: {
          name: 'Story Field',
          fieldId: 'storyFieldId',
          databaseId: 123,
          stories: [
            {
              id: 'story1',
              name: 'First Story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'story2',
              name: 'Middle Story',
              color: 'GREEN',
              description: '',
            },
            {
              id: 'story3',
              name: 'Last Story',
              color: 'YELLOW',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
        },
        storyObjectMap: new Map([['Story 1', storyObjectWithNewStoryIssues]]),
        issues: [],
        expected: [
          { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
          {
            id: null,
            name: 'New Feature Request',
            color: 'RED',
            description: '',
          },
          {
            id: null,
            name: 'Another New Story',
            color: 'RED',
            description: '',
          },
          {
            id: 'story2',
            name: 'Middle Story',
            color: 'GREEN',
            description: '',
          },
          {
            id: 'story3',
            name: 'Last Story',
            color: 'YELLOW',
            description: '',
          },
        ],
      },
      {
        description: 'should handle empty existing stories list',
        projectStory: {
          name: 'Story Field',
          fieldId: 'storyFieldId',
          databaseId: 123,
          stories: [],
          workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
        },
        storyObjectMap: new Map([['Story 1', storyObjectWithSingleNewStory]]),
        issues: [],
        expected: [
          {
            id: null,
            name: 'New Feature Request',
            color: 'RED',
            description: '',
          },
        ],
      },
      {
        description: 'should handle single existing story',
        projectStory: {
          name: 'Story Field',
          fieldId: 'storyFieldId',
          databaseId: 123,
          stories: [
            {
              id: 'story1',
              name: 'Only Story',
              color: 'BLUE',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
        },
        storyObjectMap: new Map([['Story 1', storyObjectWithSingleNewStory]]),
        issues: [],
        expected: [
          { id: 'story1', name: 'Only Story', color: 'BLUE', description: '' },
          {
            id: null,
            name: 'New Feature Request',
            color: 'RED',
            description: '',
          },
        ],
      },
      {
        description: 'should handle two existing stories',
        projectStory: {
          name: 'Story Field',
          fieldId: 'storyFieldId',
          databaseId: 123,
          stories: [
            {
              id: 'story1',
              name: 'First Story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'story2',
              name: 'Second Story',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
        },
        storyObjectMap: new Map([['Story 1', storyObjectWithSingleNewStory]]),
        issues: [],
        expected: [
          { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
          {
            id: null,
            name: 'New Feature Request',
            color: 'RED',
            description: '',
          },
          {
            id: 'story2',
            name: 'Second Story',
            color: 'GREEN',
            description: '',
          },
        ],
      },
      {
        description: 'should handle no new story issues',
        projectStory: {
          name: 'Story Field',
          fieldId: 'storyFieldId',
          databaseId: 123,
          stories: [
            {
              id: 'story1',
              name: 'First Story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'story2',
              name: 'Middle Story',
              color: 'GREEN',
              description: '',
            },
            {
              id: 'story3',
              name: 'Last Story',
              color: 'YELLOW',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
        },
        storyObjectMap: new Map([['Story 1', storyObjectWithRegularIssueOnly]]),
        issues: [unassignedRegularIssue],
        expected: [
          { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
          {
            id: 'story2',
            name: 'Middle Story',
            color: 'GREEN',
            description: '',
          },
          {
            id: 'story3',
            name: 'Last Story',
            color: 'YELLOW',
            description: '',
          },
        ],
      },
      {
        description:
          'should include unassigned issue with new-story label in new story list',
        projectStory: {
          name: 'Story Field',
          fieldId: 'storyFieldId',
          databaseId: 123,
          stories: [
            {
              id: 'story1',
              name: 'First Story',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'story2',
              name: 'Middle Story',
              color: 'GREEN',
              description: '',
            },
          ],
          workflowManagementStory: { id: 'workflow1', name: 'Workflow Story' },
        },
        storyObjectMap: new Map<string, StoryObject>(),
        issues: [unassignedIssueWithNewStoryLabel],
        expected: [
          { id: 'story1', name: 'First Story', color: 'BLUE', description: '' },
          {
            id: null,
            name: 'Unassigned Story Issue',
            color: 'RED',
            description: '',
          },
          {
            id: 'story2',
            name: 'Middle Story',
            color: 'GREEN',
            description: '',
          },
        ],
      },
    ];

    test.each(testCases)(
      '$description',
      ({ projectStory, storyObjectMap, issues, expected }) => {
        const result = useCase.createNewStoryList(
          projectStory,
          storyObjectMap,
          issues,
        );

        expect(result).toEqual(expected);
      },
    );
  });
});
