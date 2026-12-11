import { mock } from 'jest-mock-extended';
import { FieldOption, Project } from '../entities/Project';
import { normalizeProjectFieldName } from '../entities/ProjectFieldName';
import {
  AGENT_FIELD_NAME,
  DEPENDED_ISSUE_URL_FIELD_NAME,
  NEXT_ACTION_DATE_FIELD_NAME,
  NEXT_ACTION_HOUR_FIELD_NAME,
  STORY_FIELD_NAME,
} from '../entities/RequiredProjectField';
import { ProjectRequiredFieldCreateUseCase } from './ProjectRequiredFieldCreateUseCase';
import { AgentDefaultRepository } from './adapter-interfaces/AgentDefaultRepository';
import { ProjectRepository } from './adapter-interfaces/ProjectRepository';

describe('ProjectRequiredFieldCreateUseCase', () => {
  const projectUrl = 'https://github.com/orgs/acme-labs/projects/18';
  const projectWithoutStory: Project = {
    id: 'PVT_kwDOAcmeLabs4AbCdEf',
    url: projectUrl,
    databaseId: 18,
    name: 'acme',
    status: {
      name: 'Status',
      fieldId: 'PVTSSF_status',
      statuses: [],
    },
    nextActionDate: null,
    nextActionHour: null,
    story: null,
    remainingEstimationMinutes: null,
    dependedIssueUrlSeparatedByComma: null,
    completionDate50PercentConfidence: null,
    agent: null,
  };

  const buildProjectWithStory = (stories: FieldOption[]): Project => ({
    ...projectWithoutStory,
    story: {
      name: STORY_FIELD_NAME,
      fieldId: 'PVTSSF_story',
      databaseId: 42,
      stories,
      workflowManagementStory: {
        id:
          stories.find((s) => s.name === 'regular / workflow management')?.id ??
          'opt_wfm',
        name: 'regular / workflow management',
      },
    },
  });

  const createUseCase = (
    existingFieldNames: string[],
    project: Project,
    agentDefaultRepository: Pick<
      AgentDefaultRepository,
      'setAgentFieldDefault'
    > | null = null,
  ) => {
    const projectRepository =
      mock<
        Pick<
          ProjectRepository,
          | 'getByUrl'
          | 'listFieldNames'
          | 'createField'
          | 'updateStoryList'
          | 'updateAgentList'
          | 'updateNextActionHourList'
        >
      >();
    projectRepository.getByUrl.mockResolvedValue(project);
    projectRepository.listFieldNames.mockResolvedValue(existingFieldNames);
    projectRepository.createField.mockResolvedValue(undefined);
    projectRepository.updateStoryList.mockResolvedValue([]);
    projectRepository.updateAgentList.mockResolvedValue([]);
    projectRepository.updateNextActionHourList.mockResolvedValue([]);
    return {
      projectRepository,
      useCase: new ProjectRequiredFieldCreateUseCase(
        projectRepository,
        agentDefaultRepository,
      ),
    };
  };

  it('should create every required field when the project has none of them', async () => {
    const { projectRepository, useCase } = createUseCase(
      ['Title', 'Assignees', 'Status'],
      projectWithoutStory,
    );

    await useCase.run({ projectUrl });

    const createdFieldNames = projectRepository.createField.mock.calls.map(
      (call) => call[1].name,
    );
    expect(createdFieldNames).toEqual([
      STORY_FIELD_NAME,
      NEXT_ACTION_DATE_FIELD_NAME,
      NEXT_ACTION_HOUR_FIELD_NAME,
      DEPENDED_ISSUE_URL_FIELD_NAME,
    ]);
  });

  it('should create nothing when the project already has every required field', async () => {
    const { projectRepository, useCase } = createUseCase(
      [
        'Title',
        'Status',
        'story',
        'nextactiondate',
        'nextactionhour',
        'Depended Issue URL separated by comma',
      ],
      projectWithoutStory,
    );

    await useCase.run({ projectUrl });

    expect(projectRepository.createField).not.toHaveBeenCalled();
  });

  it('should create only the missing fields', async () => {
    const { projectRepository, useCase } = createUseCase(
      ['Title', 'Status', 'Story', 'Next Action Date'],
      projectWithoutStory,
    );

    await useCase.run({ projectUrl });

    const createdFieldNames = projectRepository.createField.mock.calls.map(
      (call) => call[1].name,
    );
    expect(createdFieldNames).toEqual([
      NEXT_ACTION_HOUR_FIELD_NAME,
      DEPENDED_ISSUE_URL_FIELD_NAME,
    ]);
  });

  it('should create the story field with the standard story options including regular / inquiry', async () => {
    const { projectRepository, useCase } = createUseCase(
      ['Title', 'Status'],
      projectWithoutStory,
    );

    await useCase.run({ projectUrl });

    const storyCall = projectRepository.createField.mock.calls.find(
      (call) => call[1].name === STORY_FIELD_NAME,
    );
    expect(storyCall?.[1].dataType).toBe('SINGLE_SELECT');
    expect(storyCall?.[1].options.map((option) => option.name)).toEqual([
      'regular / NO STORY',
      'regular / inquiry',
      'regular / high priority',
      'regular / critical bug',
      'regular / workflow management',
      'regular / routine management',
      'regular / middle priority',
      'regular / minor priority',
      'regular / middle bug',
      'regular / minor bug',
      'regular / refactor',
      'regular / backlog',
    ]);
  });

  it('should create the critical bug option in RED directly after regular / high priority in the story field', async () => {
    const { projectRepository, useCase } = createUseCase(
      ['Title', 'Status'],
      projectWithoutStory,
    );

    await useCase.run({ projectUrl });

    const storyCall = projectRepository.createField.mock.calls.find(
      (call) => call[1].name === STORY_FIELD_NAME,
    );
    const options = storyCall?.[1].options ?? [];
    const highPriorityIndex = options.findIndex(
      (option) => option.name === 'regular / high priority',
    );
    expect(options[highPriorityIndex + 1]).toEqual({
      name: 'regular / critical bug',
      color: 'RED',
      description: '',
    });
  });

  it('should create the middle priority option in YELLOW and the minor priority option in BLUE in the story field', async () => {
    const { projectRepository, useCase } = createUseCase(
      ['Title', 'Status'],
      projectWithoutStory,
    );

    await useCase.run({ projectUrl });

    const storyCall = projectRepository.createField.mock.calls.find(
      (call) => call[1].name === STORY_FIELD_NAME,
    );
    const colorByName = (name: string) =>
      storyCall?.[1].options.find((option) => option.name === name)?.color;
    expect(colorByName('regular / middle priority')).toBe('YELLOW');
    expect(colorByName('regular / minor priority')).toBe('BLUE');
  });

  it('should create the next action hour field with the hour options from 0 to 23', async () => {
    const { projectRepository, useCase } = createUseCase(
      ['Title', 'Status'],
      projectWithoutStory,
    );

    await useCase.run({ projectUrl });

    const hourCall = projectRepository.createField.mock.calls.find(
      (call) => call[1].name === NEXT_ACTION_HOUR_FIELD_NAME,
    );
    expect(hourCall?.[1].dataType).toBe('SINGLE_SELECT');
    expect(hourCall?.[1].options.map((option) => option.name)).toEqual(
      Array.from({ length: 24 }, (_, index) => `${index}`),
    );
  });

  it('should create the depended issue url field as a text field', async () => {
    const { projectRepository, useCase } = createUseCase(
      ['Title', 'Status'],
      projectWithoutStory,
    );

    await useCase.run({ projectUrl });

    const dependedCall = projectRepository.createField.mock.calls.find(
      (call) => call[1].name === DEPENDED_ISSUE_URL_FIELD_NAME,
    );
    expect(dependedCall?.[1].dataType).toBe('TEXT');
    expect(dependedCall?.[1].options).toEqual([]);
  });

  it('should create the next action date field as a date field', async () => {
    const { projectRepository, useCase } = createUseCase(
      ['Title', 'Status'],
      projectWithoutStory,
    );

    await useCase.run({ projectUrl });

    const dateCall = projectRepository.createField.mock.calls.find(
      (call) => call[1].name === NEXT_ACTION_DATE_FIELD_NAME,
    );
    expect(dateCall?.[1].dataType).toBe('DATE');
    expect(dateCall?.[1].options).toEqual([]);
  });

  describe('reconcileStoryOptions', () => {
    const existingStoriesWithoutInquiry: FieldOption[] = [
      { id: 'opt1', name: 'regular / NO STORY', color: 'RED', description: '' },
      {
        id: 'opt2',
        name: 'regular / WORKFLOW BLOCKER',
        color: 'RED',
        description: '',
      },
      {
        id: 'opt3',
        name: 'regular / high priority',
        color: 'RED',
        description: '',
      },
      {
        id: 'opt4',
        name: 'regular / workflow management',
        color: 'YELLOW',
        description: '',
      },
      {
        id: 'opt5',
        name: 'regular / routine management',
        color: 'YELLOW',
        description: '',
      },
      {
        id: 'opt6',
        name: 'regular / middle bug',
        color: 'GRAY',
        description: '',
      },
      {
        id: 'opt7',
        name: 'regular / minor bug',
        color: 'GRAY',
        description: '',
      },
      {
        id: 'opt8',
        name: 'regular / refactor',
        color: 'GRAY',
        description: '',
      },
      { id: 'opt9', name: 'regular / backlog', color: 'GRAY', description: '' },
    ];

    const existingStoriesComplete: FieldOption[] = [
      { id: 'opt1', name: 'regular / NO STORY', color: 'RED', description: '' },
      {
        id: 'opt_inq',
        name: 'regular / inquiry',
        color: 'RED',
        description: '',
      },
      {
        id: 'opt3',
        name: 'regular / high priority',
        color: 'RED',
        description: '',
      },
      {
        id: 'opt_critical',
        name: 'regular / critical bug',
        color: 'RED',
        description: '',
      },
      {
        id: 'opt4',
        name: 'regular / workflow management',
        color: 'YELLOW',
        description: '',
      },
      {
        id: 'opt5',
        name: 'regular / routine management',
        color: 'YELLOW',
        description: '',
      },
      {
        id: 'opt_middle',
        name: 'regular / middle priority',
        color: 'YELLOW',
        description: '',
      },
      {
        id: 'opt_minor',
        name: 'regular / minor priority',
        color: 'BLUE',
        description: '',
      },
      {
        id: 'opt6',
        name: 'regular / middle bug',
        color: 'GRAY',
        description: '',
      },
      {
        id: 'opt7',
        name: 'regular / minor bug',
        color: 'GRAY',
        description: '',
      },
      {
        id: 'opt8',
        name: 'regular / refactor',
        color: 'GRAY',
        description: '',
      },
      { id: 'opt9', name: 'regular / backlog', color: 'GRAY', description: '' },
    ];

    it('should not call updateStoryList when story field does not exist on the project', async () => {
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        projectWithoutStory,
      );

      await useCase.run({ projectUrl });

      expect(projectRepository.updateStoryList).not.toHaveBeenCalled();
    });

    it('should not call updateStoryList when the board matches the required list and has no retired option', async () => {
      const project = buildProjectWithStory(existingStoriesComplete);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      expect(projectRepository.updateStoryList).not.toHaveBeenCalled();
    });

    it('should call updateStoryList when regular / inquiry is missing from the existing story field', async () => {
      const project = buildProjectWithStory(existingStoriesWithoutInquiry);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
    });

    it('should place regular / inquiry immediately after regular / NO STORY in the merged option list', async () => {
      const project = buildProjectWithStory(existingStoriesWithoutInquiry);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      const submittedOptions =
        projectRepository.updateStoryList.mock.calls[0][1];
      const names = submittedOptions.map((o) => o.name);
      const noStoryIndex = names.indexOf('regular / NO STORY');
      const inquiryIndex = names.indexOf('regular / inquiry');
      expect(inquiryIndex).toBe(noStoryIndex + 1);
    });

    it('should submit the new option without an id', async () => {
      const project = buildProjectWithStory(existingStoriesWithoutInquiry);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      const submittedOptions =
        projectRepository.updateStoryList.mock.calls[0][1];
      const inquiryOption = submittedOptions.find(
        (o) => o.name === 'regular / inquiry',
      );
      expect(inquiryOption?.id).toBeNull();
    });

    it('should add regular / critical bug in RED with a null id directly after regular / high priority when the board lacks it', async () => {
      const existingStoriesWithoutCriticalBug = existingStoriesComplete.filter(
        (o) => o.name !== 'regular / critical bug',
      );
      const project = buildProjectWithStory(existingStoriesWithoutCriticalBug);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
      const submittedOptions =
        projectRepository.updateStoryList.mock.calls[0][1];
      const highPriorityIndex = submittedOptions.findIndex(
        (o) => o.name === 'regular / high priority',
      );
      expect(submittedOptions[highPriorityIndex + 1]).toEqual({
        id: null,
        name: 'regular / critical bug',
        color: 'RED',
        description: '',
      });
      expect(submittedOptions).toHaveLength(
        existingStoriesWithoutCriticalBug.length + 1,
      );
    });

    it('should preserve the existing option ids in the merged list', async () => {
      const project = buildProjectWithStory(existingStoriesWithoutInquiry);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      const submittedOptions =
        projectRepository.updateStoryList.mock.calls[0][1];
      for (const original of existingStoriesWithoutInquiry.filter(
        (o) => o.name !== 'regular / WORKFLOW BLOCKER',
      )) {
        const submitted = submittedOptions.find(
          (o) => o.name === original.name,
        );
        expect(submitted?.id).toBe(original.id);
      }
    });

    it('should include extra options that are not in the required list and preserve their ids', async () => {
      const extraOption: FieldOption = {
        id: 'opt_extra',
        name: 'regular / special project',
        color: 'BLUE',
        description: '',
      };
      const storiesWithExtra = [...existingStoriesWithoutInquiry, extraOption];
      const project = buildProjectWithStory(storiesWithExtra);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      const submittedOptions =
        projectRepository.updateStoryList.mock.calls[0][1];
      const submittedExtra = submittedOptions.find(
        (o) => o.name === 'regular / special project',
      );
      expect(submittedExtra?.id).toBe('opt_extra');
    });

    it('should submit regular / inquiry with color RED', async () => {
      const project = buildProjectWithStory(existingStoriesWithoutInquiry);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      const submittedOptions =
        projectRepository.updateStoryList.mock.calls[0][1];
      const inquiryOption = submittedOptions.find(
        (o) => o.name === 'regular / inquiry',
      );
      expect(inquiryOption?.color).toBe('RED');
    });

    const storiesWithDescriptiveNoStoryAndInterleavedExtras: FieldOption[] = [
      {
        id: 'opt1',
        name: "regular / NO STORY; DON'T WORK ON THIS STORY, NEED TO SET STORY FIELD",
        color: 'RED',
        description: '',
      },
      {
        id: 'opt_extra_a',
        name: 'acme / rebuild the billing screen',
        color: 'BLUE',
        description: '',
      },
      {
        id: 'opt2',
        name: 'regular / WORKFLOW BLOCKER',
        color: 'RED',
        description: '',
      },
      {
        id: 'opt_extra_b',
        name: 'acme / migrate the search index',
        color: 'GREEN',
        description: '',
      },
      {
        id: 'opt4',
        name: 'regular / workflow management',
        color: 'YELLOW',
        description: '',
      },
      {
        id: 'opt5',
        name: 'regular / routine management',
        color: 'YELLOW',
        description: '',
      },
      { id: 'opt9', name: 'regular / backlog', color: 'GRAY', description: '' },
    ];

    const runWithStories = async (stories: FieldOption[]) => {
      const project = buildProjectWithStory(stories);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      return projectRepository.updateStoryList.mock.calls[0]?.[1];
    };

    it('should treat an existing option whose name extends a required name as that required option', async () => {
      const submittedOptions = await runWithStories(
        storiesWithDescriptiveNoStoryAndInterleavedExtras,
      );

      const noStoryNames = (submittedOptions ?? [])
        .map((o) => o.name)
        .filter((name) => name.toLowerCase().includes('no story'));
      expect(noStoryNames).toEqual([
        "regular / NO STORY; DON'T WORK ON THIS STORY, NEED TO SET STORY FIELD",
      ]);
    });

    it('should add only the options that are genuinely absent', async () => {
      const submittedOptions = await runWithStories(
        storiesWithDescriptiveNoStoryAndInterleavedExtras,
      );

      const addedNames = (submittedOptions ?? [])
        .filter((o) => o.id === null)
        .map((o) => o.name);
      expect(addedNames).toEqual([
        'regular / inquiry',
        'regular / high priority',
        'regular / critical bug',
        'regular / middle priority',
        'regular / minor priority',
        'regular / middle bug',
        'regular / minor bug',
        'regular / refactor',
      ]);
    });

    it('should submit middle priority with color YELLOW and minor priority with color BLUE', async () => {
      const project = buildProjectWithStory(existingStoriesWithoutInquiry);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      const submittedOptions =
        projectRepository.updateStoryList.mock.calls[0][1];
      const colorByName = (name: string) =>
        submittedOptions.find((o) => o.name === name)?.color;
      expect(colorByName('regular / middle priority')).toBe('YELLOW');
      expect(colorByName('regular / minor priority')).toBe('BLUE');
    });

    it('should keep the relative order of every option that already exists', async () => {
      const submittedOptions = await runWithStories(
        storiesWithDescriptiveNoStoryAndInterleavedExtras,
      );

      const submittedNames = (submittedOptions ?? []).map((o) => o.name);
      const existingNamesInSubmittedOrder = submittedNames.filter((name) =>
        storiesWithDescriptiveNoStoryAndInterleavedExtras.some(
          (existing) => existing.name === name,
        ),
      );
      expect(existingNamesInSubmittedOrder).toEqual(
        storiesWithDescriptiveNoStoryAndInterleavedExtras
          .map((o) => o.name)
          .filter((name) => name !== 'regular / WORKFLOW BLOCKER'),
      );
    });

    it('should insert regular / inquiry directly below regular / NO STORY when extras are interleaved', async () => {
      const submittedOptions = await runWithStories(
        storiesWithDescriptiveNoStoryAndInterleavedExtras,
      );

      const submittedNames = (submittedOptions ?? []).map((o) => o.name);
      expect(submittedNames.indexOf('regular / inquiry')).toBe(
        submittedNames.indexOf(
          "regular / NO STORY; DON'T WORK ON THIS STORY, NEED TO SET STORY FIELD",
        ) + 1,
      );
    });

    it('should insert missing story options by color-order inversion count', async () => {
      const cases: Array<{
        name: string;
        stories: FieldOption[];
        expectedPositions: Record<string, number>;
        expectedExistingNames: string[];
      }> = [
        {
          name: 'board with interleaved colors A',
          stories: [
            {
              id: 'red-no-story',
              name: 'regular / NO STORY',
              color: 'RED',
              description: '',
            },
            {
              id: 'red-inquiry',
              name: 'regular / inquiry',
              color: 'RED',
              description: '',
            },
            {
              id: 'red-high',
              name: 'regular / high priority',
              color: 'RED',
              description: '',
            },
            {
              id: 'yellow-workflow',
              name: 'regular / workflow management',
              color: 'YELLOW',
              description: '',
            },
            {
              id: 'yellow-routine',
              name: 'regular / routine management',
              color: 'YELLOW',
              description: '',
            },
            {
              id: 'yellow-a',
              name: 'story / alpha',
              color: 'YELLOW',
              description: '',
            },
            {
              id: 'yellow-b',
              name: 'story / beta',
              color: 'YELLOW',
              description: '',
            },
            {
              id: 'blue-a',
              name: 'story / gamma',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'blue-b',
              name: 'story / delta',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'gray-a',
              name: 'story / epsilon',
              color: 'GRAY',
              description: '',
            },
            {
              id: 'gray-b',
              name: 'story / zeta',
              color: 'GRAY',
              description: '',
            },
          ],
          expectedPositions: {
            'regular / critical bug': 3,
            'regular / middle priority': 6,
            'regular / minor priority': 11,
          },
          expectedExistingNames: [
            'regular / NO STORY',
            'regular / inquiry',
            'regular / high priority',
            'regular / workflow management',
            'regular / routine management',
            'story / alpha',
            'story / beta',
            'story / gamma',
            'story / delta',
            'story / epsilon',
            'story / zeta',
          ],
        },
        {
          name: 'board with interleaved colors B',
          stories: [
            {
              id: 'red-no-story',
              name: 'regular / NO STORY',
              color: 'RED',
              description: '',
            },
            {
              id: 'gray-signal',
              name: 'story / eta',
              color: 'GRAY',
              description: '',
            },
            {
              id: 'red-inquiry',
              name: 'regular / inquiry',
              color: 'RED',
              description: '',
            },
            {
              id: 'red-high',
              name: 'regular / high priority',
              color: 'RED',
              description: '',
            },
            {
              id: 'yellow-routine',
              name: 'regular / routine management',
              color: 'YELLOW',
              description: '',
            },
            {
              id: 'yellow-workflow',
              name: 'regular / workflow management',
              color: 'YELLOW',
              description: '',
            },
            {
              id: 'yellow-bug',
              name: 'regular / middle bug',
              color: 'YELLOW',
              description: '',
            },
            {
              id: 'gray-minor-bug',
              name: 'regular / minor bug',
              color: 'GRAY',
              description: '',
            },
            {
              id: 'blue-refactor',
              name: 'regular / refactor',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'gray-backlog',
              name: 'regular / backlog',
              color: 'GRAY',
              description: '',
            },
          ],
          expectedPositions: {
            'regular / critical bug': 4,
            'regular / middle priority': 6,
            'regular / minor priority': 9,
          },
          expectedExistingNames: [
            'regular / NO STORY',
            'story / eta',
            'regular / inquiry',
            'regular / high priority',
            'regular / routine management',
            'regular / workflow management',
            'regular / middle bug',
            'regular / minor bug',
            'regular / refactor',
            'regular / backlog',
          ],
        },
        {
          name: 'board with only RED and GRAY options',
          stories: [
            {
              id: 'red-no-story',
              name: 'regular / NO STORY',
              color: 'RED',
              description: '',
            },
            {
              id: 'gray-backlog',
              name: 'regular / backlog',
              color: 'GRAY',
              description: '',
            },
          ],
          expectedPositions: { 'regular / middle priority': 6 },
          expectedExistingNames: ['regular / NO STORY', 'regular / backlog'],
        },
        {
          name: 'board with only GRAY options',
          stories: [
            {
              id: 'gray-backlog',
              name: 'regular / backlog',
              color: 'GRAY',
              description: '',
            },
          ],
          expectedPositions: { 'regular / NO STORY': 0 },
          expectedExistingNames: ['regular / backlog'],
        },
        {
          name: 'board with existing options out of color order',
          stories: [
            {
              id: 'red-no-story',
              name: 'regular / NO STORY',
              color: 'RED',
              description: '',
            },
            {
              id: 'blue-project',
              name: 'acme / project',
              color: 'BLUE',
              description: '',
            },
            {
              id: 'red-high',
              name: 'regular / high priority',
              color: 'RED',
              description: '',
            },
            {
              id: 'gray-backlog',
              name: 'regular / backlog',
              color: 'GRAY',
              description: '',
            },
            {
              id: 'yellow-workflow',
              name: 'regular / workflow management',
              color: 'YELLOW',
              description: '',
            },
          ],
          expectedPositions: {
            'regular / critical bug': 4,
            'regular / middle priority': 8,
            'regular / minor priority': 9,
          },
          expectedExistingNames: [
            'regular / NO STORY',
            'acme / project',
            'regular / high priority',
            'regular / backlog',
            'regular / workflow management',
          ],
        },
        {
          name: 'board with the NO STORY option after a GRAY option',
          stories: [
            {
              id: 'gray-backlog',
              name: 'regular / backlog',
              color: 'GRAY',
              description: '',
            },
            {
              id: 'red-no-story',
              name: 'regular / NO STORY',
              color: 'RED',
              description: '',
            },
          ],
          expectedPositions: {
            'regular / inquiry': 2,
            'regular / high priority': 3,
            'regular / critical bug': 4,
            'regular / workflow management': 5,
          },
          expectedExistingNames: ['regular / backlog', 'regular / NO STORY'],
        },
        {
          name: 'board with the NO STORY option between GRAY options',
          stories: [
            {
              id: 'gray-minor-bug',
              name: 'regular / minor bug',
              color: 'GRAY',
              description: '',
            },
            {
              id: 'red-no-story',
              name: 'regular / NO STORY',
              color: 'RED',
              description: '',
            },
            {
              id: 'gray-refactor',
              name: 'regular / refactor',
              color: 'GRAY',
              description: '',
            },
          ],
          expectedPositions: {
            'regular / inquiry': 2,
            'regular / high priority': 3,
            'regular / critical bug': 4,
            'regular / workflow management': 5,
            'regular / minor priority': 8,
          },
          expectedExistingNames: [
            'regular / minor bug',
            'regular / NO STORY',
            'regular / refactor',
          ],
        },
      ];

      for (const testCase of cases) {
        const submittedOptions = await runWithStories(testCase.stories);
        const submittedNames = (submittedOptions ?? []).map((o) => o.name);
        for (const [optionName, expectedIndex] of Object.entries(
          testCase.expectedPositions,
        )) {
          expect(submittedNames.indexOf(optionName)).toBe(expectedIndex);
        }
        expect(
          submittedNames.filter((optionName) =>
            testCase.expectedExistingNames.includes(optionName),
          ),
        ).toEqual(testCase.expectedExistingNames);
      }
    });

    describe('retired story option "regular / WORKFLOW BLOCKER"', () => {
      const retiredOptionName = 'regular / WORKFLOW BLOCKER';
      const storyFieldNames = [
        'Title',
        'Status',
        'Story',
        'Next Action Date',
        'Next Action Hour',
        'Depended Issue URL separated by comma',
      ];

      it('should not add the retired option to a board that lacks it', async () => {
        const boardWithoutInquiry = existingStoriesComplete.filter(
          (o) => o.name !== 'regular / inquiry',
        );
        const { projectRepository, useCase } = createUseCase(
          storyFieldNames,
          buildProjectWithStory(boardWithoutInquiry),
        );

        await useCase.run({ projectUrl });

        const submittedNames = projectRepository.updateStoryList.mock.calls
          .flatMap((call) => call[1])
          .map((o) => o.name);
        expect(submittedNames).toContain('regular / inquiry');
        expect(submittedNames).not.toContain(retiredOptionName);
      });

      it('should remove an existing retired option whatever its casing, spacing or punctuation', async () => {
        const retiredVariants = [
          'regular / WORKFLOW BLOCKER',
          'Regular / workflow blocker',
          'regular/workflow-blocker',
          'REGULAR  /  WORKFLOW (BLOCKER)',
        ];
        for (const variant of retiredVariants) {
          const board: FieldOption[] = [
            existingStoriesComplete[0],
            { id: 'opt_retired', name: variant, color: 'RED', description: '' },
            ...existingStoriesComplete.slice(1),
          ];
          const { projectRepository, useCase } = createUseCase(
            storyFieldNames,
            buildProjectWithStory(board),
          );

          await useCase.run({ projectUrl });

          expect(projectRepository.updateStoryList).toHaveBeenCalledTimes(1);
          const submittedNames =
            projectRepository.updateStoryList.mock.calls[0][1].map(
              (o) => o.name,
            );
          expect({
            variant,
            remaining: submittedNames.filter(
              (name) =>
                normalizeProjectFieldName(name) ===
                normalizeProjectFieldName(retiredOptionName),
            ),
          }).toEqual({ variant, remaining: [] });
        }
      });

      it('should keep an existing option whose name only starts with the retired name', async () => {
        const extraNames = [
          'regular / WORKFLOW BLOCKER extra',
          'regular / WORKFLOW BLOCKERS',
          'regular / workflow blocker (archived)',
        ];
        for (const extraName of extraNames) {
          const board: FieldOption[] = [
            ...existingStoriesComplete,
            {
              id: 'opt_prefix_extra',
              name: extraName,
              color: 'GRAY',
              description: '',
            },
          ];
          const { projectRepository, useCase } = createUseCase(
            storyFieldNames,
            buildProjectWithStory(board),
          );

          await useCase.run({ projectUrl });

          expect({
            extraName,
            updateCalls: projectRepository.updateStoryList.mock.calls.length,
          }).toEqual({ extraName, updateCalls: 0 });
        }
      });

      it('should keep id, name, color, description and order of every other option when the retired option is removed', async () => {
        const board: FieldOption[] = [
          existingStoriesComplete[0],
          {
            id: 'opt_retired',
            name: retiredOptionName,
            color: 'RED',
            description: 'retired description',
          },
          ...existingStoriesComplete.slice(1).map((o) => ({
            ...o,
            description: `description of ${o.id}`,
          })),
        ];
        const { projectRepository, useCase } = createUseCase(
          storyFieldNames,
          buildProjectWithStory(board),
        );

        await useCase.run({ projectUrl });

        const submittedOptions =
          projectRepository.updateStoryList.mock.calls[0][1];
        expect(
          submittedOptions.filter((o) => o.name !== retiredOptionName),
        ).toEqual(board.filter((o) => o.name !== retiredOptionName));
      });

      it('should keep id, name, color, description and order of every existing option when a missing option is added', async () => {
        const boardWithoutRetired = existingStoriesWithoutInquiry
          .filter((o) => o.name !== retiredOptionName)
          .map((o) => ({ ...o, description: `description of ${o.id}` }));
        const { projectRepository, useCase } = createUseCase(
          storyFieldNames,
          buildProjectWithStory(boardWithoutRetired),
        );

        await useCase.run({ projectUrl });

        const submittedOptions =
          projectRepository.updateStoryList.mock.calls[0][1];
        expect(submittedOptions.filter((o) => o.id !== null)).toEqual(
          boardWithoutRetired,
        );
      });
    });

    it('should preserve story options added to GitHub between the initial read and updateStoryList when reconcileStoryOptions re-fetches', async () => {
      const staleProject = buildProjectWithStory(existingStoriesWithoutInquiry);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        staleProject,
      );

      const concurrentlyAddedOption: FieldOption = {
        id: 'opt_concurrent',
        name: 'regular / concurrent project',
        color: 'BLUE',
        description: '',
      };
      const freshProject = buildProjectWithStory([
        ...existingStoriesWithoutInquiry,
        concurrentlyAddedOption,
      ]);

      projectRepository.getByUrl
        .mockResolvedValueOnce(staleProject)
        .mockResolvedValueOnce(staleProject)
        .mockResolvedValueOnce(freshProject);

      await useCase.run({ projectUrl });

      const submittedOptions =
        projectRepository.updateStoryList.mock.calls[0][1];
      const submittedNames = submittedOptions.map((o) => o.name);
      expect(submittedNames).toContain('regular / concurrent project');
    });
  });

  describe('reconcileNextActionHourOptions', () => {
    const allHourOptions: FieldOption[] = Array.from(
      { length: 24 },
      (_, index) => ({
        id: `opt_hour_${index}`,
        name: `${index}`,
        color: 'GRAY' as const,
        description: '',
      }),
    );

    const hoursWithoutZero: FieldOption[] = Array.from(
      { length: 23 },
      (_, index) => ({
        id: `opt_hour_${index + 1}`,
        name: `${index + 1}`,
        color: 'GRAY' as const,
        description: '',
      }),
    );

    const buildProjectWithNextActionHour = (
      options: FieldOption[],
    ): Project => ({
      ...projectWithoutStory,
      nextActionHour: {
        name: NEXT_ACTION_HOUR_FIELD_NAME,
        fieldId: 'PVTSSF_hour',
        options,
      },
    });

    it('should not call updateNextActionHourList when nextActionHour field does not exist on the project', async () => {
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        projectWithoutStory,
      );

      await useCase.run({ projectUrl });

      expect(projectRepository.updateNextActionHourList).not.toHaveBeenCalled();
    });

    it('should not call updateNextActionHourList when all hour options 0 to 23 are already present', async () => {
      const project = buildProjectWithNextActionHour(allHourOptions);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      expect(projectRepository.updateNextActionHourList).not.toHaveBeenCalled();
    });

    it('should call updateNextActionHourList when option 0 is missing from the existing nextActionHour field', async () => {
      const project = buildProjectWithNextActionHour(hoursWithoutZero);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      expect(projectRepository.updateNextActionHourList).toHaveBeenCalledTimes(
        1,
      );
    });

    it('should submit option 0 without an id', async () => {
      const project = buildProjectWithNextActionHour(hoursWithoutZero);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      const submittedOptions =
        projectRepository.updateNextActionHourList.mock.calls[0][1];
      const zeroOption = submittedOptions.find((o) => o.name === '0');
      expect(zeroOption?.id).toBeNull();
    });

    it('should preserve existing option ids when adding missing hour 0', async () => {
      const project = buildProjectWithNextActionHour(hoursWithoutZero);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      const submittedOptions =
        projectRepository.updateNextActionHourList.mock.calls[0][1];
      for (const original of hoursWithoutZero) {
        const submitted = submittedOptions.find(
          (o) => o.name === original.name,
        );
        expect(submitted?.id).toBe(original.id);
      }
    });

    it('should submit options sorted numerically from 0 to 23', async () => {
      const project = buildProjectWithNextActionHour(hoursWithoutZero);
      const { projectRepository, useCase } = createUseCase(
        [
          'Title',
          'Status',
          'Story',
          'Next Action Date',
          'Next Action Hour',
          'Depended Issue URL separated by comma',
        ],
        project,
      );

      await useCase.run({ projectUrl });

      const submittedOptions =
        projectRepository.updateNextActionHourList.mock.calls[0][1];
      expect(submittedOptions.map((o) => o.name)).toEqual(
        Array.from({ length: 24 }, (_, i) => `${i}`),
      );
    });
  });

  describe('reconcileAgentOptions', () => {
    const buildProjectWithAgent = (
      existingOptions: { id: string; name: string }[],
    ): Project => ({
      ...projectWithoutStory,
      agent: {
        name: 'Agent',
        fieldId: 'agent-field-id',
        options: existingOptions.map((o) => ({
          ...o,
          color: 'GRAY' as const,
          description: '',
        })),
      },
    });

    it('adds missing agent names as GRAY options and calls updateAgentList', async () => {
      const project = buildProjectWithAgent([{ id: 'opt-impl', name: 'impl' }]);
      const { projectRepository, useCase } = createUseCase([], project);

      await useCase.reconcileAgentOptions(project, ['impl', 'chore']);

      expect(projectRepository.updateAgentList).toHaveBeenCalledWith(
        project,
        expect.arrayContaining([
          expect.objectContaining({ id: 'opt-impl', name: 'impl' }),
          expect.objectContaining({ id: null, name: 'chore', color: 'GRAY' }),
        ]),
      );
    });

    it('does not call updateAgentList when all agents already exist', async () => {
      const project = buildProjectWithAgent([
        { id: 'opt-impl', name: 'impl' },
        { id: 'opt-chore', name: 'chore' },
      ]);
      const { projectRepository, useCase } = createUseCase([], project);

      await useCase.reconcileAgentOptions(project, ['impl', 'chore']);

      expect(projectRepository.updateAgentList).not.toHaveBeenCalled();
    });

    it('does not call updateAgentList when agentNames is null', async () => {
      const project = buildProjectWithAgent([]);
      const { projectRepository, useCase } = createUseCase([], project);

      await useCase.reconcileAgentOptions(project, null);

      expect(projectRepository.updateAgentList).not.toHaveBeenCalled();
    });

    it('removes agents not in agentNames by calling updateAgentList without them', async () => {
      const project = buildProjectWithAgent([
        { id: 'opt-impl', name: 'impl' },
        { id: 'opt-old', name: 'old-agent' },
        { id: 'opt-chore', name: 'chore' },
      ]);
      const { projectRepository, useCase } = createUseCase([], project);

      await useCase.reconcileAgentOptions(project, ['impl', 'chore']);

      expect(projectRepository.updateAgentList).toHaveBeenCalledWith(project, [
        expect.objectContaining({ id: 'opt-impl', name: 'impl' }),
        expect.objectContaining({ id: 'opt-chore', name: 'chore' }),
      ]);
    });

    it('reorders agents to match agentNames order when order differs', async () => {
      const project = buildProjectWithAgent([
        { id: 'opt-chore', name: 'chore' },
        { id: 'opt-impl', name: 'impl' },
      ]);
      const { projectRepository, useCase } = createUseCase([], project);

      await useCase.reconcileAgentOptions(project, ['impl', 'chore']);

      expect(projectRepository.updateAgentList).toHaveBeenCalledWith(project, [
        expect.objectContaining({ id: 'opt-impl', name: 'impl' }),
        expect.objectContaining({ id: 'opt-chore', name: 'chore' }),
      ]);
    });

    it('calls createField with AGENT_FIELD_NAME and initial agents when project has no agent field', async () => {
      const { projectRepository, useCase } = createUseCase(
        [],
        projectWithoutStory,
      );

      await useCase.reconcileAgentOptions(projectWithoutStory, [
        'impl',
        'chore',
      ]);

      expect(projectRepository.updateAgentList).not.toHaveBeenCalled();
      expect(projectRepository.createField).toHaveBeenCalledWith(
        projectWithoutStory,
        {
          name: AGENT_FIELD_NAME,
          dataType: 'SINGLE_SELECT',
          options: [
            { name: 'impl', color: 'GRAY', description: '' },
            { name: 'chore', color: 'GRAY', description: '' },
          ],
        },
      );
    });

    describe('defaultAgentName', () => {
      const buildProjectWithAgent = (
        existingOptions: { id: string; name: string }[],
      ): Project => ({
        ...projectWithoutStory,
        agent: {
          name: 'Agent',
          fieldId: 'agent-field-id',
          options: existingOptions.map((o) => ({
            ...o,
            color: 'GRAY' as const,
            description: '',
          })),
        },
      });

      it('calls setAgentFieldDefault with the latest project and agent name when defaultAgentName matches an agent in the list', async () => {
        const project = buildProjectWithAgent([
          { id: 'opt-dev', name: 'developer' },
          { id: 'opt-chore', name: 'chore' },
        ]);
        const agentDefaultRepository =
          mock<Pick<AgentDefaultRepository, 'setAgentFieldDefault'>>();
        agentDefaultRepository.setAgentFieldDefault.mockResolvedValue(
          undefined,
        );
        const { projectRepository, useCase } = createUseCase(
          [],
          project,
          agentDefaultRepository,
        );
        const latestProject = buildProjectWithAgent([
          { id: 'opt-dev', name: 'developer' },
          { id: 'opt-chore', name: 'chore' },
        ]);
        projectRepository.getByUrl.mockResolvedValue(latestProject);

        await useCase.reconcileAgentOptions(
          project,
          ['developer', 'chore'],
          'developer',
        );

        expect(
          agentDefaultRepository.setAgentFieldDefault,
        ).toHaveBeenCalledWith(latestProject, 'developer');
      });

      it('does not call setAgentFieldDefault when defaultAgentName is not in the agent list', async () => {
        const project = buildProjectWithAgent([
          { id: 'opt-dev', name: 'developer' },
          { id: 'opt-chore', name: 'chore' },
        ]);
        const agentDefaultRepository =
          mock<Pick<AgentDefaultRepository, 'setAgentFieldDefault'>>();
        const { useCase } = createUseCase([], project, agentDefaultRepository);

        await useCase.reconcileAgentOptions(
          project,
          ['developer', 'chore'],
          'unknown-agent',
        );

        expect(
          agentDefaultRepository.setAgentFieldDefault,
        ).not.toHaveBeenCalled();
      });

      it('does not call setAgentFieldDefault when agentDefaultRepository is null', async () => {
        const project = buildProjectWithAgent([
          { id: 'opt-dev', name: 'developer' },
          { id: 'opt-chore', name: 'chore' },
        ]);
        const agentDefaultRepository =
          mock<Pick<AgentDefaultRepository, 'setAgentFieldDefault'>>();
        const { useCase } = createUseCase([], project, null);

        await useCase.reconcileAgentOptions(
          project,
          ['developer', 'chore'],
          'developer',
        );

        expect(
          agentDefaultRepository.setAgentFieldDefault,
        ).not.toHaveBeenCalled();
      });

      it('calls setAgentFieldDefault even when no list update was needed', async () => {
        const project = buildProjectWithAgent([
          { id: 'opt-dev', name: 'developer' },
          { id: 'opt-chore', name: 'chore' },
        ]);
        const agentDefaultRepository =
          mock<Pick<AgentDefaultRepository, 'setAgentFieldDefault'>>();
        agentDefaultRepository.setAgentFieldDefault.mockResolvedValue(
          undefined,
        );
        const { projectRepository, useCase } = createUseCase(
          [],
          project,
          agentDefaultRepository,
        );
        projectRepository.getByUrl.mockResolvedValue(project);

        await useCase.reconcileAgentOptions(
          project,
          ['developer', 'chore'],
          'developer',
        );

        expect(projectRepository.updateAgentList).not.toHaveBeenCalled();
        expect(
          agentDefaultRepository.setAgentFieldDefault,
        ).toHaveBeenCalledWith(project, 'developer');
      });
    });
  });
});
