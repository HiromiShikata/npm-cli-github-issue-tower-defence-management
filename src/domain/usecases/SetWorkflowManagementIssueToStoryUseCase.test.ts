import { mock } from 'jest-mock-extended';
import { SetWorkflowManagementIssueToStoryUseCase } from './SetWorkflowManagementIssueToStoryUseCase';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';
import { isTransientApiError } from './isTransientApiError';

describe('SetWorkflowManagementIssueToStoryUseCase', () => {
  const mockIssueRepository = mock<IssueRepository>();

  const basicProject: Project = {
    ...mock<Project>(),
    story: {
      name: 'Story Field',
      fieldId: 'storyFieldId',
      databaseId: 123,
      stories: [
        {
          id: 'noStoryId',
          name: 'regular / NO STORY',
          color: 'GRAY',
          description: '',
        },
        {
          id: 'highPriorityId',
          name: 'regular / high priority',
          color: 'RED',
          description: '',
        },
        {
          id: 'middleBugId',
          name: 'regular / middle bug',
          color: 'ORANGE',
          description: '',
        },
        {
          id: 'workflowBoardId',
          name: 'workflow board',
          color: 'BLUE',
          description: '',
        },
      ],
      workflowManagementStory: {
        id: 'workflowManagementStoryId',
        name: 'workflow management',
      },
    },
  };

  const targetDate = new Date('2000-01-01T01:00:00Z');

  let useCase: SetWorkflowManagementIssueToStoryUseCase;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    useCase = new SetWorkflowManagementIssueToStoryUseCase(mockIssueRepository);
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    warnSpy.mockRestore();
  });

  describe('normalizeCandidate', () => {
    const testCases: { name: string; input: string; expected: string }[] = [
      {
        name: 'should lowercase and remove spaces',
        input: 'high priority',
        expected: 'highpriority',
      },
      {
        name: 'should remove hyphens',
        input: 'high-priority',
        expected: 'highpriority',
      },
      {
        name: 'should remove underscores',
        input: 'high_priority',
        expected: 'highpriority',
      },
      {
        name: 'should remove slashes',
        input: 'high/priority',
        expected: 'highpriority',
      },
      {
        name: 'should handle mixed separators',
        input: 'High-Priority_Now',
        expected: 'highprioritynow',
      },
    ];

    testCases.forEach(({ name, input, expected }) => {
      it(name, () => {
        expect(
          SetWorkflowManagementIssueToStoryUseCase.normalizeCandidate(input),
        ).toEqual(expected);
      });
    });
  });

  describe('run', () => {
    it.each([
      {
        name: 'transient-only failures',
        errors: [
          new Error('Something went wrong while executing your query on retry'),
          new Error('request failed due to a network error'),
        ],
        expectedTransient: true,
      },
      {
        name: 'mixed failures',
        errors: [
          new Error('Something went wrong while executing your query on retry'),
          new Error('Validation Failed'),
        ],
        expectedTransient: false,
      },
      {
        name: 'non-transient-only failures',
        errors: [
          new Error('Validation Failed'),
          new Error('Permission denied'),
        ],
        expectedTransient: false,
      },
    ])(
      'keeps wrapped failures for $name',
      async ({ errors, expectedTransient }) => {
        mockIssueRepository.get
          .mockRejectedValueOnce(errors[0])
          .mockRejectedValueOnce(errors[1]);
        const issue = {
          ...mock<Issue>(),
          url: 'https://github.com/example-org/example-repo/issues/1',
          labels: ['daily-routine'],
          story: null,
          state: 'OPEN' as const,
          isPr: false,
          nextActionDate: null,
          nextActionHour: null,
        };

        const rejection = await useCase
          .run({
            targetDates: [targetDate],
            project: basicProject,
            issues: [
              issue,
              {
                ...issue,
                url: 'https://github.com/example-org/example-repo/issues/2',
              },
            ],
            cacheUsed: false,
          })
          .catch((error: unknown) => error);

        expect(rejection).toBeInstanceOf(AggregateError);
        if (!(rejection instanceof AggregateError)) {
          throw new Error('Expected an AggregateError');
        }
        expect(rejection.errors).toHaveLength(errors.length);
        rejection.errors.forEach((error, index) => {
          expect(error).toBeInstanceOf(Error);
          if (!(error instanceof Error)) {
            throw new Error('Expected an Error');
          }
          expect(error.cause).toBe(errors[index]);
        });
        expect(isTransientApiError(rejection)).toBe(expectedTransient);
      },
    );

    it('should not throw when the target date list is empty', async () => {
      await expect(
        useCase.run({
          targetDates: [],
          project: basicProject,
          issues: [
            {
              ...mock<Issue>(),
              labels: ['daily-routine'],
              story: null,
              state: 'OPEN',
              isPr: false,
              nextActionDate: new Date('2000-01-01T00:00:00Z'),
              nextActionHour: null,
            },
          ],
          cacheUsed: false,
        }),
      ).resolves.toBeUndefined();
    });

    it('should do nothing when project has no story field', async () => {
      const projectWithoutStory: Project = { ...basicProject, story: null };

      await useCase.run({
        targetDates: [targetDate],
        project: projectWithoutStory,
        issues: [
          {
            ...mock<Issue>(),
            labels: ['story:high-priority'],
            story: null,
            state: 'OPEN',
            nextActionDate: null,
            nextActionHour: null,
            isPr: false,
          },
        ],
        cacheUsed: false,
      });

      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should map story label to matching story when cacheUsed is true', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue({ ...issue, story: null });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: true,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          issue,
          'highPriorityId',
        ],
      ]);
      expect(mockIssueRepository.removeLabel.mock.calls).toEqual([
        [issue, 'story:high-priority'],
      ]);
    });

    it('should map story label to matching story on non-minute-0 target date', async () => {
      const nonHourDate = new Date('2000-01-01T01:30:00Z');
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue({ ...issue, story: null });

      const promise = useCase.run({
        targetDates: [nonHourDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          issue,
          'highPriorityId',
        ],
      ]);
      expect(mockIssueRepository.removeLabel.mock.calls).toEqual([
        [issue, 'story:high-priority'],
      ]);
    });

    it('should map story:workflow-management label to workflow management story and remove label', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:workflow-management', 'other'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue({ ...issue, story: null });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          issue,
          'workflowManagementStoryId',
        ],
      ]);
      expect(mockIssueRepository.removeLabel.mock.calls).toEqual([
        [issue, 'story:workflow-management'],
      ]);
    });

    it('should map daily-routine label to workflow management story without removing label', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['daily-routine', 'other'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue({ ...issue, story: null });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          issue,
          'workflowManagementStoryId',
        ],
      ]);
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should map isPr issue to workflow management story without removing label', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['other'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: true,
      };
      mockIssueRepository.get.mockResolvedValue({ ...issue, story: null });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          issue,
          'workflowManagementStoryId',
        ],
      ]);
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should map story:high-priority label to regular / high priority story and remove label', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue({ ...issue, story: null });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          issue,
          'highPriorityId',
        ],
      ]);
      expect(mockIssueRepository.removeLabel.mock.calls).toEqual([
        [issue, 'story:high-priority'],
      ]);
    });

    it('should normalize label by removing underscores to match story option', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high_priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue({ ...issue, story: null });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          issue,
          'highPriorityId',
        ],
      ]);
      expect(mockIssueRepository.removeLabel.mock.calls).toEqual([
        [issue, 'story:high_priority'],
      ]);
    });

    it('should normalize label by removing hyphens to match story option with spaces', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:middle-bug'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue({ ...issue, story: null });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [{ ...basicProject, story: basicProject.story }, issue, 'middleBugId'],
      ]);
      expect(mockIssueRepository.removeLabel.mock.calls).toEqual([
        [issue, 'story:middle-bug'],
      ]);
    });

    it('should skip issue and create one notification issue when story:* label has no matching regular / ... option', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:routine-management'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        org: 'initech-medical',
        repo: 'initech-platform',
        url: 'https://github.com/initech-medical/initech-platform/issues/1445',
      };
      mockIssueRepository.searchIssue.mockResolvedValue([]);

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
      expect(mockIssueRepository.searchIssue.mock.calls).toEqual([
        [
          {
            owner: 'initech-medical',
            repositoryName: 'initech-platform',
            type: 'issue',
            state: 'open',
            title:
              'TDPM: story label "story:routine-management" has no matching "regular / routine-management" Story option',
          },
        ],
      ]);
      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledTimes(1);
      const createCall = mockIssueRepository.createNewIssue.mock.calls[0];
      expect(createCall[0]).toEqual('initech-medical');
      expect(createCall[1]).toEqual('initech-platform');
      expect(createCall[2]).toEqual(
        'TDPM: story label "story:routine-management" has no matching "regular / routine-management" Story option',
      );
      expect(createCall[3]).not.toContain('From: :robot:');
      expect(createCall[3]).toContain(
        'https://github.com/initech-medical/initech-platform/issues/1445',
      );
      expect(createCall[3]).toContain('story:routine-management');
      expect(createCall[4]).toEqual(['initech-medical']);
      expect(createCall[5]).toEqual([]);
    });

    it('should not create a duplicate notification issue when an open one already exists', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:routine-management'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        org: 'initech-medical',
        repo: 'initech-platform',
        url: 'https://github.com/initech-medical/initech-platform/issues/1445',
      };
      mockIssueRepository.searchIssue.mockResolvedValue([
        {
          url: 'https://github.com/initech-medical/initech-platform/issues/9999',
          title:
            'TDPM: story label "story:routine-management" has no matching "regular / routine-management" Story option',
          number: '9999',
        },
      ]);

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
      expect(mockIssueRepository.searchIssue).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
    });

    it('should skip issue and notify when story option does not start with regular / ', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:workflow-board'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        org: 'initech-medical',
        repo: 'initech-platform',
        url: 'https://github.com/initech-medical/initech-platform/issues/1500',
      };
      mockIssueRepository.searchIssue.mockResolvedValue([]);

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.createNewIssue.mock.calls[0][2]).toEqual(
        'TDPM: story label "story:workflow-board" has no matching "regular / workflow-board" Story option',
      );
    });

    it('should continue processing remaining issues after an unmatched label', async () => {
      const unmatchedIssue: Issue = {
        ...mock<Issue>(),
        labels: ['story:routine-management'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        org: 'initech-medical',
        repo: 'initech-platform',
        url: 'https://github.com/initech-medical/initech-platform/issues/1445',
      };
      const matchedIssue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.searchIssue.mockResolvedValue([]);
      mockIssueRepository.get.mockImplementation(async (issueUrl: string) => {
        if (issueUrl === matchedIssue.url) {
          return { ...matchedIssue, story: null };
        }
        return null;
      });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [unmatchedIssue, matchedIssue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.createNewIssue).toHaveBeenCalledTimes(1);
      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          matchedIssue,
          'highPriorityId',
        ],
      ]);
      expect(mockIssueRepository.removeLabel.mock.calls).toEqual([
        [matchedIssue, 'story:high-priority'],
      ]);
    });

    it('should skip issue that already has a story assigned', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: 'regular / NO STORY',
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };

      await useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });

      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should skip CLOSED issue', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'CLOSED',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };

      await useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });

      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should skip issue with nextActionDate in the future', async () => {
      const futureDate = new Date('2000-01-02T00:00:00Z');
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: futureDate,
        nextActionHour: null,
        isPr: false,
      };

      await useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });

      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should skip issue with nextActionHour set', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: 9,
        isPr: false,
      };

      await useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });

      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should process multiple eligible issues', async () => {
      const issue1: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        url: 'https://github.com/user/repo/issues/1',
      };
      const issue2: Issue = {
        ...mock<Issue>(),
        labels: ['story:middle-bug'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        url: 'https://github.com/user/repo/issues/2',
      };
      mockIssueRepository.get.mockImplementation(async (issueUrl: string) => {
        if (issueUrl === issue1.url) {
          return { ...issue1, story: null };
        }
        if (issueUrl === issue2.url) {
          return { ...issue2, story: null };
        }
        return null;
      });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue1, issue2],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          issue1,
          'highPriorityId',
        ],
        [{ ...basicProject, story: basicProject.story }, issue2, 'middleBugId'],
      ]);
      expect(mockIssueRepository.removeLabel.mock.calls).toEqual([
        [issue1, 'story:high-priority'],
        [issue2, 'story:middle-bug'],
      ]);
    });

    it('should not overwrite Story via the workflow management branch when the live re-read shows a Story was already set since the snapshot was taken', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:workflow-management', 'other'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue({
        ...issue,
        story: 'regular / high priority',
      });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.get.mock.calls).toEqual([
        [issue.url, basicProject],
      ]);
      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should log a console.warn naming the changed field via the workflow management branch when the live re-read shows a Story was already set since the snapshot was taken', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:workflow-management', 'other'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue({
        ...issue,
        story: 'regular / high priority',
      });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(warnSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(
        warnSpy.mock.calls.some((call: unknown[]) => {
          const message = call[0];
          return (
            typeof message === 'string' &&
            message.includes('story changed from')
          );
        }),
      ).toBe(true);
      expect(
        warnSpy.mock.calls.every((call: unknown[]) => {
          const message = call[0];
          return typeof message === 'string' && message.includes(issue.url);
        }),
      ).toBe(true);
    });

    it('should not write via the workflow management branch when the live re-read returns null (issue not found)', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:workflow-management', 'other'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue(null);

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.get.mock.calls).toEqual([
        [issue.url, basicProject],
      ]);
      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should log a console.warn naming the project removal via the workflow management branch when the live re-read returns null (issue not found)', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:workflow-management', 'other'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue(null);

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(warnSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(
        warnSpy.mock.calls.some((call: unknown[]) => {
          const message = call[0];
          return (
            typeof message === 'string' &&
            message.includes('is no longer on project')
          );
        }),
      ).toBe(true);
      expect(
        warnSpy.mock.calls.every((call: unknown[]) => {
          const message = call[0];
          return typeof message === 'string' && message.includes(issue.url);
        }),
      ).toBe(true);
    });

    it('should not write and should re-throw as AggregateError via the workflow management branch when the live re-read rejects', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:workflow-management', 'other'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockRejectedValue(new Error('network error'));

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      const rejection = expect(promise).rejects.toBeInstanceOf(AggregateError);
      await jest.runAllTimersAsync();
      await rejection;

      expect(mockIssueRepository.get.mock.calls).toEqual([
        [issue.url, basicProject],
      ]);
      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should process the remaining workflow-management issue and collect the rejection into the thrown AggregateError when the live re-read rejects for one issue among several', async () => {
      const failingIssue: Issue = {
        ...mock<Issue>(),
        labels: ['story:workflow-management', 'other'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        url: 'https://github.com/user/repo/issues/1',
      };
      const succeedingIssue: Issue = {
        ...mock<Issue>(),
        labels: ['daily-routine'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        url: 'https://github.com/user/repo/issues/2',
      };
      const rejectionError = new Error('network error');
      mockIssueRepository.get.mockImplementation(async (issueUrl: string) => {
        if (issueUrl === failingIssue.url) {
          throw rejectionError;
        }
        if (issueUrl === succeedingIssue.url) {
          return { ...succeedingIssue, story: null };
        }
        return null;
      });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [failingIssue, succeedingIssue],
        cacheUsed: false,
      });
      promise.catch(() => {});
      await jest.runAllTimersAsync();

      let caughtError: unknown;
      try {
        await promise;
      } catch (error) {
        caughtError = error;
      }

      expect(caughtError).toBeInstanceOf(AggregateError);
      if (caughtError instanceof AggregateError) {
        expect(caughtError.errors).toHaveLength(1);
        const wrappedError: unknown = caughtError.errors[0];
        if (!(wrappedError instanceof Error)) {
          throw new Error('Expected wrappedError to be an Error instance');
        }
        expect(wrappedError.message).toBe(
          `Failed to re-read the live Story value before writing the workflow-management Story. issueUrl: ${failingIssue.url}: ${rejectionError.message}`,
        );
        expect(wrappedError.cause).toBe(rejectionError);
      } else {
        throw caughtError;
      }
      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          succeedingIssue,
          'workflowManagementStoryId',
        ],
      ]);
    });

    it('should not overwrite Story via the matched story label branch when the live re-read shows a Story was already set since the snapshot was taken', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue({
        ...issue,
        story: 'regular / middle bug',
      });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.get.mock.calls).toEqual([
        [issue.url, basicProject],
      ]);
      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should log a console.warn naming the changed field via the matched story label branch when the live re-read shows a Story was already set since the snapshot was taken', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue({
        ...issue,
        story: 'regular / middle bug',
      });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(warnSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(
        warnSpy.mock.calls.some((call: unknown[]) => {
          const message = call[0];
          return (
            typeof message === 'string' &&
            message.includes('story changed from')
          );
        }),
      ).toBe(true);
      expect(
        warnSpy.mock.calls.every((call: unknown[]) => {
          const message = call[0];
          return typeof message === 'string' && message.includes(issue.url);
        }),
      ).toBe(true);
    });

    it('should not write via the matched story label branch when the live re-read returns null (issue not found)', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue(null);

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.get.mock.calls).toEqual([
        [issue.url, basicProject],
      ]);
      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should log a console.warn naming the project removal via the matched story label branch when the live re-read returns null (issue not found)', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockResolvedValue(null);

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(warnSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(
        warnSpy.mock.calls.some((call: unknown[]) => {
          const message = call[0];
          return (
            typeof message === 'string' &&
            message.includes('is no longer on project')
          );
        }),
      ).toBe(true);
      expect(
        warnSpy.mock.calls.every((call: unknown[]) => {
          const message = call[0];
          return typeof message === 'string' && message.includes(issue.url);
        }),
      ).toBe(true);
    });

    it('should not write and should re-throw as AggregateError via the matched story label branch when the live re-read rejects', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
      };
      mockIssueRepository.get.mockRejectedValue(new Error('network error'));

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      const rejection = expect(promise).rejects.toBeInstanceOf(AggregateError);
      await jest.runAllTimersAsync();
      await rejection;

      expect(mockIssueRepository.get.mock.calls).toEqual([
        [issue.url, basicProject],
      ]);
      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('should process the remaining matched-story-label issue and collect the rejection into the thrown AggregateError when the live re-read rejects for one issue among several', async () => {
      const failingIssue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        url: 'https://github.com/user/repo/issues/1',
      };
      const succeedingIssue: Issue = {
        ...mock<Issue>(),
        labels: ['story:middle-bug'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        url: 'https://github.com/user/repo/issues/2',
      };
      const rejectionError = new Error('network error');
      mockIssueRepository.get.mockImplementation(async (issueUrl: string) => {
        if (issueUrl === failingIssue.url) {
          throw rejectionError;
        }
        if (issueUrl === succeedingIssue.url) {
          return { ...succeedingIssue, story: null };
        }
        return null;
      });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [failingIssue, succeedingIssue],
        cacheUsed: false,
      });
      promise.catch(() => {});
      await jest.runAllTimersAsync();

      let caughtError: unknown;
      try {
        await promise;
      } catch (error) {
        caughtError = error;
      }

      expect(caughtError).toBeInstanceOf(AggregateError);
      if (caughtError instanceof AggregateError) {
        expect(caughtError.errors).toHaveLength(1);
        const wrappedError: unknown = caughtError.errors[0];
        if (!(wrappedError instanceof Error)) {
          throw new Error('Expected wrappedError to be an Error instance');
        }
        expect(wrappedError.message).toBe(
          `Failed to re-read the live Story value before writing the matched-story-label Story. issueUrl: ${failingIssue.url}: ${rejectionError.message}`,
        );
        expect(wrappedError.cause).toBe(rejectionError);
      } else {
        throw caughtError;
      }
      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          succeedingIssue,
          'middleBugId',
        ],
      ]);
    });

    it('should collect failures from both the workflow-management branch and the matched-story-label branch into one AggregateError', async () => {
      const failingWorkflowIssue: Issue = {
        ...mock<Issue>(),
        labels: ['story:workflow-management', 'other'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        url: 'https://github.com/user/repo/issues/1',
      };
      const failingMatchedStoryIssue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        url: 'https://github.com/user/repo/issues/2',
      };
      const workflowRejectionError = new Error('workflow branch network error');
      const matchedStoryRejectionError = new Error(
        'matched story branch network error',
      );
      mockIssueRepository.get.mockImplementation(async (issueUrl: string) => {
        if (issueUrl === failingWorkflowIssue.url) {
          throw workflowRejectionError;
        }
        if (issueUrl === failingMatchedStoryIssue.url) {
          throw matchedStoryRejectionError;
        }
        return null;
      });

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [failingWorkflowIssue, failingMatchedStoryIssue],
        cacheUsed: false,
      });
      promise.catch(() => {});
      await jest.runAllTimersAsync();

      let caughtError: unknown;
      try {
        await promise;
      } catch (error) {
        caughtError = error;
      }

      expect(caughtError).toBeInstanceOf(AggregateError);
      if (caughtError instanceof AggregateError) {
        expect(caughtError.errors).toHaveLength(2);
        const wrappedWorkflowError: unknown = caughtError.errors[0];
        const wrappedMatchedStoryError: unknown = caughtError.errors[1];
        if (!(wrappedWorkflowError instanceof Error)) {
          throw new Error(
            'Expected wrappedWorkflowError to be an Error instance',
          );
        }
        if (!(wrappedMatchedStoryError instanceof Error)) {
          throw new Error(
            'Expected wrappedMatchedStoryError to be an Error instance',
          );
        }
        expect(wrappedWorkflowError.message).toBe(
          `Failed to re-read the live Story value before writing the workflow-management Story. issueUrl: ${failingWorkflowIssue.url}: ${workflowRejectionError.message}`,
        );
        expect(wrappedWorkflowError.cause).toBe(workflowRejectionError);
        expect(wrappedMatchedStoryError.message).toBe(
          `Failed to re-read the live Story value before writing the matched-story-label Story. issueUrl: ${failingMatchedStoryIssue.url}: ${matchedStoryRejectionError.message}`,
        );
        expect(wrappedMatchedStoryError.cause).toBe(matchedStoryRejectionError);
      } else {
        throw caughtError;
      }
      expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
    });

    it('writes the live issue with the resolved project item ID, not the snapshot issue with the placeholder project item ID, via the workflow management branch when the Story check reports current', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:workflow-management', 'other'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        url: 'https://github.com/user/repo/issues/1',
        itemId: 'placeholder-item-id',
      };
      const liveIssue: Issue = { ...issue, itemId: 'resolved-item-id' };
      mockIssueRepository.get.mockResolvedValue(liveIssue);

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          liveIssue,
          'workflowManagementStoryId',
        ],
      ]);
    });

    it('writes the live issue with the resolved project item ID, not the snapshot issue with the placeholder project item ID, via the matched story label branch when the Story check reports current', async () => {
      const issue: Issue = {
        ...mock<Issue>(),
        labels: ['story:high-priority'],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
        isPr: false,
        url: 'https://github.com/user/repo/issues/2',
        itemId: 'placeholder-item-id',
      };
      const liveIssue: Issue = { ...issue, itemId: 'resolved-item-id' };
      mockIssueRepository.get.mockResolvedValue(liveIssue);

      const promise = useCase.run({
        targetDates: [targetDate],
        project: basicProject,
        issues: [issue],
        cacheUsed: false,
      });
      await jest.runAllTimersAsync();
      await promise;

      expect(mockIssueRepository.updateStory.mock.calls).toEqual([
        [
          { ...basicProject, story: basicProject.story },
          liveIssue,
          'highPriorityId',
        ],
      ]);
    });

    describe('stale project item isolation and failure aggregation (issue #2789)', () => {
      const buildWorkflowIssue = (url: string, itemId: string): Issue => ({
        ...mock<Issue>(),
        url,
        itemId,
        isPr: true,
        labels: [],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
      });
      const buildWorkflowLabelIssue = (url: string, itemId: string): Issue => ({
        ...mock<Issue>(),
        url,
        itemId,
        isPr: false,
        labels: [
          SetWorkflowManagementIssueToStoryUseCase.WORKFLOW_MANAGEMENT_LABEL,
          'other',
        ],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
      });
      const mockGetToMirrorSnapshot = (issues: Issue[]) => {
        mockIssueRepository.get.mockImplementation(async (url) => {
          const found = issues.find((issue) => issue.url === url);
          return found ? { ...found } : null;
        });
      };

      it('skips an issue whose updateStory call fails with StaleProjectItemError, logging it via console.warn with the issue url and stale item id, while the other issue in the same run is still processed', async () => {
        const staleIssue = buildWorkflowIssue(
          'https://github.com/o/r/issues/901',
          'item-stale-1',
        );
        const okIssue = buildWorkflowIssue(
          'https://github.com/o/r/issues/902',
          'item-ok-1',
        );
        mockGetToMirrorSnapshot([staleIssue, okIssue]);
        mockIssueRepository.updateStory.mockImplementation(
          async (_project, issue) => {
            if (issue.url === staleIssue.url) {
              throw new StaleProjectItemError(staleIssue.itemId);
            }
          },
        );

        const promise = useCase.run({
          targetDates: [targetDate],
          project: basicProject,
          issues: [staleIssue, okIssue],
          cacheUsed: false,
        });
        await jest.runAllTimersAsync();
        await promise;

        expect(mockIssueRepository.updateStory.mock.calls).toEqual([
          [
            { ...basicProject, story: basicProject.story },
            staleIssue,
            'workflowManagementStoryId',
          ],
          [
            { ...basicProject, story: basicProject.story },
            okIssue,
            'workflowManagementStoryId',
          ],
        ]);
        expect(
          warnSpy.mock.calls.some((call: unknown[]) =>
            call.some(
              (arg) => typeof arg === 'string' && arg.includes(staleIssue.url),
            ),
          ),
        ).toBe(true);
        expect(
          warnSpy.mock.calls.some((call: unknown[]) =>
            call.some(
              (arg) =>
                typeof arg === 'string' && arg.includes(staleIssue.itemId),
            ),
          ),
        ).toBe(true);
      });

      it('collects a non-stale error from one issue, still processes the other issue, and surfaces one rejection naming the failing issue and the underlying error', async () => {
        const failingIssue = buildWorkflowIssue(
          'https://github.com/o/r/issues/903',
          'item-fail-1',
        );
        const okIssue = buildWorkflowIssue(
          'https://github.com/o/r/issues/904',
          'item-ok-2',
        );
        mockGetToMirrorSnapshot([failingIssue, okIssue]);
        const underlyingError = new Error('GitHub API rate limit exceeded');
        mockIssueRepository.updateStory.mockImplementation(
          async (_project, issue) => {
            if (issue.url === failingIssue.url) {
              throw underlyingError;
            }
          },
        );

        const promise = useCase.run({
          targetDates: [targetDate],
          project: basicProject,
          issues: [failingIssue, okIssue],
          cacheUsed: false,
        });
        promise.catch(() => {});
        await jest.runAllTimersAsync();
        let caughtError: unknown;
        try {
          await promise;
        } catch (error) {
          caughtError = error;
        }

        if (!(caughtError instanceof Error)) {
          throw new Error('Expected run() to reject with an Error instance');
        }
        expect(caughtError.message).toContain(failingIssue.url);
        expect(caughtError.message).toContain(underlyingError.message);
        expect(mockIssueRepository.updateStory.mock.calls).toEqual([
          [
            { ...basicProject, story: basicProject.story },
            failingIssue,
            'workflowManagementStoryId',
          ],
          [
            { ...basicProject, story: basicProject.story },
            okIssue,
            'workflowManagementStoryId',
          ],
        ]);
      });

      it('resolves normally when no exception occurs (no-op regression check)', async () => {
        const issueA = buildWorkflowIssue(
          'https://github.com/o/r/issues/905',
          'item-a-1',
        );
        const issueB = buildWorkflowIssue(
          'https://github.com/o/r/issues/906',
          'item-b-1',
        );
        mockGetToMirrorSnapshot([issueA, issueB]);

        const promise = useCase.run({
          targetDates: [targetDate],
          project: basicProject,
          issues: [issueA, issueB],
          cacheUsed: false,
        });
        await jest.runAllTimersAsync();
        await expect(promise).resolves.toBeUndefined();

        expect(mockIssueRepository.updateStory.mock.calls).toEqual([
          [
            { ...basicProject, story: basicProject.story },
            issueA,
            'workflowManagementStoryId',
          ],
          [
            { ...basicProject, story: basicProject.story },
            issueB,
            'workflowManagementStoryId',
          ],
        ]);
      });

      it('skips the removeLabel call for an issue whose updateStory call fails with StaleProjectItemError, and still processes the next issue', async () => {
        const multiWriteStaleIssue = buildWorkflowLabelIssue(
          'https://github.com/o/r/issues/907',
          'item-stale-2',
        );
        const okIssue = buildWorkflowIssue(
          'https://github.com/o/r/issues/908',
          'item-ok-3',
        );
        mockGetToMirrorSnapshot([multiWriteStaleIssue, okIssue]);
        mockIssueRepository.updateStory.mockImplementation(
          async (_project, issue) => {
            if (issue.url === multiWriteStaleIssue.url) {
              throw new StaleProjectItemError(multiWriteStaleIssue.itemId);
            }
          },
        );

        const promise = useCase.run({
          targetDates: [targetDate],
          project: basicProject,
          issues: [multiWriteStaleIssue, okIssue],
          cacheUsed: false,
        });
        await jest.runAllTimersAsync();
        await promise;

        expect(mockIssueRepository.updateStory.mock.calls).toEqual([
          [
            { ...basicProject, story: basicProject.story },
            multiWriteStaleIssue,
            'workflowManagementStoryId',
          ],
          [
            { ...basicProject, story: basicProject.story },
            okIssue,
            'workflowManagementStoryId',
          ],
        ]);
        expect(mockIssueRepository.removeLabel).not.toHaveBeenCalled();
      });
    });

    describe('MAXIMUM_ISSUES_WRITTEN_PER_RUN cap (issue #2951)', () => {
      const buildEligibleWorkflowIssue = (index: number): Issue => ({
        ...mock<Issue>(),
        url: `https://github.com/o/r/issues/cap-${index}`,
        itemId: `item-cap-${index}`,
        isPr: true,
        labels: [],
        story: null,
        state: 'OPEN',
        nextActionDate: null,
        nextActionHour: null,
      });

      const testCases: {
        eligibleIssueCount: number;
        expectedWrittenCount: number;
      }[] = [
        { eligibleIssueCount: 0, expectedWrittenCount: 0 },
        { eligibleIssueCount: 3, expectedWrittenCount: 3 },
        { eligibleIssueCount: 5, expectedWrittenCount: 5 },
        { eligibleIssueCount: 6, expectedWrittenCount: 5 },
        { eligibleIssueCount: 20, expectedWrittenCount: 5 },
      ];

      it.each(testCases)(
        'writes Story for $expectedWrittenCount of $eligibleIssueCount eligible issues in one run() call',
        async ({ eligibleIssueCount, expectedWrittenCount }) => {
          const issues: Issue[] = Array.from(
            { length: eligibleIssueCount },
            (_, i) => buildEligibleWorkflowIssue(i),
          );
          mockIssueRepository.get.mockImplementation(async (url) => {
            const found = issues.find((issue) => issue.url === url);
            return found ? { ...found } : null;
          });

          const promise = useCase.run({
            targetDates: [targetDate],
            project: basicProject,
            issues,
            cacheUsed: false,
          });
          await jest.runAllTimersAsync();
          await promise;

          expect(mockIssueRepository.updateStory).toHaveBeenCalledTimes(
            expectedWrittenCount,
          );
          expect(mockIssueRepository.get).toHaveBeenCalledTimes(
            expectedWrittenCount,
          );
        },
      );
    });
  });
});
