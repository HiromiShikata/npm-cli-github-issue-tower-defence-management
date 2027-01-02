import { HandleScheduledEventUseCase } from './HandleScheduledEventUseCase';
import { mock } from 'jest-mock-extended';
import { ActionAnnouncementUseCase } from './ActionAnnouncementUseCase';
import { SetWorkflowManagementIssueToStoryUseCase } from './SetWorkflowManagementIssueToStoryUseCase';
import { ClearPastNextActionDateHourUseCase } from './ClearPastNextActionDateHourUseCase';
import { ClearDependedIssueURLUseCase } from './ClearDependedIssueURLUseCase';
import { SetDependedIssueUrlForOpenTaskPRsUseCase } from './SetDependedIssueUrlForOpenTaskPRsUseCase';
import { StaleTaskPullRequestCloseUseCase } from './StaleTaskPullRequestCloseUseCase';
import { CreateEstimationIssueUseCase } from './CreateEstimationIssueUseCase';
import { DateRepository } from './adapter-interfaces/DateRepository';
import { SpreadsheetRepository } from './adapter-interfaces/SpreadsheetRepository';
import { ProjectRepository } from './adapter-interfaces/ProjectRepository';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { Issue } from '../entities/Issue';
import { FieldOption, Project, StoryOption } from '../entities/Project';
import { StoryObjectMap } from '../entities/StoryObjectMap';
import { ICEBOX_STATUS_NAME } from '../entities/WorkflowStatus';
import { ChangeStatusByStoryColorUseCase } from './ChangeStatusByStoryColorUseCase';
import { DependedIssueURLRestoreUseCase } from './DependedIssueURLRestoreUseCase';
import { SetNoStoryIssueToStoryUseCase } from './SetNoStoryIssueToStoryUseCase';
import { CreateNewStoryByLabelUseCase } from './CreateNewStoryByLabelUseCase';
import { AssignNoAssigneeIssueToManagerUseCase } from './AssignNoAssigneeIssueToManagerUseCase';
import { UpdateIssueStatusByLabelUseCase } from './UpdateIssueStatusByLabelUseCase';
import { IssueNoStatusUpdateUseCase } from './IssueNoStatusUpdateUseCase';
import { StartPreparationUseCase } from './StartPreparationUseCase';
import { RevertOrphanedPreparationUseCase } from './RevertOrphanedPreparationUseCase';
import { NonPreparationWorkerScopeStopUseCase } from './NonPreparationWorkerScopeStopUseCase';
import { ConflictedIssueRevertUseCase } from './ConflictedIssueRevertUseCase';
import { OwnerRepliedIssueRevertUseCase } from './OwnerRepliedIssueRevertUseCase';
import { IssueAgentCommentWakeUseCase } from './IssueAgentCommentWakeUseCase';
import { ClosedAwaitingOwnerIssueRevertUseCase } from './ClosedAwaitingOwnerIssueRevertUseCase';
import { RevertNotReadyReviewQueueIssueUseCase } from './RevertNotReadyReviewQueueIssueUseCase';
import { AgentDesignationLabelAdoptUseCase } from './AgentDesignationLabelAdoptUseCase';
import { ProjectRequiredFieldCreateUseCase } from './ProjectRequiredFieldCreateUseCase';
import {
  SetupTowerDefenceProjectUseCase,
  StaleProjectItemError,
} from './SetupTowerDefenceProjectUseCase';
import { UpdateRateLimitCacheUseCase } from './UpdateRateLimitCacheUseCase';
import { DailySecurityScanUseCase } from './DailySecurityScanUseCase';
import { QualityCheckAdvanceUseCase } from './QualityCheckAdvanceUseCase';
import { ReopenedDoneIssueRevertUseCase } from './ReopenedDoneIssueRevertUseCase';
import { ClosedStoryIssueReopenUseCase } from './ClosedStoryIssueReopenUseCase';
import { PREPARATION_STATUS_NAME } from '../entities/WorkflowStatus';
import { isTransientApiError } from './isTransientApiError';
import { WorkerHostCredentialRejectedError } from './workerHostCredentialRejection';

describe('HandleScheduledEventUseCase', () => {
  describe('createTargetDateTimes', () => {
    const testCases: {
      lastExecutionDateTime: Date;
      now: Date;
      expected: Date[];
    }[] = [
      {
        lastExecutionDateTime: new Date('2021-01-01T00:00:00Z'),
        now: new Date('2021-01-01T00:00:00Z'),
        expected: [],
      },
      {
        lastExecutionDateTime: new Date('2021-01-01T00:00:00Z'),
        now: new Date('2021-01-01T00:00:01Z'),
        expected: [],
      },
      {
        lastExecutionDateTime: new Date('2021-01-01T00:00:00Z'),
        now: new Date('2020-01-01T00:00:02Z'),
        expected: [new Date('2020-01-01T00:00:00Z')],
      },
      {
        lastExecutionDateTime: new Date('2021-01-01T00:00:00Z'),
        now: new Date('2021-01-01T00:05:00Z'),
        expected: [
          new Date('2021-01-01T00:01:00Z'),
          new Date('2021-01-01T00:02:00Z'),
          new Date('2021-01-01T00:03:00Z'),
          new Date('2021-01-01T00:04:00Z'),
          new Date('2021-01-01T00:05:00Z'),
        ],
      },
      {
        lastExecutionDateTime: new Date('2021-01-01T00:00:00Z'),
        now: new Date('2022-01-01T00:00:00Z'),
        expected: Array(300)
          .fill(0)
          .map((_, i) => {
            const d = new Date('2021-01-01T00:00:00Z');
            d.setTime(d.getTime() + (i + 1) * 60 * 1000);
            return d;
          }),
      },
    ];
    testCases.forEach((testCase) => {
      it(`should return ${testCase.expected.map((d) => d.toISOString()).join(',')} when lastExecutionDateTime is ${testCase.lastExecutionDateTime.toISOString()} and now is ${testCase.now.toISOString()}`, () => {
        const result = HandleScheduledEventUseCase.createTargetDateTimes(
          testCase.lastExecutionDateTime,
          testCase.now,
        );
        expect(result).toEqual(testCase.expected);
      });
    });
  });

  describe('run', () => {
    const mockProjectRequiredFieldCreateUseCase =
      mock<ProjectRequiredFieldCreateUseCase>();
    const mockSetupTowerDefenceProjectUseCase =
      mock<SetupTowerDefenceProjectUseCase>();
    const mockActionAnnouncementUseCase = mock<ActionAnnouncementUseCase>();
    const mockSetWorkflowManagementIssueToStoryUseCase =
      mock<SetWorkflowManagementIssueToStoryUseCase>();
    const mockClearPastNextActionDateHourUseCase =
      mock<ClearPastNextActionDateHourUseCase>();
    const mockClearDependedIssueURLUseCase =
      mock<ClearDependedIssueURLUseCase>();
    const mockSetDependedIssueUrlForOpenTaskPRsUseCase =
      mock<SetDependedIssueUrlForOpenTaskPRsUseCase>();
    const mockStaleTaskPullRequestCloseUseCase =
      mock<StaleTaskPullRequestCloseUseCase>();
    const mockCreateEstimationIssueUseCase =
      mock<CreateEstimationIssueUseCase>();
    const mockChangeStatusByStoryColorUseCase =
      mock<ChangeStatusByStoryColorUseCase>();
    const mockDependedIssueURLRestoreUseCase =
      mock<DependedIssueURLRestoreUseCase>();
    const mockSetNoStoryIssueToStoryUseCase =
      mock<SetNoStoryIssueToStoryUseCase>();
    const mockCreateNewStoryByLabelUseCase =
      mock<CreateNewStoryByLabelUseCase>();
    const mockAssignNoAssigneeIssueToManagerUseCase =
      mock<AssignNoAssigneeIssueToManagerUseCase>();
    const mockUpdateIssueStatusByLabelUseCase =
      mock<UpdateIssueStatusByLabelUseCase>();
    const mockIssueNoStatusUpdateUseCase = mock<IssueNoStatusUpdateUseCase>();
    const mockStartPreparationUseCase = mock<StartPreparationUseCase>();
    const mockRevertOrphanedPreparationUseCase =
      mock<RevertOrphanedPreparationUseCase>();
    const mockNonPreparationWorkerScopeStopUseCase =
      mock<NonPreparationWorkerScopeStopUseCase>();
    const mockConflictedIssueRevertUseCase =
      mock<ConflictedIssueRevertUseCase>();
    const mockOwnerRepliedIssueRevertUseCase =
      mock<OwnerRepliedIssueRevertUseCase>();
    const mockIssueAgentCommentWakeUseCase =
      mock<IssueAgentCommentWakeUseCase>();
    const mockClosedAwaitingOwnerIssueRevertUseCase =
      mock<ClosedAwaitingOwnerIssueRevertUseCase>();
    const mockRevertNotReadyReviewQueueIssueUseCase =
      mock<RevertNotReadyReviewQueueIssueUseCase>();
    const mockAgentDesignationLabelAdoptUseCase =
      mock<AgentDesignationLabelAdoptUseCase>();
    const mockUpdateRateLimitCacheUseCase = mock<UpdateRateLimitCacheUseCase>();
    const mockDailySecurityScanUseCase = mock<DailySecurityScanUseCase>();
    const mockAdvanceQualityCheckUseCase = mock<QualityCheckAdvanceUseCase>();
    const mockReopenedDoneIssueRevertUseCase =
      mock<ReopenedDoneIssueRevertUseCase>();
    const mockClosedStoryIssueReopenUseCase =
      mock<ClosedStoryIssueReopenUseCase>();
    const mockDateRepository = mock<DateRepository>();
    const mockSpreadsheetRepository = mock<SpreadsheetRepository>();
    const mockProjectRepository = mock<ProjectRepository>();
    const mockIssueRepository = mock<IssueRepository>();

    const buildUseCase = (
      closedStoryIssueReopenUseCase: ClosedStoryIssueReopenUseCase,
    ): HandleScheduledEventUseCase =>
      new HandleScheduledEventUseCase(
        mockProjectRequiredFieldCreateUseCase,
        mockSetupTowerDefenceProjectUseCase,
        mockActionAnnouncementUseCase,
        mockSetWorkflowManagementIssueToStoryUseCase,
        mockClearPastNextActionDateHourUseCase,
        mockClearDependedIssueURLUseCase,
        mockSetDependedIssueUrlForOpenTaskPRsUseCase,
        mockStaleTaskPullRequestCloseUseCase,
        mockCreateEstimationIssueUseCase,
        mockChangeStatusByStoryColorUseCase,
        mockDependedIssueURLRestoreUseCase,
        mockSetNoStoryIssueToStoryUseCase,
        mockCreateNewStoryByLabelUseCase,
        mockAssignNoAssigneeIssueToManagerUseCase,
        mockUpdateIssueStatusByLabelUseCase,
        mockIssueNoStatusUpdateUseCase,
        mockStartPreparationUseCase,
        mockRevertOrphanedPreparationUseCase,
        mockNonPreparationWorkerScopeStopUseCase,
        mockConflictedIssueRevertUseCase,
        mockOwnerRepliedIssueRevertUseCase,
        mockClosedAwaitingOwnerIssueRevertUseCase,
        mockRevertNotReadyReviewQueueIssueUseCase,
        mockAgentDesignationLabelAdoptUseCase,
        mockUpdateRateLimitCacheUseCase,
        mockDailySecurityScanUseCase,
        mockAdvanceQualityCheckUseCase,
        mockReopenedDoneIssueRevertUseCase,
        closedStoryIssueReopenUseCase,
        mockDateRepository,
        mockSpreadsheetRepository,
        mockProjectRepository,
        mockIssueRepository,
        mockIssueAgentCommentWakeUseCase,
      );

    const useCase = buildUseCase(mockClosedStoryIssueReopenUseCase);

    beforeEach(() => {
      jest.clearAllMocks();
      mockProjectRepository.findProjectIdByUrl.mockResolvedValue('project-1');
      mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
      mockDateRepository.now.mockResolvedValue(
        new Date('2024-01-01T00:00:00Z'),
      );
      mockIssueRepository.getAllIssues.mockResolvedValue({
        issues: [],
        project: mock<Project>(),
        cacheUsed: false,
      });
      mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
      mockIssueRepository.getIssueSummariesByLabelAndState.mockReset();
      mockIssueRepository.getIssueSummariesByLabelAndState.mockResolvedValue(
        [],
      );
      mockSpreadsheetRepository.getSheet.mockResolvedValue([
        ['LastExecutionDateTime'],
        ['2024-01-01T00:00:00Z'],
      ]);
      mockStartPreparationUseCase.run.mockResolvedValue({
        rotationOrder: null,
      });
      mockNonPreparationWorkerScopeStopUseCase.run.mockResolvedValue({
        stoppedScopeUnitNames: [],
      });
    });

    it('should call UpdateIssueStatusByLabelUseCase with correct parameters', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      const mockProject = mock<Project>();
      mockIssueRepository.getAllIssues.mockResolvedValue({
        issues: [],
        project: mockProject,
        cacheUsed: false,
      });
      await useCase.run(input);
      expect(mockUpdateIssueStatusByLabelUseCase.run).toHaveBeenCalledWith({
        project: mockProject,
        issues: [],
        earlyLaunchedIssueUrls: new Set(),
      });
    });

    it('dispatches when the execution history sheet contains only its header row', async () => {
      mockSpreadsheetRepository.getSheet.mockResolvedValue([
        ['LastExecutionDateTime'],
      ]);

      await expect(
        useCase.run({
          projectName: 'test-project',
          org: 'test-org',
          projectUrl: 'https://github.com/test-org/test-project',
          manager: 'test-manager',
          workingReport: {
            repo: 'test-repo',
            members: ['member1'],
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
          },
          urlOfStoryView: 'https://github.com/test-org/test-project/issues',
          disabled: false,
          startPreparation: {
            defaultAgentName: 'chore',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: null,
          },
        }),
      ).resolves.toBeDefined();
      expect(mockStartPreparationUseCase.run).toHaveBeenCalled();
    });

    it('should pass agentDesignationLabelsToKeep to agentDesignationLabelAdoptUseCase', async () => {
      const mockProject = mock<Project>();
      const mockIssues = [mock<Issue>()];
      mockIssueRepository.getAllIssues.mockResolvedValue({
        issues: mockIssues,
        project: mockProject,
        cacheUsed: false,
      });
      await useCase.run({
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        agentDesignationLabelsToKeep: ['story'],
      });
      expect(mockAgentDesignationLabelAdoptUseCase.run).toHaveBeenCalledWith(
        expect.objectContaining({
          agentDesignationLabelsToKeep: ['story'],
        }),
      );
    });

    describe('removes pull-request items from the project before running downstream use cases (issue 3009)', () => {
      const removalSweepInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      it('calls removeIssueFromProject and removeIssueFromProjectCache once per pull-request item, and not for ordinary issues (case a)', async () => {
        const mockProject: Project = { ...mock<Project>(), id: 'project-1' };
        const prIssue1 = mock<Issue>();
        prIssue1.isPr = true;
        prIssue1.url = 'https://github.com/test-org/test-repo/pull/10';
        const normalIssue = mock<Issue>();
        normalIssue.isPr = false;
        normalIssue.url = 'https://github.com/test-org/test-repo/issues/20';
        const prIssue2 = mock<Issue>();
        prIssue2.isPr = true;
        prIssue2.url = 'https://github.com/test-org/test-repo/pull/30';
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [prIssue1, normalIssue, prIssue2],
          project: mockProject,
          cacheUsed: false,
        });

        await useCase.run(removalSweepInput);

        expect(mockIssueRepository.removeIssueFromProject).toHaveBeenCalledWith(
          mockProject,
          prIssue1.url,
        );
        expect(mockIssueRepository.removeIssueFromProject).toHaveBeenCalledWith(
          mockProject,
          prIssue2.url,
        );
        expect(
          mockIssueRepository.removeIssueFromProject,
        ).not.toHaveBeenCalledWith(mockProject, normalIssue.url);
        expect(
          mockIssueRepository.removeIssueFromProject,
        ).toHaveBeenCalledTimes(2);
        expect(
          mockIssueRepository.removeIssueFromProjectCache,
        ).toHaveBeenCalledWith('project-1', prIssue1);
        expect(
          mockIssueRepository.removeIssueFromProjectCache,
        ).toHaveBeenCalledWith('project-1', prIssue2);
        expect(
          mockIssueRepository.removeIssueFromProjectCache,
        ).not.toHaveBeenCalledWith('project-1', normalIssue);
        expect(
          mockIssueRepository.removeIssueFromProjectCache,
        ).toHaveBeenCalledTimes(2);
      });

      it('passes only non-pull-request issues to downstream use cases such as agentDesignationLabelAdoptUseCase (case b)', async () => {
        const mockProject: Project = { ...mock<Project>(), id: 'project-1' };
        const prIssue = mock<Issue>();
        prIssue.isPr = true;
        prIssue.url = 'https://github.com/test-org/test-repo/pull/10';
        const normalIssue = mock<Issue>();
        normalIssue.isPr = false;
        normalIssue.url = 'https://github.com/test-org/test-repo/issues/20';
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [prIssue, normalIssue],
          project: mockProject,
          cacheUsed: false,
        });

        await useCase.run(removalSweepInput);

        expect(mockAgentDesignationLabelAdoptUseCase.run).toHaveBeenCalledWith(
          expect.objectContaining({
            issues: [normalIssue],
          }),
        );
      });

      it('does not call removeIssueFromProject or removeIssueFromProjectCache when no pull-request items are present (case c)', async () => {
        const mockProject: Project = { ...mock<Project>(), id: 'project-1' };
        const normalIssue = mock<Issue>();
        normalIssue.isPr = false;
        normalIssue.url = 'https://github.com/test-org/test-repo/issues/20';
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [normalIssue],
          project: mockProject,
          cacheUsed: false,
        });

        await useCase.run(removalSweepInput);

        expect(
          mockIssueRepository.removeIssueFromProject,
        ).not.toHaveBeenCalled();
        expect(
          mockIssueRepository.removeIssueFromProjectCache,
        ).not.toHaveBeenCalled();
      });

      it('still attempts removal of the other pull-request items but makes run() reject when removeIssueFromProject rejects for one of them (case d)', async () => {
        const mockProject: Project = { ...mock<Project>(), id: 'project-1' };
        const failingPrIssue = mock<Issue>();
        failingPrIssue.isPr = true;
        failingPrIssue.url = 'https://github.com/test-org/test-repo/pull/10';
        const succeedingPrIssue = mock<Issue>();
        succeedingPrIssue.isPr = true;
        succeedingPrIssue.url = 'https://github.com/test-org/test-repo/pull/30';
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [failingPrIssue, succeedingPrIssue],
          project: mockProject,
          cacheUsed: false,
        });
        mockIssueRepository.removeIssueFromProject.mockImplementation(
          async (_project, issueUrl) => {
            if (issueUrl === failingPrIssue.url) {
              throw new Error('removeIssueFromProject exploded');
            }
          },
        );

        await expect(useCase.run(removalSweepInput)).rejects.toThrow(
          /removeIssueFromProject exploded/,
        );

        expect(mockIssueRepository.removeIssueFromProject).toHaveBeenCalledWith(
          mockProject,
          failingPrIssue.url,
        );
        expect(mockIssueRepository.removeIssueFromProject).toHaveBeenCalledWith(
          mockProject,
          succeedingPrIssue.url,
        );
        expect(
          mockIssueRepository.removeIssueFromProjectCache,
        ).toHaveBeenCalledWith('project-1', succeedingPrIssue);
      });

      it.each([
        {
          name: 'transient failures only',
          errors: [
            new Error(
              'Something went wrong while executing your query on 2026-12-10T17:07:44Z',
            ),
            new Error('request failed due to a network error'),
          ],
          expectedTransient: true,
        },
        {
          name: 'mixed transient and non-transient failures',
          errors: [
            new Error(
              'Something went wrong while executing your query on 2026-12-10T17:07:44Z',
            ),
            new Error('Validation Failed'),
          ],
          expectedTransient: false,
        },
      ])(
        'aggregates original pull-request removal errors for $name',
        async ({ errors, expectedTransient }) => {
          const mockProject: Project = { ...mock<Project>(), id: 'project-1' };
          const pullRequests = errors.map((_, index) => {
            const issue = mock<Issue>();
            issue.isPr = true;
            issue.url = `https://github.com/example-org/example-repo/pull/${index + 1}`;
            return issue;
          });
          mockIssueRepository.getAllIssues.mockResolvedValue({
            issues: pullRequests,
            project: mockProject,
            cacheUsed: false,
          });
          mockIssueRepository.removeIssueFromProject.mockImplementation(
            async (_project, issueUrl) => {
              const index = pullRequests.findIndex(
                (issue) => issue.url === issueUrl,
              );
              throw errors[index];
            },
          );

          const rejection = await useCase
            .run(removalSweepInput)
            .catch((error: unknown) => error);

          if (!(rejection instanceof AggregateError)) {
            throw new Error('Expected an AggregateError');
          }
          expect(isTransientApiError(rejection)).toBe(expectedTransient);
          expect(rejection.errors).toEqual(errors);
          expect(rejection.message).toContain(errors[0].message);
          expect(rejection.message).toContain(errors[1].message);
        },
      );
    });

    it('should pass defaultAgentName from startPreparation to agentDesignationLabelAdoptUseCase', async () => {
      const mockProject = mock<Project>();
      const mockIssues = [mock<Issue>()];
      mockIssueRepository.getAllIssues.mockResolvedValue({
        issues: mockIssues,
        project: mockProject,
        cacheUsed: false,
      });
      await useCase.run({
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'chore',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
        },
      });
      expect(mockAgentDesignationLabelAdoptUseCase.run).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultAgentName: 'chore',
        }),
      );
    });

    it('should pass defaultTaskNameWithOwner from startPreparation to the start-preparation use case', async () => {
      const mockProject = mock<Project>();
      mockIssueRepository.getAllIssues.mockResolvedValue({
        issues: [mock<Issue>()],
        project: mockProject,
        cacheUsed: false,
      });
      mockStartPreparationUseCase.run.mockResolvedValue({
        rotationOrder: null,
      });
      await useCase.run({
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'chore',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
          defaultTaskNameWithOwner: 'example-org/decision-tasks',
        },
      });
      expect(mockStartPreparationUseCase.run).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultTaskNameWithOwner: 'example-org/decision-tasks',
        }),
      );
    });

    it('should pass null defaultAgentName to agentDesignationLabelAdoptUseCase when startPreparation is not configured', async () => {
      const mockProject = mock<Project>();
      const mockIssues = [mock<Issue>()];
      mockIssueRepository.getAllIssues.mockResolvedValue({
        issues: mockIssues,
        project: mockProject,
        cacheUsed: false,
      });
      await useCase.run({
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      });
      expect(mockAgentDesignationLabelAdoptUseCase.run).toHaveBeenCalledWith(
        expect.objectContaining({
          defaultAgentName: null,
        }),
      );
    });

    it('should call IssueNoStatusUpdateUseCase with project and issues when startPreparation is configured', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'agent1',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
        },
      };

      const mockProject = mock<Project>();
      const mockIssues = [mock<Issue>()];
      mockIssueRepository.getAllIssues.mockResolvedValue({
        issues: mockIssues,
        project: mockProject,
        cacheUsed: false,
      });
      await useCase.run(input);

      expect(mockIssueNoStatusUpdateUseCase.run).toHaveBeenCalledWith({
        project: mockProject,
        issues: mockIssues,
      });
    });

    it('should return null and skip all processing when disabled is true', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: true,
      };

      const result = await useCase.run(input);
      expect(result).toBeNull();
      expect(mockProjectRepository.findProjectIdByUrl).not.toHaveBeenCalled();
      expect(mockUpdateIssueStatusByLabelUseCase.run).not.toHaveBeenCalled();
    });

    it('should process normally when disabled is false', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      const mockProject = mock<Project>();
      mockProjectRepository.getProject.mockResolvedValue(mockProject);
      const result = await useCase.run(input);
      expect(result).not.toBeNull();
      expect(mockProjectRepository.findProjectIdByUrl).toHaveBeenCalled();
    });

    it('should call getAllIssues with the resolved project id', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      await useCase.run(input);
      expect(mockIssueRepository.getAllIssues).toHaveBeenCalledWith(
        'project-1',
      );
    });

    it('should pass awaitingOwnerStatus to revertOrphanedPreparationUseCase when startPreparation is configured', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabledStatus: 'disabled',
        defaultStatus: null,
        disabled: false,
        startPreparation: {
          awaitingWorkspaceStatus: 'Awaiting Workspace',
          preparationStatus: 'Preparation',
          awaitingOwnerStatus: 'Awaiting Owner',
          defaultAgentName: 'aw',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
          preparationProcessCheckCommand: 'pgrep -f "{URL}"',
        },
      };

      mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
      await useCase.run(input);

      expect(mockRevertOrphanedPreparationUseCase.run).toHaveBeenCalledWith(
        expect.objectContaining({
          awaitingOwnerStatus: 'Awaiting Owner',
        }),
      );
    });

    it('should invoke nonPreparationWorkerScopeStopUseCase with the fetched issues when startPreparation is configured', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'aw',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
        },
      };

      const mockIssues = [mock<Issue>()];
      const mockProject = mock<Project>();
      mockIssueRepository.getAllIssues.mockResolvedValue({
        issues: mockIssues,
        project: mockProject,
        cacheUsed: false,
      });
      await useCase.run(input);

      expect(mockNonPreparationWorkerScopeStopUseCase.run).toHaveBeenCalledWith(
        {
          issues: mockIssues,
          currentProjectOrg: 'test-org',
          project: mockProject,
        },
      );
    });

    it('should not invoke nonPreparationWorkerScopeStopUseCase when startPreparation is not configured', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      await useCase.run(input);

      expect(
        mockNonPreparationWorkerScopeStopUseCase.run,
      ).not.toHaveBeenCalled();
    });

    it('logs the stopped worker scope unit names when nonPreparationWorkerScopeStopUseCase stops worker scopes', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      try {
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [],
          project: {
            ...mock<Project>(),
            url: 'https://github.com/orgs/test-org/projects/1',
          },
          cacheUsed: false,
        });
        mockNonPreparationWorkerScopeStopUseCase.run.mockResolvedValue({
          stoppedScopeUnitNames: [
            'aw-owner-repo-1-100.scope',
            'aw-owner-repo-2-200.scope',
          ],
        });
        const input = {
          projectName: 'test-project',
          org: 'test-org',
          projectUrl: 'https://github.com/orgs/test-org/projects/1',
          manager: 'test-manager',
          workingReport: {
            repo: 'test-repo',
            members: ['member1'],
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
          },
          urlOfStoryView: 'https://github.com/test-org/test-project/issues',
          disabled: false,
          startPreparation: {
            defaultAgentName: 'aw',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: null,
          },
        };

        await useCase.run(input);

        expect(logSpy).toHaveBeenCalledWith(
          `[HandleScheduledEvent] Stopped 2 worker scope(s) whose issue Status is not ${PREPARATION_STATUS_NAME} for project https://github.com/orgs/test-org/projects/1: aw-owner-repo-1-100.scope, aw-owner-repo-2-200.scope`,
        );
      } finally {
        logSpy.mockRestore();
      }
    });

    it('does not log when nonPreparationWorkerScopeStopUseCase stops no worker scopes', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
      try {
        mockNonPreparationWorkerScopeStopUseCase.run.mockResolvedValue({
          stoppedScopeUnitNames: [],
        });
        const input = {
          projectName: 'test-project',
          org: 'test-org',
          projectUrl: 'https://github.com/orgs/test-org/projects/1',
          manager: 'test-manager',
          workingReport: {
            repo: 'test-repo',
            members: ['member1'],
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
          },
          urlOfStoryView: 'https://github.com/test-org/test-project/issues',
          disabled: false,
          startPreparation: {
            defaultAgentName: 'aw',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: null,
          },
        };

        await useCase.run(input);

        expect(logSpy).not.toHaveBeenCalled();
      } finally {
        logSpy.mockRestore();
      }
    });

    it('continues the cycle when nonPreparationWorkerScopeStopUseCase.run rejects', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'aw',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
        },
      };
      mockNonPreparationWorkerScopeStopUseCase.run.mockRejectedValueOnce(
        new AggregateError(
          [new Error('systemctl stop failed')],
          'Failed to stop 1 worker scope unit(s)',
        ),
      );

      await useCase.run(input);

      expect(mockStartPreparationUseCase.run).toHaveBeenCalled();
    });

    it('should invoke conflictedIssueRevertUseCase on every scheduled run', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
      await useCase.run(input);

      expect(mockConflictedIssueRevertUseCase.run).toHaveBeenCalledWith(
        expect.objectContaining({
          projectUrl: 'https://github.com/test-org/test-project',
        }),
      );
    });

    it('should invoke revertNotReadyReviewQueueIssueUseCase on every scheduled run', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
      await useCase.run(input);

      expect(
        mockRevertNotReadyReviewQueueIssueUseCase.run,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          projectUrl: 'https://github.com/test-org/test-project',
        }),
      );
    });

    it('should invoke revertNotReadyReviewQueueIssueUseCase even when startPreparation is absent', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
      await useCase.run(input);

      expect(
        mockRevertNotReadyReviewQueueIssueUseCase.run,
      ).toHaveBeenCalledTimes(1);
    });

    describe('conflictedIssueRevertUseCase failure isolation', () => {
      it('still invokes revertNotReadyReviewQueueIssueUseCase and startPreparationUseCase in the same cycle, without the error propagating out of run(), when conflictedIssueRevertUseCase rejects', async () => {
        const conflictedIssueRevertError = new Error(
          'simulated conflictedIssueRevertUseCase failure',
        );
        mockConflictedIssueRevertUseCase.run.mockRejectedValueOnce(
          conflictedIssueRevertError,
        );
        mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
        mockIssueRepository.searchIssue.mockResolvedValue([]);
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});

        const input: Parameters<HandleScheduledEventUseCase['run']>[0] = {
          projectName: 'test-project',
          org: 'test-org',
          projectUrl: 'https://github.com/test-org/test-project',
          manager: 'test-manager',
          workingReport: {
            repo: 'test-repo',
            members: ['member1'],
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
          },
          urlOfStoryView: 'https://github.com/test-org/test-project/issues',
          disabled: false,
          startPreparation: {
            defaultAgentName: 'agent1',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: null,
          },
        };

        try {
          const result = await useCase.run(input);

          expect(result).not.toBeNull();
          expect(mockConflictedIssueRevertUseCase.run).toHaveBeenCalledTimes(1);
          expect(
            mockRevertNotReadyReviewQueueIssueUseCase.run,
          ).toHaveBeenCalledTimes(1);
          expect(mockIssueNoStatusUpdateUseCase.run).toHaveBeenCalledTimes(1);
          expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            expect.stringContaining(
              'simulated conflictedIssueRevertUseCase failure',
            ),
            conflictedIssueRevertError,
          );
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });
    });

    describe('issueAgentCommentWakeUseCase runs after ownerRepliedIssueRevertUseCase on every scheduled run', () => {
      it('should invoke issueAgentCommentWakeUseCase once with the cycle project, issues and allowedIssueAuthors after ownerRepliedIssueRevertUseCase', async () => {
        const mockProject = mock<Project>();
        const todoIssue = mock<Issue>();
        todoIssue.isPr = false;
        todoIssue.url = 'https://github.com/test-org/test-repo/issues/21';
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [todoIssue],
          project: mockProject,
          cacheUsed: false,
        });
        mockProjectRepository.getProject.mockResolvedValue(mockProject);

        await useCase.run({
          projectName: 'test-project',
          org: 'test-org',
          projectUrl: 'https://github.com/test-org/test-project',
          manager: 'test-manager',
          workingReport: {
            repo: 'test-repo',
            members: ['member1'],
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
          },
          urlOfStoryView: 'https://github.com/test-org/test-project/issues',
          disabled: false,
          allowedIssueAuthors: ['HiromiShikata'],
        });

        expect(mockIssueAgentCommentWakeUseCase.run).toHaveBeenCalledTimes(1);
        expect(mockIssueAgentCommentWakeUseCase.run).toHaveBeenCalledWith({
          project: mockProject,
          issues: [todoIssue],
          allowedIssueAuthors: ['HiromiShikata'],
        });
        expect(
          mockIssueAgentCommentWakeUseCase.run.mock.invocationCallOrder[0],
        ).toBeGreaterThan(
          mockOwnerRepliedIssueRevertUseCase.run.mock.invocationCallOrder[0],
        );
      });
    });

    describe('ownerRepliedIssueRevertUseCase runs on every scheduled run', () => {
      const ownerRepliedRevertBaseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      const ownerRepliedRevertInputCases: {
        name: string;
        input: Parameters<HandleScheduledEventUseCase['run']>[0];
        expectedAllowedIssueAuthors: string[] | null;
      }[] = [
        {
          name: 'should invoke ownerRepliedIssueRevertUseCase once with the cycle project, issues and the top-level allowedIssueAuthors when startPreparation is absent',
          input: {
            ...ownerRepliedRevertBaseInput,
            allowedIssueAuthors: ['HiromiShikata'],
          },
          expectedAllowedIssueAuthors: ['HiromiShikata'],
        },
        {
          name: 'should invoke ownerRepliedIssueRevertUseCase once with the startPreparation allowedIssueAuthors when no top-level value is set',
          input: {
            ...ownerRepliedRevertBaseInput,
            startPreparation: {
              defaultAgentName: 'agent1',
              configFilePath: '/path/to/config.yml',
              maximumPreparingIssuesCount: null,
              allowedIssueAuthors: ['HiromiShikata'],
            },
          },
          expectedAllowedIssueAuthors: ['HiromiShikata'],
        },
        {
          name: 'should invoke ownerRepliedIssueRevertUseCase once with null allowedIssueAuthors when neither a top-level value nor startPreparation is set',
          input: ownerRepliedRevertBaseInput,
          expectedAllowedIssueAuthors: null,
        },
      ];

      it.each(ownerRepliedRevertInputCases)('$name', async (testCase) => {
        const mockProject = mock<Project>();
        const awaitingOwnerIssue = mock<Issue>();
        awaitingOwnerIssue.isPr = false;
        awaitingOwnerIssue.url =
          'https://github.com/test-org/test-repo/issues/20';
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [awaitingOwnerIssue],
          project: mockProject,
          cacheUsed: false,
        });
        mockProjectRepository.getProject.mockResolvedValue(mockProject);

        await useCase.run(testCase.input);

        expect(mockOwnerRepliedIssueRevertUseCase.run).toHaveBeenCalledTimes(1);
        expect(mockOwnerRepliedIssueRevertUseCase.run).toHaveBeenCalledWith({
          project: mockProject,
          issues: [awaitingOwnerIssue],
          allowedIssueAuthors: testCase.expectedAllowedIssueAuthors,
        });
        expect(
          mockOwnerRepliedIssueRevertUseCase.run.mock.invocationCallOrder[0],
        ).toBeLessThan(
          mockConflictedIssueRevertUseCase.run.mock.invocationCallOrder[0],
        );
      });

      it('should still invoke conflictedIssueRevertUseCase and revertNotReadyReviewQueueIssueUseCase and log the error when ownerRepliedIssueRevertUseCase rejects', async () => {
        const ownerRepliedRevertError = new Error(
          'simulated ownerRepliedIssueRevertUseCase failure',
        );
        mockOwnerRepliedIssueRevertUseCase.run.mockRejectedValueOnce(
          ownerRepliedRevertError,
        );
        mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});

        try {
          await useCase.run({
            ...ownerRepliedRevertBaseInput,
            allowedIssueAuthors: ['HiromiShikata'],
          });

          expect(mockOwnerRepliedIssueRevertUseCase.run).toHaveBeenCalledTimes(
            1,
          );
          expect(mockConflictedIssueRevertUseCase.run).toHaveBeenCalledTimes(1);
          expect(
            mockRevertNotReadyReviewQueueIssueUseCase.run,
          ).toHaveBeenCalledTimes(1);
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            expect.stringContaining(
              'simulated ownerRepliedIssueRevertUseCase failure',
            ),
            ownerRepliedRevertError,
          );
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });
    });

    describe('closedAwaitingOwnerIssueRevertUseCase runs on every scheduled run', () => {
      const closedAwaitingOwnerRevertBaseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      const closedAwaitingOwnerRevertInputCases: {
        name: string;
        input: Parameters<HandleScheduledEventUseCase['run']>[0];
        expectedAllowedIssueAuthors: string[] | null;
      }[] = [
        {
          name: 'invokes closedAwaitingOwnerIssueRevertUseCase once with the cycle project and issues when allowedIssueAuthors is set',
          input: {
            ...closedAwaitingOwnerRevertBaseInput,
            allowedIssueAuthors: ['HiromiShikata'],
          },
          expectedAllowedIssueAuthors: ['HiromiShikata'],
        },
        {
          name: 'invokes closedAwaitingOwnerIssueRevertUseCase once with the cycle project and issues when allowedIssueAuthors is absent, proving there is no feature flag gating it',
          input: closedAwaitingOwnerRevertBaseInput,
          expectedAllowedIssueAuthors: null,
        },
      ];

      it.each(closedAwaitingOwnerRevertInputCases)(
        '$name',
        async (testCase) => {
          const mockProject = mock<Project>();
          const awaitingOwnerIssue = mock<Issue>();
          awaitingOwnerIssue.isPr = false;
          awaitingOwnerIssue.url =
            'https://github.com/test-org/test-repo/issues/21';
          mockIssueRepository.getAllIssues.mockResolvedValue({
            issues: [awaitingOwnerIssue],
            project: mockProject,
            cacheUsed: false,
          });
          mockProjectRepository.getProject.mockResolvedValue(mockProject);

          await useCase.run(testCase.input);

          expect(
            mockClosedAwaitingOwnerIssueRevertUseCase.run,
          ).toHaveBeenCalledTimes(1);
          expect(
            mockClosedAwaitingOwnerIssueRevertUseCase.run,
          ).toHaveBeenCalledWith({
            project: mockProject,
            issues: [awaitingOwnerIssue],
            allowedIssueAuthors: testCase.expectedAllowedIssueAuthors,
          });
        },
      );

      it('should still invoke conflictedIssueRevertUseCase and revertNotReadyReviewQueueIssueUseCase and log the error when closedAwaitingOwnerIssueRevertUseCase rejects', async () => {
        const closedAwaitingOwnerRevertError = new Error(
          'simulated closedAwaitingOwnerIssueRevertUseCase failure',
        );
        mockClosedAwaitingOwnerIssueRevertUseCase.run.mockRejectedValueOnce(
          closedAwaitingOwnerRevertError,
        );
        mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});

        try {
          await useCase.run({
            ...closedAwaitingOwnerRevertBaseInput,
            allowedIssueAuthors: ['HiromiShikata'],
          });

          expect(
            mockClosedAwaitingOwnerIssueRevertUseCase.run,
          ).toHaveBeenCalledTimes(1);
          expect(mockConflictedIssueRevertUseCase.run).toHaveBeenCalledTimes(1);
          expect(
            mockRevertNotReadyReviewQueueIssueUseCase.run,
          ).toHaveBeenCalledTimes(1);
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            expect.stringContaining(
              'simulated closedAwaitingOwnerIssueRevertUseCase failure',
            ),
            closedAwaitingOwnerRevertError,
          );
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });
    });

    it('should pass a top-level allowedIssueAuthors to revertNotReadyReviewQueueIssueUseCase', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        allowedIssueAuthors: ['top-level-author'],
      };

      mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
      await useCase.run(input);

      expect(
        mockRevertNotReadyReviewQueueIssueUseCase.run,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          allowedIssueAuthors: ['top-level-author'],
        }),
      );
    });

    it('should prefer a top-level allowedIssueAuthors over the startPreparation one', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        allowedIssueAuthors: ['top-level-author'],
        startPreparation: {
          defaultAgentName: 'agent1',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
          allowedIssueAuthors: ['nested-author'],
        },
      };

      mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
      mockStartPreparationUseCase.run.mockResolvedValue({
        rotationOrder: null,
      });
      await useCase.run(input);

      expect(
        mockRevertNotReadyReviewQueueIssueUseCase.run,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          allowedIssueAuthors: ['top-level-author'],
        }),
      );
      expect(mockStartPreparationUseCase.run).toHaveBeenCalledWith(
        expect.objectContaining({
          allowedIssueAuthors: ['top-level-author'],
        }),
      );
    });

    it('should fall back to startPreparation allowedIssueAuthors when no top-level value is set', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'agent1',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
          allowedIssueAuthors: ['nested-author'],
        },
      };

      mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
      mockStartPreparationUseCase.run.mockResolvedValue({
        rotationOrder: null,
      });
      await useCase.run(input);

      expect(
        mockRevertNotReadyReviewQueueIssueUseCase.run,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          allowedIssueAuthors: ['nested-author'],
        }),
      );
    });

    it('passes the llmModelNameByAgentName map from the schedule run input to StartPreparationUseCase.run (AC-01)', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        agents: ['agent1', 'agent2'],
        startPreparation: {
          defaultAgentName: 'agent1',
          defaultLlmModelName: 'claude-opus',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
        },
        llmModelNameByAgentName: { triager: 'claude-haiku-5-5' },
      };

      mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
      mockStartPreparationUseCase.run.mockResolvedValue({
        rotationOrder: null,
      });
      await useCase.run(input);

      expect(mockStartPreparationUseCase.run.mock.calls).toEqual([
        [
          expect.objectContaining({
            llmModelNameByAgentName: { triager: 'claude-haiku-5-5' },
          }),
        ],
      ]);
    });

    it('passes the startPreparation settings, the project URL and the manager to StartPreparationUseCase.run', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        agents: ['agent1', 'agent2'],
        startPreparation: {
          defaultAgentName: 'agent1',
          defaultLlmModelName: 'claude-opus',
          defaultLlmAgentName: 'llm-agent',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: 12,
          utilizationPercentageThreshold: 75,
          codexHomeCandidates: ['/codex/home-a', '/codex/home-b'],
        },
      };

      mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
      mockStartPreparationUseCase.run.mockResolvedValue({
        rotationOrder: null,
      });
      await useCase.run(input);

      expect(mockStartPreparationUseCase.run.mock.calls).toEqual([
        [
          expect.objectContaining({
            projectUrl: 'https://github.com/test-org/test-project',
            manager: 'test-manager',
            defaultAgentName: 'agent1',
            defaultLlmModelName: 'claude-opus',
            defaultLlmAgentName: 'llm-agent',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: 12,
            codexHomeCandidates: ['/codex/home-a', '/codex/home-b'],
            agents: ['agent1', 'agent2'],
          }),
        ],
      ]);
    });

    it.each([
      {
        label: 'omit urgentStoryNames',
        startPreparation: {
          defaultAgentName: 'agent1',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
        },
      },
      {
        label: 'still list urgentStoryNames',
        startPreparation: {
          defaultAgentName: 'agent1',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
          urgentStoryNames: ['Story A'],
        },
      },
    ])(
      'calls StartPreparationUseCase.run with an input that has no urgentStoryNames property when the startPreparation settings $label',
      async ({ startPreparation }) => {
        const input = {
          projectName: 'test-project',
          org: 'test-org',
          projectUrl: 'https://github.com/test-org/test-project',
          manager: 'test-manager',
          workingReport: {
            repo: 'test-repo',
            members: ['member1'],
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
          },
          urlOfStoryView: 'https://github.com/test-org/test-project/issues',
          disabled: false,
          startPreparation,
        };

        mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
        mockStartPreparationUseCase.run.mockResolvedValue({
          rotationOrder: null,
        });
        await useCase.run(input);

        expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
        expect(
          mockStartPreparationUseCase.run.mock.calls[0][0],
        ).not.toHaveProperty('urgentStoryNames');
      },
    );

    it('should invoke UpdateRateLimitCacheUseCase before StartPreparationUseCase when startPreparation is configured', async () => {
      const callOrder: string[] = [];
      mockUpdateRateLimitCacheUseCase.run.mockImplementation(async () => {
        callOrder.push('updateRateLimitCache');
      });
      mockStartPreparationUseCase.run.mockImplementation(async () => {
        callOrder.push('startPreparation');
        return { rotationOrder: null };
      });

      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'aw',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
        },
      };

      mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
      await useCase.run(input);

      expect(mockUpdateRateLimitCacheUseCase.run).toHaveBeenCalledTimes(1);
      expect(callOrder.indexOf('updateRateLimitCache')).toBeLessThan(
        callOrder.indexOf('startPreparation'),
      );
    });

    it('should not invoke UpdateRateLimitCacheUseCase when startPreparation is absent', async () => {
      const input = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
      await useCase.run(input);

      expect(mockUpdateRateLimitCacheUseCase.run).not.toHaveBeenCalled();
    });

    describe('story issue creation progress logs', () => {
      const storyInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      const storyProject: Project = {
        id: 'proj-1',
        url: 'https://github.com/orgs/test-org/projects/1',
        databaseId: 1,
        name: 'test-project',
        status: { name: 'Status', fieldId: 'f1', statuses: [] },
        nextActionDate: null,
        nextActionHour: null,
        story: {
          name: 'Story',
          fieldId: 'f2',
          databaseId: 2,
          stories: [
            {
              id: 'story-1',
              name: 'feature / StoryOne',
              color: 'BLUE',
              description: 'story desc',
            },
          ],
          workflowManagementStory: { id: 'wm-1', name: 'workflow' },
        },
        remainingEstimationMinutes: null,
        dependedIssueUrlSeparatedByComma: null,
        completionDate50PercentConfidence: null,
        agent: null,
      };

      const capturedLogs: string[] = [];
      let consoleSpy: jest.SpyInstance;

      beforeEach(() => {
        capturedLogs.length = 0;
        consoleSpy = jest
          .spyOn(console, 'log')
          .mockImplementation((...data: unknown[]) => {
            const firstData = data[0];
            if (
              typeof firstData === 'string' &&
              firstData.startsWith('[HandleScheduledEvent]')
            ) {
              capturedLogs.push(firstData);
            }
          });
        jest.useFakeTimers();
        mockProjectRepository.getProject.mockResolvedValue(storyProject);
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [],
          project: storyProject,
          cacheUsed: false,
        });
        mockIssueRepository.createNewIssue.mockResolvedValue(99);
        mockIssueRepository.addIssueToProject.mockResolvedValue(
          'created-item-id',
        );
        mockIssueRepository.searchIssue.mockResolvedValue([]);
        mockClosedStoryIssueReopenUseCase.run.mockResolvedValue(0);
        const createdIssue = mock<Issue>();
        createdIssue.itemId = 'item-99';
        mockIssueRepository.getIssueByUrl.mockResolvedValue(createdIssue);
      });

      afterEach(() => {
        consoleSpy.mockRestore();
        jest.useRealTimers();
      });

      it('should emit Creating story issue log before createNewIssue', async () => {
        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        expect(capturedLogs[0]).toContain('Creating story issue');
        expect(capturedLogs[0]).toContain('feature / StoryOne');
      });

      it('should not include From: :robot: prefix in story issue body', async () => {
        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        const storyIssueCalls =
          mockIssueRepository.createNewIssue.mock.calls.filter(
            (call) => Array.isArray(call[5]) && call[5].includes('story'),
          );
        expect(storyIssueCalls).toHaveLength(1);
        expect(storyIssueCalls[0][3]).not.toContain('From: :robot:');
        expect(storyIssueCalls[0][3]).toContain('story desc');
      });

      it('should pass projectId and storyOptionName to createNewIssue for story issue', async () => {
        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        const storyIssueCalls =
          mockIssueRepository.createNewIssue.mock.calls.filter(
            (call) => Array.isArray(call[5]) && call[5].includes('story'),
          );
        expect(storyIssueCalls).toHaveLength(1);
        expect(storyIssueCalls[0][6]).toBe('project-1');
        expect(storyIssueCalls[0][7]).toBe('feature / StoryOne');
      });

      it('should emit Waiting for story update log before 10s sleep', async () => {
        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        expect(capturedLogs[1]).toContain('Waiting for story update');
        expect(capturedLogs[1]).toContain(
          'https://github.com/test-org/test-repo/issues/99',
        );
      });

      it('should emit Story issue created log with elapsed time after iteration completes', async () => {
        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        expect(capturedLogs[2]).toContain('Story issue created');
        expect(capturedLogs[2]).toContain('feature / StoryOne');
        expect(capturedLogs[2]).toMatch(/elapsed=\d+ms/);
      });

      it('should emit logs in expected order', async () => {
        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        expect(capturedLogs).toHaveLength(3);
        expect(capturedLogs[0]).toContain('Creating story issue');
        expect(capturedLogs[1]).toContain('Waiting for story update');
        expect(capturedLogs[2]).toContain('Story issue created');
      });

      it('uses addIssueToProject to get project item id and calls updateStoryByProjectItemId, not updateStory via getIssueByUrl item id', async () => {
        const projectItemId = 'correct-project-item-id-from-add';
        mockIssueRepository.addIssueToProject.mockResolvedValue(projectItemId);

        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        expect(mockIssueRepository.addIssueToProject).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'proj-1' }),
          'https://github.com/test-org/test-repo/issues/99',
        );
        expect(
          mockIssueRepository.updateStoryByProjectItemId,
        ).toHaveBeenCalledWith(
          expect.objectContaining({ story: storyProject.story }),
          projectItemId,
          'story-1',
        );
        expect(mockIssueRepository.updateStory).not.toHaveBeenCalled();
      });

      it('persists newly created story issue to project cache to prevent duplicate creation in subsequent daemon cycles', async () => {
        const createdIssue: Issue = {
          nameWithOwner: 'test-org/test-repo',
          number: 99,
          title: 'feature / StoryOne',
          state: 'OPEN',
          status: 'Preparation',
          story: 'feature / StoryOne',
          nextActionDate: null,
          nextActionHour: null,
          estimationMinutes: null,
          dependedIssueUrls: [],
          completionDate50PercentConfidence: null,
          url: 'https://github.com/test-org/test-repo/issues/99',
          assignees: [],
          labels: ['story'],
          org: 'test-org',
          repo: 'test-repo',
          body: '',
          itemId: 'item-99',
          isPr: false,
          isInProgress: false,
          isClosed: false,
          createdAt: new Date('2024-01-01T00:00:00Z'),
          author: '',
          closingIssueReferenceUrls: [],
          plainCrossRepoIssueReferenceUrls: [],
          agent: null,
          stateReason: null,
        };
        mockIssueRepository.getIssueByUrl.mockResolvedValue(createdIssue);

        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        expect(
          mockIssueRepository.appendIssueToProjectCache,
        ).toHaveBeenCalledWith('project-1', createdIssue);
      });

      it('should not create a new story issue when a closed story issue already exists', async () => {
        const closedStoryIssue: Issue = {
          nameWithOwner: 'test-org/test-repo',
          number: 50,
          title: 'feature / StoryOne',
          state: 'CLOSED',
          status: 'Done',
          story: null,
          nextActionDate: null,
          nextActionHour: null,
          estimationMinutes: null,
          dependedIssueUrls: [],
          completionDate50PercentConfidence: null,
          url: 'https://github.com/test-org/test-repo/issues/50',
          assignees: [],
          labels: ['story'],
          org: 'test-org',
          repo: 'test-repo',
          body: '',
          itemId: 'item-50',
          isPr: false,
          isInProgress: false,
          isClosed: true,
          createdAt: new Date('2024-01-01T00:00:00Z'),
          author: '',
          closingIssueReferenceUrls: [],
          plainCrossRepoIssueReferenceUrls: [],
          agent: null,
          stateReason: 'COMPLETED',
        };
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [closedStoryIssue],
          project: storyProject,
          cacheUsed: false,
        });
        mockClosedStoryIssueReopenUseCase.run.mockResolvedValue(0);

        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        expect(mockClosedStoryIssueReopenUseCase.run).toHaveBeenCalledWith(
          expect.objectContaining({
            issues: [closedStoryIssue],
            storyIssueOwnerRepo: 'test-org/test-repo',
          }),
        );

        const storyIssueCalls =
          mockIssueRepository.createNewIssue.mock.calls.filter(
            (call) => Array.isArray(call[5]) && call[5].includes('story'),
          );
        expect(storyIssueCalls).toHaveLength(0);
      });

      it('skips story creation when closedStoryIssueReopenUseCase mutates storyIssue (mutation-based skip path)', async () => {
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [],
          project: storyProject,
          cacheUsed: false,
        });
        mockClosedStoryIssueReopenUseCase.run.mockImplementation(
          async ({ storyObjectMap }) => {
            for (const obj of storyObjectMap.values()) {
              if (obj.storyIssue === null) {
                obj.storyIssue = {
                  nameWithOwner: 'test-org/test-repo',
                  number: 99,
                  title: obj.story.name,
                  state: 'OPEN',
                  status: 'Todo',
                  story: null,
                  nextActionDate: null,
                  nextActionHour: null,
                  estimationMinutes: null,
                  dependedIssueUrls: [],
                  completionDate50PercentConfidence: null,
                  url: 'https://github.com/test-org/test-repo/issues/99',
                  assignees: [],
                  labels: ['story'],
                  org: 'test-org',
                  repo: 'test-repo',
                  body: '',
                  itemId: 'item-99',
                  isPr: false,
                  isInProgress: false,
                  isClosed: false,
                  createdAt: new Date('2024-01-01T00:00:00Z'),
                  author: '',
                  closingIssueReferenceUrls: [],
                  plainCrossRepoIssueReferenceUrls: [],
                  agent: null,
                  stateReason: 'REOPENED',
                };
              }
            }
            return 1;
          },
        );

        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        const storyIssueCalls =
          mockIssueRepository.createNewIssue.mock.calls.filter(
            (call) => Array.isArray(call[5]) && call[5].includes('story'),
          );
        expect(storyIssueCalls).toHaveLength(0);
      });

      it('skips story issue creation for GRAY story option even when no open or closed story issue exists', async () => {
        const grayStoryProject: Project = {
          ...storyProject,
          story: {
            name: 'Story',
            fieldId: 'f2',
            databaseId: 2,
            workflowManagementStory: { id: 'wm-1', name: 'workflow' },
            stories: [
              {
                id: 'story-gray',
                name: 'feature / GrayStory',
                color: 'GRAY',
                description: 'disabled story',
              },
            ],
          },
        };
        mockProjectRepository.getProject.mockResolvedValue(grayStoryProject);
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [],
          project: grayStoryProject,
          cacheUsed: false,
        });

        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        const storyIssueCalls =
          mockIssueRepository.createNewIssue.mock.calls.filter(
            (call) => Array.isArray(call[5]) && call[5].includes('story'),
          );
        expect(storyIssueCalls).toHaveLength(0);
      });

      it('skips story issue creation when the open story issue list contains an issue with the story name even when the project cache has no entry for it', async () => {
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [],
          project: storyProject,
          cacheUsed: false,
        });
        mockIssueRepository.getIssueSummariesByLabelAndState.mockResolvedValue([
          {
            url: 'https://github.com/test-org/test-repo/issues/77',
            title: 'feature / StoryOne',
          },
        ]);

        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        const storyIssueCalls =
          mockIssueRepository.createNewIssue.mock.calls.filter(
            (call) => Array.isArray(call[5]) && call[5].includes('story'),
          );
        expect(storyIssueCalls).toHaveLength(0);
        expect(
          mockIssueRepository.getIssueSummariesByLabelAndState,
        ).toHaveBeenCalledWith({
          owner: 'test-org',
          repositoryName: 'test-repo',
          label: 'story',
          state: 'open',
        });
        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.searchIssues).not.toHaveBeenCalled();
      });

      it('proceeds with story issue creation when the open story issue list contains only issues with different titles (no exact-title match)', async () => {
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [],
          project: storyProject,
          cacheUsed: false,
        });
        mockIssueRepository.getIssueSummariesByLabelAndState.mockResolvedValue([
          {
            url: 'https://github.com/test-org/test-repo/issues/78',
            title: 'feature / StoryOne fix',
          },
        ]);

        const runPromise = useCase.run(storyInput);
        await jest.runAllTimersAsync();
        await runPromise;

        const storyIssueCalls =
          mockIssueRepository.createNewIssue.mock.calls.filter(
            (call) => Array.isArray(call[5]) && call[5].includes('story'),
          );
        expect(storyIssueCalls).toHaveLength(1);
        expect(storyIssueCalls[0][2]).toBe('feature / StoryOne');
        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
      });

      describe('stale Story option id at write time (issue #2781)', () => {
        it('passes the id from a live re-fetch that still matches the cycle-start id (case 7)', async () => {
          mockProjectRepository.getProject.mockResolvedValue(storyProject);

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          await runPromise;

          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).toHaveBeenCalledWith(
            expect.anything(),
            expect.any(String),
            'story-1',
          );
        });

        it('passes the freshly re-fetched matching option id to updateStoryByProjectItemId when the cycle-start id has become stale (case 8)', async () => {
          const freshProjectWithMatchingOption: Project = {
            ...storyProject,
            story: {
              name: 'Story',
              fieldId: 'f2',
              databaseId: 2,
              workflowManagementStory: { id: 'wm-1', name: 'workflow' },
              stories: [
                {
                  id: 'story-1-fresh',
                  name: 'feature / StoryOne',
                  color: 'BLUE',
                  description: 'story desc',
                },
              ],
            },
          };
          mockProjectRepository.getProject.mockResolvedValue(
            freshProjectWithMatchingOption,
          );

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          await runPromise;

          expect(mockProjectRepository.getProject).toHaveBeenCalledWith(
            'project-1',
          );
          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).toHaveBeenCalledWith(
            expect.anything(),
            expect.any(String),
            'story-1-fresh',
          );
        });

        it('does not perform the write and logs a warning when the live re-fetch finds no matching Story option (case 9)', async () => {
          const freshProjectWithNoMatchingOption: Project = {
            ...storyProject,
            story: {
              name: 'Story',
              fieldId: 'f2',
              databaseId: 2,
              workflowManagementStory: { id: 'wm-1', name: 'workflow' },
              stories: [
                {
                  id: 'story-other',
                  name: 'feature / SomeOtherStory',
                  color: 'BLUE',
                  description: 'other desc',
                },
              ],
            },
          };
          mockProjectRepository.getProject.mockResolvedValue(
            freshProjectWithNoMatchingOption,
          );
          const consoleWarnSpy = jest
            .spyOn(console, 'warn')
            .mockImplementation(() => undefined);

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          await runPromise;

          expect(mockProjectRepository.getProject).toHaveBeenCalledWith(
            'project-1',
          );
          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).not.toHaveBeenCalled();
          const warnCalls = consoleWarnSpy.mock.calls.map((args) =>
            args.map((a) => String(a)).join(' '),
          );
          expect(
            warnCalls.some(
              (text) =>
                text.includes('feature / StoryOne') ||
                text.includes('issues/99'),
            ),
          ).toBe(true);
          consoleWarnSpy.mockRestore();
        });

        it('rewrites the Story value of a judged issue set to another Story', async () => {
          mockIssueRepository.getAllIssues.mockResolvedValue({
            issues: [],
            project: storyProject,
            cacheUsed: false,
          });
          const existingIssueUrl =
            'https://github.com/test-org/test-repo/issues/77';
          mockIssueRepository.getIssueSummariesByLabelAndState.mockResolvedValue(
            [
              {
                url: existingIssueUrl,
                title: 'feature / StoryOne',
              },
            ],
          );
          const existingIssueWithStorySet = mock<Issue>();
          existingIssueWithStorySet.itemId = 'item-77';
          existingIssueWithStorySet.storyOptionId = 'story-already-set';
          mockIssueRepository.getIssueByUrl.mockResolvedValue(
            existingIssueWithStorySet,
          );

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          await runPromise;

          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).toHaveBeenCalledWith(expect.anything(), 'item-77', 'story-1');
          const storyIssueCalls =
            mockIssueRepository.createNewIssue.mock.calls.filter(
              (call) => Array.isArray(call[5]) && call[5].includes('story'),
            );
          expect(storyIssueCalls).toHaveLength(0);
          expect(
            mockIssueRepository.getIssueSummariesByLabelAndState,
          ).toHaveBeenCalledWith({
            owner: 'test-org',
            repositoryName: 'test-repo',
            label: 'story',
            state: 'open',
          });
          expect(mockIssueRepository.getIssueByUrl).toHaveBeenCalledWith(
            existingIssueUrl,
          );
          expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        });

        it('retries the write for the existing open issue when its Story field is unset (case 11, new behavior)', async () => {
          mockIssueRepository.getAllIssues.mockResolvedValue({
            issues: [],
            project: storyProject,
            cacheUsed: false,
          });
          const existingIssueUrl =
            'https://github.com/test-org/test-repo/issues/77';
          mockIssueRepository.getIssueSummariesByLabelAndState.mockResolvedValue(
            [
              {
                url: existingIssueUrl,
                title: 'feature / StoryOne',
              },
            ],
          );
          const existingIssueWithStoryUnset = mock<Issue>();
          existingIssueWithStoryUnset.itemId = 'item-77';
          existingIssueWithStoryUnset.storyOptionId = null;
          mockIssueRepository.getIssueByUrl.mockResolvedValue(
            existingIssueWithStoryUnset,
          );
          const freshProjectForRetry: Project = {
            ...storyProject,
            story: {
              name: 'Story',
              fieldId: 'f2',
              databaseId: 2,
              workflowManagementStory: { id: 'wm-1', name: 'workflow' },
              stories: [
                {
                  id: 'story-1-retry-fresh',
                  name: 'feature / StoryOne',
                  color: 'BLUE',
                  description: 'story desc',
                },
              ],
            },
          };
          mockProjectRepository.getProject.mockResolvedValue(
            freshProjectForRetry,
          );

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          await runPromise;

          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).toHaveBeenCalledWith(
            expect.anything(),
            'item-77',
            'story-1-retry-fresh',
          );
          const storyIssueCalls =
            mockIssueRepository.createNewIssue.mock.calls.filter(
              (call) => Array.isArray(call[5]) && call[5].includes('story'),
            );
          expect(storyIssueCalls).toHaveLength(0);
        });

        it('adds the matched open story issue to the project before writing its Story value when it has no project item', async () => {
          mockIssueRepository.getAllIssues.mockResolvedValue({
            issues: [],
            project: storyProject,
            cacheUsed: false,
          });
          const existingIssueUrl =
            'https://github.com/test-org/test-repo/issues/77';
          mockIssueRepository.getIssueSummariesByLabelAndState.mockResolvedValue(
            [
              {
                url: existingIssueUrl,
                title: 'feature / StoryOne',
              },
            ],
          );
          const existingIssueWithNoProjectItem = mock<Issue>();
          existingIssueWithNoProjectItem.url = existingIssueUrl;
          existingIssueWithNoProjectItem.itemId = '';
          existingIssueWithNoProjectItem.storyOptionId = null;
          mockIssueRepository.getIssueByUrl.mockResolvedValue(
            existingIssueWithNoProjectItem,
          );
          const addedProjectItemId = 'item-added-3128';
          mockIssueRepository.addIssueToProject.mockResolvedValue(
            addedProjectItemId,
          );

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          await runPromise;

          expect(mockIssueRepository.addIssueToProject).toHaveBeenCalledWith(
            storyProject,
            existingIssueUrl,
          );
          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).toHaveBeenCalledWith(storyProject, addedProjectItemId, 'story-1');
        });
      });

      describe('matchedOpenStoryIssue backfill into issues/storyObject (issue #3349)', () => {
        it('backfills matchedIssueState into issues and storyObject while the Story field write still runs for an unset option id', async () => {
          const existingIssueUrl =
            'https://github.com/test-org/test-repo/issues/77';
          mockIssueRepository.getIssueSummariesByLabelAndState.mockResolvedValue(
            [
              {
                url: existingIssueUrl,
                title: 'feature / StoryOne',
              },
            ],
          );
          const matchedIssueState = mock<Issue>();
          matchedIssueState.url = existingIssueUrl;
          matchedIssueState.itemId = 'item-77';
          matchedIssueState.storyOptionId = null;
          mockIssueRepository.getIssueByUrl.mockResolvedValue(
            matchedIssueState,
          );

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          const result = await runPromise;

          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).toHaveBeenCalledWith(expect.anything(), 'item-77', 'story-1');
          expect(result?.issues).toContain(matchedIssueState);
          expect(result?.storyIssues.get('story-1')?.storyIssue).toBe(
            matchedIssueState,
          );
          expect(result?.storyIssues.get('story-1')?.issues).toContain(
            matchedIssueState,
          );
          expect(
            mockIssueRepository.appendIssueToProjectCache,
          ).not.toHaveBeenCalled();
        });

        it('backfills matchedIssueState into issues and storyObject without writing the Story field when the option id is already set', async () => {
          const existingIssueUrl =
            'https://github.com/test-org/test-repo/issues/78';
          mockIssueRepository.getIssueSummariesByLabelAndState.mockResolvedValue(
            [
              {
                url: existingIssueUrl,
                title: 'feature / StoryOne',
              },
            ],
          );
          const matchedIssueState = mock<Issue>();
          matchedIssueState.url = existingIssueUrl;
          matchedIssueState.itemId = 'item-78';
          matchedIssueState.storyOptionId = 'story-1';
          mockIssueRepository.getIssueByUrl.mockResolvedValue(
            matchedIssueState,
          );

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          const result = await runPromise;

          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).not.toHaveBeenCalled();
          expect(result?.issues).toContain(matchedIssueState);
          expect(result?.storyIssues.get('story-1')?.storyIssue).toBe(
            matchedIssueState,
          );
          expect(result?.storyIssues.get('story-1')?.issues).toContain(
            matchedIssueState,
          );
          expect(
            mockIssueRepository.appendIssueToProjectCache,
          ).not.toHaveBeenCalled();
        });

        it('does not duplicate the matched issue by URL in the issues array but still sets storyObject.storyIssue when it was unset', async () => {
          const existingIssueUrl =
            'https://github.com/test-org/test-repo/issues/79';
          const stalePreExistingEntry: Issue = {
            ...mock<Issue>(),
            url: existingIssueUrl,
            itemId: 'item-79',
            title: 'unrelated stale title',
            isClosed: false,
          };
          mockIssueRepository.getAllIssues.mockResolvedValue({
            issues: [stalePreExistingEntry],
            project: storyProject,
            cacheUsed: false,
          });
          mockIssueRepository.getIssueSummariesByLabelAndState.mockResolvedValue(
            [
              {
                url: existingIssueUrl,
                title: 'feature / StoryOne',
              },
            ],
          );
          const matchedIssueState = mock<Issue>();
          matchedIssueState.url = existingIssueUrl;
          matchedIssueState.itemId = 'item-79';
          matchedIssueState.storyOptionId = 'story-1';
          mockIssueRepository.getIssueByUrl.mockResolvedValue(
            matchedIssueState,
          );

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          const result = await runPromise;

          expect(
            result?.issues.filter((issue) => issue.url === existingIssueUrl),
          ).toHaveLength(1);
          expect(result?.storyIssues.get('story-1')?.storyIssue).toBe(
            matchedIssueState,
          );
          expect(
            mockIssueRepository.appendIssueToProjectCache,
          ).not.toHaveBeenCalled();
        });

        it('performs no backfill and does not throw when the live re-fetch returns no issue for the matched URL', async () => {
          const existingIssueUrl =
            'https://github.com/test-org/test-repo/issues/80';
          mockIssueRepository.getIssueSummariesByLabelAndState.mockResolvedValue(
            [
              {
                url: existingIssueUrl,
                title: 'feature / StoryOne',
              },
            ],
          );
          mockIssueRepository.getIssueByUrl.mockResolvedValue(null);

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          await expect(runPromise).resolves.not.toBeNull();
          const result = await runPromise;

          expect(result?.issues).toHaveLength(0);
          expect(result?.storyIssues.get('story-1')?.storyIssue).toBeNull();
          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).not.toHaveBeenCalled();
          expect(
            mockIssueRepository.appendIssueToProjectCache,
          ).not.toHaveBeenCalled();
          const storyIssueCalls =
            mockIssueRepository.createNewIssue.mock.calls.filter(
              (call) => Array.isArray(call[5]) && call[5].includes('story'),
            );
          expect(storyIssueCalls).toHaveLength(0);
        });

        it('backfills the newly created story issue into issues and storyObject and appends it to the project cache', async () => {
          const createdIssue: Issue = {
            ...mock<Issue>(),
            url: 'https://github.com/test-org/test-repo/issues/99',
            itemId: 'item-99',
            title: 'feature / StoryOne',
            isClosed: false,
          };
          mockIssueRepository.getIssueByUrl.mockResolvedValue(createdIssue);

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          const result = await runPromise;

          expect(result?.issues).toContain(createdIssue);
          expect(result?.storyIssues.get('story-1')?.storyIssue).toBe(
            createdIssue,
          );
          expect(result?.storyIssues.get('story-1')?.issues).toContain(
            createdIssue,
          );
          expect(
            mockIssueRepository.appendIssueToProjectCache,
          ).toHaveBeenCalledWith('project-1', createdIssue);
        });
      });

      describe('Story value of an open story issue restored to its title-matched option', () => {
        const titledStoryIssue = (overrides: {
          url: string;
          title: string;
          itemId: string;
          storyOptionId: string | null;
          story: string | null;
        }): Issue =>
          mock<Issue>({
            url: overrides.url,
            title: overrides.title,
            itemId: overrides.itemId,
            storyOptionId: overrides.storyOptionId,
            story: overrides.story,
            labels: ['story'],
            isClosed: false,
            isPr: false,
          });

        const twoStoryProject: Project = {
          ...storyProject,
          story: {
            name: 'Story',
            fieldId: 'f2',
            databaseId: 2,
            workflowManagementStory: { id: 'wm-1', name: 'workflow' },
            stories: [
              {
                id: 'story-1',
                name: 'feature / StoryOne',
                color: 'BLUE',
                description: 'story desc',
              },
              {
                id: 'story-2',
                name: 'feature / StoryTwo',
                color: 'BLUE',
                description: 'story desc',
              },
            ],
          },
        };

        it('writes the title-matched option id when the issue Story value differs', async () => {
          mockIssueRepository.getAllIssues.mockResolvedValue({
            issues: [
              titledStoryIssue({
                url: 'https://github.com/test-org/test-repo/issues/10',
                title: 'feature / StoryOne',
                itemId: 'item-10',
                storyOptionId: 'story-2',
                story: 'feature / StoryTwo',
              }),
            ],
            project: storyProject,
            cacheUsed: false,
          });

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          await runPromise;

          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).toHaveBeenCalledWith(expect.anything(), 'item-10', 'story-1');
          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).toHaveBeenCalledTimes(1);
        });

        it('makes no Story write when the issue Story value already equals its title-matched option', async () => {
          mockIssueRepository.getAllIssues.mockResolvedValue({
            issues: [
              titledStoryIssue({
                url: 'https://github.com/test-org/test-repo/issues/10',
                title: 'feature / StoryOne',
                itemId: 'item-10',
                storyOptionId: 'story-1',
                story: 'feature / StoryOne',
              }),
            ],
            project: storyProject,
            cacheUsed: false,
          });

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          await runPromise;

          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).not.toHaveBeenCalled();
        });

        it.each([
          {
            name: 'writes the title-matched option id when the Story value is empty',
            story: null,
            storyOptionId: null,
          },
          {
            name: 'writes the title-matched option id for a prefix-only title',
            title: 'feature / Story',
            story: 'feature / StoryTwo',
            storyOptionId: 'story-2',
          },
          {
            name: 'does not write when the Story value already matches',
            story: 'feature / StoryOne',
            storyOptionId: 'story-1',
            expectedWriteCount: 0,
          },
        ])(
          '$name',
          async ({
            title = 'feature / StoryOne',
            story,
            storyOptionId,
            expectedWriteCount = 1,
          }) => {
            const issue = titledStoryIssue({
              url: 'https://github.com/test-org/test-repo/issues/12',
              title,
              itemId: 'item-12',
              storyOptionId,
              story,
            });
            mockIssueRepository.getAllIssues.mockResolvedValue({
              issues: [issue],
              project: storyProject,
              cacheUsed: false,
            });

            const runPromise = useCase.run(storyInput);
            await jest.runAllTimersAsync();
            await runPromise;

            expect(
              mockIssueRepository.updateStoryByProjectItemId,
            ).toHaveBeenCalledTimes(expectedWriteCount);
            if (expectedWriteCount === 1) {
              expect(
                mockIssueRepository.updateStoryByProjectItemId,
              ).toHaveBeenCalledWith(expect.anything(), 'item-12', 'story-1');
            }
          },
        );

        it('keeps restoring the other stories when one Story write fails', async () => {
          mockProjectRepository.getProject.mockResolvedValue(twoStoryProject);
          mockIssueRepository.getAllIssues.mockResolvedValue({
            issues: [
              titledStoryIssue({
                url: 'https://github.com/test-org/test-repo/issues/10',
                title: 'feature / StoryOne',
                itemId: 'item-10',
                storyOptionId: 'story-2',
                story: 'feature / StoryTwo',
              }),
              titledStoryIssue({
                url: 'https://github.com/test-org/test-repo/issues/11',
                title: 'feature / StoryTwo',
                itemId: 'item-11',
                storyOptionId: 'story-1',
                story: 'feature / StoryOne',
              }),
            ],
            project: twoStoryProject,
            cacheUsed: false,
          });
          mockIssueRepository.updateStoryByProjectItemId.mockRejectedValueOnce(
            new Error('temporary GraphQL failure'),
          );

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();
          await runPromise.catch(() => undefined);

          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).toHaveBeenCalledWith(expect.anything(), 'item-11', 'story-2');
        });
      });

      describe('storyOptionWriteFailures collection on unexpected write error (issue #2781)', () => {
        it('resolves run() without throwing and records a failure entry when the Story field write rejects unexpectedly', async () => {
          const distinctiveWriteError = new Error(
            'distinctive-story-write-failure-8f3c1a',
          );
          mockIssueRepository.updateStoryByProjectItemId.mockRejectedValueOnce(
            distinctiveWriteError,
          );

          const runPromise = useCase.run(storyInput);
          await jest.runAllTimersAsync();

          await expect(runPromise).resolves.not.toBeNull();
          const result = await runPromise;

          expect(result?.storyOptionWriteFailures).toHaveLength(1);
          expect(result?.storyOptionWriteFailures[0]).toEqual(
            expect.stringContaining(
              'https://github.com/test-org/test-repo/issues/99',
            ),
          );
          expect(result?.storyOptionWriteFailures[0]).toEqual(
            expect.stringContaining('distinctive-story-write-failure-8f3c1a'),
          );
        });

        it('resolves run() without throwing, logs via console.warn, and records no failure entry when the Story field write rejects with StaleProjectItemError', async () => {
          const warnSpy = jest
            .spyOn(console, 'warn')
            .mockImplementation(() => {});
          try {
            mockIssueRepository.updateStoryByProjectItemId.mockRejectedValueOnce(
              new StaleProjectItemError('item-abc'),
            );

            const runPromise = useCase.run(storyInput);
            await jest.runAllTimersAsync();

            await expect(runPromise).resolves.not.toBeNull();
            const result = await runPromise;

            expect(result?.storyOptionWriteFailures).toHaveLength(0);
            expect(warnSpy).toHaveBeenCalled();
          } finally {
            warnSpy.mockRestore();
          }
        });
      });

      describe('story issue lookup through the story issue list', () => {
        type RunResult = Awaited<
          ReturnType<HandleScheduledEventUseCase['run']>
        >;
        type StoryIssueWorld = {
          remoteIssues: Issue[];
          projectCache: Issue[];
        };
        type StoryIssueWorldCounts = {
          searchCalls: number;
          createdIssueCount: number;
          reopenedIssueCount: number;
        };

        const storyOneName = 'feature / StoryOne';
        const openStoryIssueListParams = {
          owner: 'test-org',
          repositoryName: 'test-repo',
          label: 'story',
          state: 'open',
        };

        const issueUrlOfNumber = (issueNumber: number): string =>
          `https://github.com/test-org/test-repo/issues/${issueNumber}`;

        const buildStoryIssue = (
          overrides: Pick<Issue, 'number'> & Partial<Issue>,
        ): Issue => ({
          nameWithOwner: 'test-org/test-repo',
          title: storyOneName,
          state: 'OPEN',
          status: 'Todo',
          story: null,
          storyOptionId: 'story-1',
          nextActionDate: null,
          nextActionHour: null,
          estimationMinutes: null,
          dependedIssueUrls: [],
          completionDate50PercentConfidence: null,
          url: issueUrlOfNumber(overrides.number),
          assignees: [],
          labels: ['story'],
          org: 'test-org',
          repo: 'test-repo',
          body: '',
          itemId: `item-${overrides.number}`,
          isPr: false,
          isInProgress: false,
          isClosed: false,
          createdAt: new Date('2024-01-01T00:00:00Z'),
          author: '',
          closingIssueReferenceUrls: [],
          plainCrossRepoIssueReferenceUrls: [],
          agent: null,
          stateReason: null,
          ...overrides,
        });

        const buildClosedStoryIssue = (
          overrides: Pick<Issue, 'number'> & Partial<Issue>,
        ): Issue =>
          buildStoryIssue({
            state: 'CLOSED',
            isClosed: true,
            stateReason: 'COMPLETED',
            ...overrides,
          });

        const blueStoryOptions = (
          storyNames: string[],
        ): Pick<StoryOption, 'name' | 'color'>[] =>
          storyNames.map((name) => ({ name, color: 'BLUE' }));

        const buildProjectWithStories = (
          storyOptions: Pick<StoryOption, 'name' | 'color'>[],
        ): Project => ({
          ...storyProject,
          story: {
            name: 'Story',
            fieldId: 'f2',
            databaseId: 2,
            workflowManagementStory: { id: 'wm-1', name: 'workflow' },
            stories: storyOptions.map((storyOption, index): StoryOption => ({
              id: `story-${index + 1}`,
              name: storyOption.name,
              color: storyOption.color,
              description: `${storyOption.name} description`,
            })),
          },
        });

        const installStoryIssueWorld = (
          project: Project,
          world: StoryIssueWorld,
        ): {
          reopenedIssueUrls: string[];
          createdIssueTitles: string[];
          takeCounts: () => StoryIssueWorldCounts;
        } => {
          const reopenedIssueUrls: string[] = [];
          const createdIssueTitles: string[] = [];
          let lastCreatedIssueNumber = 100;
          mockProjectRepository.getProject.mockResolvedValue(project);
          mockIssueRepository.getAllIssues.mockImplementation(async () => ({
            issues: [...world.projectCache],
            project,
            cacheUsed: true,
          }));
          mockIssueRepository.getIssueSummariesByLabelAndState.mockImplementation(
            async ({ label, state }) =>
              world.remoteIssues
                .filter(
                  (issue) =>
                    issue.labels.includes(label) &&
                    issue.isClosed === (state === 'closed'),
                )
                .map((issue) => ({ url: issue.url, title: issue.title })),
          );
          mockIssueRepository.getIssueByUrl.mockImplementation(
            async (url) =>
              world.remoteIssues.find((issue) => issue.url === url) ?? null,
          );
          mockIssueRepository.createNewIssue.mockImplementation(
            async (_org, _repo, title) => {
              lastCreatedIssueNumber += 1;
              createdIssueTitles.push(title);
              world.remoteIssues.unshift(
                buildStoryIssue({ number: lastCreatedIssueNumber, title }),
              );
              return lastCreatedIssueNumber;
            },
          );
          mockIssueRepository.appendIssueToProjectCache.mockImplementation(
            async (_projectId, issue) => {
              world.projectCache.push(issue);
            },
          );
          mockIssueRepository.reopenIssueByUrl.mockImplementation(
            async (url) => {
              reopenedIssueUrls.push(url);
            },
          );
          mockIssueRepository.searchIssue.mockResolvedValue([]);
          mockIssueRepository.searchIssues.mockResolvedValue([]);
          return {
            reopenedIssueUrls,
            createdIssueTitles,
            takeCounts: () => ({
              searchCalls:
                mockIssueRepository.searchIssue.mock.calls.length +
                mockIssueRepository.searchIssues.mock.calls.length,
              createdIssueCount: createdIssueTitles.length,
              reopenedIssueCount: reopenedIssueUrls.length,
            }),
          };
        };

        const buildUseCaseWithRealClosedStoryIssueReopen =
          (): HandleScheduledEventUseCase =>
            buildUseCase(
              new ClosedStoryIssueReopenUseCase(mockIssueRepository),
            );

        const runCycle = async (
          targetUseCase: HandleScheduledEventUseCase,
          input: Parameters<HandleScheduledEventUseCase['run']>[0] = storyInput,
        ): Promise<RunResult> => {
          const runPromise = targetUseCase.run(input);
          await jest.runAllTimersAsync();
          return runPromise;
        };

        const runTwoConsecutiveCycles = async (
          targetUseCase: HandleScheduledEventUseCase,
          takeCounts: () => StoryIssueWorldCounts,
        ): Promise<{
          results: [RunResult, RunResult];
          countsAfterEachCycle: [StoryIssueWorldCounts, StoryIssueWorldCounts];
        }> => {
          const firstResult = await runCycle(targetUseCase);
          const countsAfterFirstCycle = takeCounts();
          const secondResult = await runCycle(targetUseCase);
          const countsAfterSecondCycle = takeCounts();
          return {
            results: [firstResult, secondResult],
            countsAfterEachCycle: [
              countsAfterFirstCycle,
              countsAfterSecondCycle,
            ],
          };
        };

        const adoptedIssueUrlOf = (
          result: RunResult,
          storyId: string,
        ): string | null =>
          result?.storyIssues.get(storyId)?.storyIssue?.url ?? null;

        const requestedOpenStoryIssueListCount = (): number =>
          mockIssueRepository.getIssueSummariesByLabelAndState.mock.calls.filter(
            ([params]) => params.state === 'open',
          ).length;

        it.each([
          {
            name: 'creates the child option issue instead of treating the closed parent as its issue',
            storyNames: ['Expo', 'Expo payment'],
            remoteIssues: [buildStoryIssue({ number: 81, title: 'Expo' })],
            projectCache: [
              buildClosedStoryIssue({ number: 80, title: 'Expo' }),
            ],
            expectedCreatedTitles: ['Expo payment'],
          },
        ])(
          '$name',
          async ({
            storyNames,
            remoteIssues,
            projectCache,
            expectedCreatedTitles,
          }) => {
            const world: StoryIssueWorld = {
              remoteIssues,
              projectCache,
            };
            const { createdIssueTitles } = installStoryIssueWorld(
              buildProjectWithStories(blueStoryOptions(storyNames)),
              world,
            );

            await runCycle(buildUseCaseWithRealClosedStoryIssueReopen());

            expect(createdIssueTitles).toEqual(expectedCreatedTitles);
          },
        );

        afterEach(() => {
          mockIssueRepository.reopenIssueByUrl.mockReset();
          mockIssueRepository.searchIssues.mockReset();
          mockIssueRepository.appendIssueToProjectCache.mockReset();
          mockIssueRepository.createNewIssue.mockReset();
          mockIssueRepository.getIssueByUrl.mockReset();
        });

        it('does not call search for a story missing from the project cache when an open story issue with the same name exists', async () => {
          const world: StoryIssueWorld = {
            remoteIssues: [buildStoryIssue({ number: 77 })],
            projectCache: [],
          };
          const { takeCounts } = installStoryIssueWorld(
            buildProjectWithStories(blueStoryOptions([storyOneName])),
            world,
          );

          const { results, countsAfterEachCycle } =
            await runTwoConsecutiveCycles(
              buildUseCaseWithRealClosedStoryIssueReopen(),
              takeCounts,
            );

          expect(countsAfterEachCycle).toEqual([
            { searchCalls: 0, createdIssueCount: 0, reopenedIssueCount: 0 },
            { searchCalls: 0, createdIssueCount: 0, reopenedIssueCount: 0 },
          ]);
          expect(
            results.map((result) => adoptedIssueUrlOf(result, 'story-1')),
          ).toEqual([issueUrlOfNumber(77), issueUrlOfNumber(77)]);
        });

        it('adds a judged open issue to the project before writing its Story value when it is not on the board', async () => {
          const world: StoryIssueWorld = {
            remoteIssues: [
              buildStoryIssue({
                number: 77,
                itemId: '',
                storyOptionId: null,
                story: null,
              }),
            ],
            projectCache: [],
          };
          installStoryIssueWorld(
            buildProjectWithStories(blueStoryOptions([storyOneName])),
            world,
          );
          mockIssueRepository.addIssueToProject.mockResolvedValue(
            'added-project-item-77',
          );

          await runCycle(buildUseCaseWithRealClosedStoryIssueReopen());

          expect(mockIssueRepository.addIssueToProject).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'proj-1' }),
            issueUrlOfNumber(77),
          );
          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).toHaveBeenCalledWith(
            expect.anything(),
            'added-project-item-77',
            'story-1',
          );
          expect(
            mockIssueRepository.addIssueToProject.mock.invocationCallOrder[0],
          ).toBeLessThan(
            mockIssueRepository.updateStoryByProjectItemId.mock
              .invocationCallOrder[0],
          );
        });

        it('adds the open judged issue and ignores the closed board duplicate', async () => {
          const openIssue = buildStoryIssue({
            number: 77,
            itemId: '',
            storyOptionId: null,
            story: null,
          });
          const closedBoardIssue = buildClosedStoryIssue({
            number: 78,
            itemId: 'item-78',
          });
          const world: StoryIssueWorld = {
            remoteIssues: [openIssue],
            projectCache: [closedBoardIssue],
          };
          const { reopenedIssueUrls, createdIssueTitles } =
            installStoryIssueWorld(
              buildProjectWithStories(blueStoryOptions([storyOneName])),
              world,
            );
          mockIssueRepository.addIssueToProject.mockResolvedValue(
            'added-project-item-77',
          );

          await runCycle(buildUseCaseWithRealClosedStoryIssueReopen());

          expect(mockIssueRepository.addIssueToProject).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'proj-1' }),
            openIssue.url,
          );
          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).toHaveBeenCalledWith(
            expect.anything(),
            'added-project-item-77',
            'story-1',
          );
          expect(reopenedIssueUrls).not.toContain(closedBoardIssue.url);
          expect(createdIssueTitles).toEqual([]);
        });

        it('keeps processing other Stories when adding a judged open issue to the board fails', async () => {
          const distinctiveAddFailure = 'distinctive-add-failure-5b2e';
          const judgedIssueUrl = issueUrlOfNumber(77);
          const world: StoryIssueWorld = {
            remoteIssues: [
              buildStoryIssue({
                number: 77,
                itemId: '',
                storyOptionId: null,
                story: null,
              }),
            ],
            projectCache: [],
          };
          const { createdIssueTitles } = installStoryIssueWorld(
            buildProjectWithStories(
              blueStoryOptions([storyOneName, 'feature / StoryTwo']),
            ),
            world,
          );
          mockIssueRepository.addIssueToProject.mockImplementation(
            async (_project, issueUrl) => {
              if (issueUrl === judgedIssueUrl) {
                throw new Error(distinctiveAddFailure);
              }
              return 'added-project-item';
            },
          );

          const runPromise = runCycle(
            buildUseCaseWithRealClosedStoryIssueReopen(),
          );
          await expect(runPromise).resolves.not.toBeNull();
          const result = await runPromise;

          expect(createdIssueTitles).toContain('feature / StoryTwo');
          expect(result?.storyOptionWriteFailures).toEqual([
            expect.stringContaining(distinctiveAddFailure),
          ]);
        });

        it('does not add anything to the project when no judged open issue exists', async () => {
          const world: StoryIssueWorld = {
            remoteIssues: [buildClosedStoryIssue({ number: 77 })],
            projectCache: [],
          };
          const { reopenedIssueUrls } = installStoryIssueWorld(
            buildProjectWithStories(blueStoryOptions([storyOneName])),
            world,
          );

          await runCycle(buildUseCaseWithRealClosedStoryIssueReopen());

          expect(reopenedIssueUrls).toEqual([issueUrlOfNumber(77)]);
          expect(mockIssueRepository.addIssueToProject).not.toHaveBeenCalled();
          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).not.toHaveBeenCalled();
        });

        it('does not treat an issue linked only by its Story value as the Story issue', async () => {
          const valueOnlyIssue = buildStoryIssue({
            number: 77,
            title: 'unrelated task title',
            story: storyOneName,
            storyOptionId: 'story-1',
          });
          const world: StoryIssueWorld = {
            remoteIssues: [valueOnlyIssue],
            projectCache: [valueOnlyIssue],
          };
          const { createdIssueTitles } = installStoryIssueWorld(
            buildProjectWithStories(blueStoryOptions([storyOneName])),
            world,
          );

          await runCycle(buildUseCaseWithRealClosedStoryIssueReopen());

          expect(
            mockIssueRepository.updateStoryByProjectItemId,
          ).not.toHaveBeenCalledWith(
            expect.anything(),
            'item-77',
            expect.anything(),
          );
          expect(createdIssueTitles).toEqual([storyOneName]);
        });

        it('creates exactly one story issue when none exists and creates none in the following cycle', async () => {
          const world: StoryIssueWorld = {
            remoteIssues: [],
            projectCache: [],
          };
          const { takeCounts, createdIssueTitles } = installStoryIssueWorld(
            buildProjectWithStories(blueStoryOptions([storyOneName])),
            world,
          );

          const { results, countsAfterEachCycle } =
            await runTwoConsecutiveCycles(
              buildUseCaseWithRealClosedStoryIssueReopen(),
              takeCounts,
            );

          expect(countsAfterEachCycle).toEqual([
            { searchCalls: 0, createdIssueCount: 1, reopenedIssueCount: 0 },
            { searchCalls: 0, createdIssueCount: 1, reopenedIssueCount: 0 },
          ]);
          expect(createdIssueTitles).toEqual([storyOneName]);
          expect(
            world.remoteIssues.filter((issue) => issue.title === storyOneName),
          ).toHaveLength(1);
          expect(
            results.map((result) => adoptedIssueUrlOf(result, 'story-1')),
          ).toEqual([issueUrlOfNumber(101), issueUrlOfNumber(101)]);
          expect(world.projectCache.map((issue) => issue.url)).toEqual([
            issueUrlOfNumber(101),
          ]);
          expect(
            mockIssueRepository.getIssueSummariesByLabelAndState,
          ).toHaveBeenCalledWith(openStoryIssueListParams);
        });

        it('does not call search for a story whose open story issue is an archived project item and has a duplicate-titled sibling', async () => {
          const world: StoryIssueWorld = {
            remoteIssues: [
              buildStoryIssue({ number: 77 }),
              buildStoryIssue({ number: 60 }),
              buildClosedStoryIssue({ number: 40 }),
            ],
            projectCache: [
              buildStoryIssue({
                number: 5,
                title: 'unrelated task',
                labels: [],
              }),
            ],
          };
          const { takeCounts } = installStoryIssueWorld(
            buildProjectWithStories(blueStoryOptions([storyOneName])),
            world,
          );

          const { results, countsAfterEachCycle } =
            await runTwoConsecutiveCycles(
              buildUseCaseWithRealClosedStoryIssueReopen(),
              takeCounts,
            );

          expect(countsAfterEachCycle).toEqual([
            { searchCalls: 0, createdIssueCount: 0, reopenedIssueCount: 0 },
            { searchCalls: 0, createdIssueCount: 0, reopenedIssueCount: 0 },
          ]);
          expect(
            results.map((result) => adoptedIssueUrlOf(result, 'story-1')),
          ).toEqual([issueUrlOfNumber(77), issueUrlOfNumber(77)]);
          const requestedIssueUrls =
            mockIssueRepository.getIssueByUrl.mock.calls.map(([url]) => url);
          expect(requestedIssueUrls).not.toContain(issueUrlOfNumber(60));
          expect(requestedIssueUrls).not.toContain(issueUrlOfNumber(40));
        });

        it.each([1, 2, 5])(
          'requests the open story issue list exactly once when %i stories each have an open story issue',
          async (storyCount) => {
            const storyNames = Array.from(
              { length: storyCount },
              (_, index) => `feature / StoryNumber${index + 1}`,
            );
            const world: StoryIssueWorld = {
              remoteIssues: storyNames.map((title, index) =>
                buildStoryIssue({ number: 200 + index, title }),
              ),
              projectCache: [],
            };
            const { takeCounts } = installStoryIssueWorld(
              buildProjectWithStories(blueStoryOptions(storyNames)),
              world,
            );

            const result = await runCycle(useCase);

            expect(requestedOpenStoryIssueListCount()).toBe(1);
            expect(
              mockIssueRepository.getIssueSummariesByLabelAndState,
            ).toHaveBeenCalledWith(openStoryIssueListParams);
            expect(
              storyNames.map((_, index) =>
                adoptedIssueUrlOf(result, `story-${index + 1}`),
              ),
            ).toEqual(
              storyNames.map((_, index) => issueUrlOfNumber(200 + index)),
            );
            expect(takeCounts()).toEqual({
              searchCalls: 0,
              createdIssueCount: 0,
              reopenedIssueCount: 0,
            });
          },
        );

        it('requests the open story issue list exactly once when a story without an open story issue sits between two stories with one', async () => {
          const world: StoryIssueWorld = {
            remoteIssues: [
              buildStoryIssue({ number: 77, title: 'feature / StoryOne' }),
              buildStoryIssue({ number: 75, title: 'feature / StoryThree' }),
            ],
            projectCache: [],
          };
          const { takeCounts, createdIssueTitles } = installStoryIssueWorld(
            buildProjectWithStories(
              blueStoryOptions([
                'feature / StoryOne',
                'feature / StoryTwo',
                'feature / StoryThree',
              ]),
            ),
            world,
          );

          const result = await runCycle(useCase);

          expect(requestedOpenStoryIssueListCount()).toBe(1);
          expect(createdIssueTitles).toEqual(['feature / StoryTwo']);
          expect(
            ['story-1', 'story-2', 'story-3'].map((storyId) =>
              adoptedIssueUrlOf(result, storyId),
            ),
          ).toEqual([
            issueUrlOfNumber(77),
            issueUrlOfNumber(101),
            issueUrlOfNumber(75),
          ]);
          expect(takeCounts().searchCalls).toBe(0);
        });

        it.each([
          {
            description:
              'the first of two issues that share the story name when it is also the newer issue',
            listedIssues: [
              { number: 77, title: storyOneName },
              { number: 60, title: storyOneName },
            ],
            expectedAdoptedIssueNumber: 77,
            expectedCreatedIssueTitles: [],
          },
          {
            description:
              'the first of two issues that share the story name when it is the older issue',
            listedIssues: [
              { number: 60, title: storyOneName },
              { number: 77, title: storyOneName },
            ],
            expectedAdoptedIssueNumber: 60,
            expectedCreatedIssueTitles: [],
          },
          {
            description:
              'the exact-title issue that follows an issue whose title extends the story name',
            listedIssues: [
              { number: 78, title: `${storyOneName} fix` },
              { number: 77, title: storyOneName },
            ],
            expectedAdoptedIssueNumber: 77,
            expectedCreatedIssueTitles: [],
          },
          {
            description:
              'the exact-title issue that follows an issue whose title is a prefix of the story name',
            listedIssues: [
              { number: 78, title: 'feature / Story' },
              { number: 77, title: storyOneName },
            ],
            expectedAdoptedIssueNumber: 77,
            expectedCreatedIssueTitles: [],
          },
          {
            description:
              'a newly created issue when the only listed title differs in letter case',
            listedIssues: [{ number: 78, title: 'feature / storyone' }],
            expectedAdoptedIssueNumber: 101,
            expectedCreatedIssueTitles: [storyOneName],
          },
          {
            description: 'a newly created issue when the list is empty',
            listedIssues: [],
            expectedAdoptedIssueNumber: 101,
            expectedCreatedIssueTitles: [storyOneName],
          },
        ])(
          'adopts $description',
          async ({
            listedIssues,
            expectedAdoptedIssueNumber,
            expectedCreatedIssueTitles,
          }) => {
            const world: StoryIssueWorld = {
              remoteIssues: listedIssues.map((listedIssue) =>
                buildStoryIssue(listedIssue),
              ),
              projectCache: [],
            };
            const { takeCounts, createdIssueTitles, reopenedIssueUrls } =
              installStoryIssueWorld(
                buildProjectWithStories(blueStoryOptions([storyOneName])),
                world,
              );

            const result = await runCycle(useCase);

            expect(adoptedIssueUrlOf(result, 'story-1')).toBe(
              issueUrlOfNumber(expectedAdoptedIssueNumber),
            );
            expect(
              mockIssueRepository.getIssueByUrl.mock.calls.map(([url]) => url),
            ).toEqual([issueUrlOfNumber(expectedAdoptedIssueNumber)]);
            expect(createdIssueTitles).toEqual(expectedCreatedIssueTitles);
            expect(reopenedIssueUrls).toEqual([]);
            expect(takeCounts().searchCalls).toBe(0);
          },
        );

        it.each([
          {
            description:
              'the story already has an open issue in the project cache',
            storyOption: { name: storyOneName, color: 'BLUE' as const },
            projectCache: [buildStoryIssue({ number: 50 })],
            expectedAdoptedIssueUrl: issueUrlOfNumber(50),
          },
          {
            description: 'the story name starts with the regular prefix',
            storyOption: {
              name: 'regular / Maintenance',
              color: 'BLUE' as const,
            },
            projectCache: [],
            expectedAdoptedIssueUrl: null,
          },
          {
            description: 'the story color is GRAY',
            storyOption: { name: storyOneName, color: 'GRAY' as const },
            projectCache: [],
            expectedAdoptedIssueUrl: null,
          },
          {
            description:
              'the project cache holds a closed story issue for the story',
            storyOption: { name: storyOneName, color: 'BLUE' as const },
            projectCache: [buildClosedStoryIssue({ number: 50 })],
            expectedAdoptedIssueUrl: issueUrlOfNumber(77),
          },
        ])(
          'adopts no listed issue and creates no story issue when $description',
          async ({ storyOption, projectCache, expectedAdoptedIssueUrl }) => {
            const world: StoryIssueWorld = {
              remoteIssues: [
                buildStoryIssue({ number: 77, title: storyOption.name }),
              ],
              projectCache,
            };
            const { takeCounts, reopenedIssueUrls } = installStoryIssueWorld(
              buildProjectWithStories([storyOption]),
              world,
            );

            const result = await runCycle(useCase);

            expect(adoptedIssueUrlOf(result, 'story-1')).toBe(
              expectedAdoptedIssueUrl,
            );
            expect(mockIssueRepository.getIssueByUrl).not.toHaveBeenCalled();
            expect(reopenedIssueUrls).toEqual([]);
            expect(takeCounts()).toEqual({
              searchCalls: 0,
              createdIssueCount: 0,
              reopenedIssueCount: 0,
            });
          },
        );

        it('rejects without creating a story issue when the open story issue list lookup fails', async () => {
          mockIssueRepository.getIssueSummariesByLabelAndState.mockRejectedValue(
            new Error('open story issue list failure'),
          );

          const settledRun = useCase.run(storyInput).then(
            () => null,
            (error: unknown) => error,
          );
          await jest.runAllTimersAsync();
          const failure = await settledRun;

          expect(failure).toEqual(new Error('open story issue list failure'));
          expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        });

        it('adds a newly created story issue to the issues only after afterIssuesFetched has run', async () => {
          const world: StoryIssueWorld = {
            remoteIssues: [],
            projectCache: [],
          };
          installStoryIssueWorld(
            buildProjectWithStories(blueStoryOptions([storyOneName])),
            world,
          );
          let issueUrlsSeenByAfterIssuesFetched: string[] | null = null;

          const result = await runCycle(useCase, {
            ...storyInput,
            afterIssuesFetched: (_project, fetchedIssues) => {
              issueUrlsSeenByAfterIssuesFetched = fetchedIssues.map(
                (issue) => issue.url,
              );
            },
          });

          expect(issueUrlsSeenByAfterIssuesFetched).toEqual([]);
          expect(result?.issues.map((issue) => issue.url)).toEqual([
            issueUrlOfNumber(101),
          ]);
        });

        it('adds an adopted open story issue to the issues only after afterIssuesFetched has run', async () => {
          const world: StoryIssueWorld = {
            remoteIssues: [buildStoryIssue({ number: 77 })],
            projectCache: [],
          };
          installStoryIssueWorld(
            buildProjectWithStories(blueStoryOptions([storyOneName])),
            world,
          );
          let issueUrlsSeenByAfterIssuesFetched: string[] | null = null;

          const result = await runCycle(useCase, {
            ...storyInput,
            afterIssuesFetched: (_project, fetchedIssues) => {
              issueUrlsSeenByAfterIssuesFetched = fetchedIssues.map(
                (issue) => issue.url,
              );
            },
          });

          expect(issueUrlsSeenByAfterIssuesFetched).toEqual([]);
          expect(result?.issues.map((issue) => issue.url)).toEqual([
            issueUrlOfNumber(77),
          ]);
          expect(
            mockIssueRepository.appendIssueToProjectCache,
          ).not.toHaveBeenCalled();
        });
      });
    });

    describe('slow sweep failure isolation', () => {
      it('still invokes StartPreparationUseCase in the same cycle when a slow-sweep use case hits a GitHub rate limit, then rethrows that failure', async () => {
        mockDependedIssueURLRestoreUseCase.run.mockRejectedValueOnce(
          new Error(
            'Failed to fetch comments for https://github.com/test-org/test-repo/issues/1: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2024-01-01T00:59:00.000Z)',
          ),
        );
        mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
        mockIssueRepository.searchIssue.mockResolvedValue([]);
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          ['2024-01-01T00:00:00Z'],
        ]);
        mockDateRepository.now.mockResolvedValue(
          new Date('2024-01-01T00:10:00Z'),
        );
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});

        try {
          await expect(
            useCase.run({
              projectName: 'test-project',
              org: 'test-org',
              projectUrl: 'https://github.com/test-org/test-project',
              manager: 'test-manager',
              workingReport: {
                repo: 'test-repo',
                members: ['member1'],
                spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
              },
              urlOfStoryView: 'https://github.com/test-org/test-project/issues',
              disabled: false,
              startPreparation: {
                defaultAgentName: 'test-agent',
                configFilePath: '/path/to/config.yml',
                maximumPreparingIssuesCount: null,
                defaultLlmModelName: null,
                defaultLlmAgentName: null,
              },
            }),
          ).rejects.toThrow('Failed 1 operation(s) in runSlowSweepUseCases');

          expect(mockDependedIssueURLRestoreUseCase.run).toHaveBeenCalledTimes(
            1,
          );
          expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            expect.stringContaining('Slow sweep failed for project'),
            expect.any(Error),
          );
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });
    });

    describe('slow sweep failure hand-off to dispatch (round 2)', () => {
      const failingSweepInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'test-agent',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
          defaultLlmModelName: null,
          defaultLlmAgentName: null,
        },
      };

      beforeEach(() => {
        mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
        mockIssueRepository.searchIssue.mockResolvedValue([]);
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          ['2024-01-01T00:00:00Z'],
        ]);
        mockDateRepository.now.mockResolvedValue(
          new Date('2024-01-01T00:10:00Z'),
        );
      });

      it('passes the URL of a candidate whose depended issue URL restore failed to StartPreparationUseCase.run as blockedIssueUrls, and still rethrows the sweep failure', async () => {
        const blockedUrl = 'https://github.com/test-org/test-repo/issues/1';
        mockDependedIssueURLRestoreUseCase.run.mockImplementationOnce(
          async (input) => {
            input.onIssueRestoreFailed?.(blockedUrl);
            throw new Error(
              `Failed to fetch comments for ${blockedUrl}: HTTP 403 GitHub rate limit exceeded`,
            );
          },
        );
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});

        try {
          await expect(useCase.run(failingSweepInput)).rejects.toThrow(
            'Failed 1 operation(s) in runSlowSweepUseCases',
          );
          expect(mockStartPreparationUseCase.run).toHaveBeenCalledWith(
            expect.objectContaining({
              blockedIssueUrls: new Set([blockedUrl]),
            }),
          );
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });

      it('rejects with both errors when the slow sweep and the dispatch both fail', async () => {
        const sweepError = new Error('slow sweep restore failed');
        mockDependedIssueURLRestoreUseCase.run.mockRejectedValueOnce(
          sweepError,
        );
        const dispatchError = new Error('dispatch failed');
        mockStartPreparationUseCase.run.mockRejectedValueOnce(dispatchError);
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});

        try {
          const thrown: unknown = await useCase.run(failingSweepInput).then(
            () => null,
            (error: unknown) => error,
          );
          expect(thrown).toBeInstanceOf(AggregateError);
          const aggregatedErrors =
            thrown instanceof AggregateError ? thrown.errors : [];
          expect(aggregatedErrors).toHaveLength(2);
          expect(aggregatedErrors[0]).toBeInstanceOf(Error);
          expect(
            aggregatedErrors[0] instanceof Error
              ? aggregatedErrors[0].message
              : '',
          ).toContain(sweepError.message);
          expect(aggregatedErrors[1]).toBe(dispatchError);
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            expect.stringContaining('Slow sweep failed for project'),
            expect.any(Error),
          );
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });
      it('rethrows a worker host credential rejection unchanged when the slow sweep also fails', async () => {
        mockDependedIssueURLRestoreUseCase.run.mockRejectedValueOnce(
          new Error('slow sweep restore failed'),
        );
        const credentialError = new WorkerHostCredentialRejectedError({
          hostName: 'test-host',
          exitCode: 1,
          awStdoutLine: 'credential rejected',
          occurredAt: '2024-01-01T00:00:00Z',
        });
        mockStartPreparationUseCase.run.mockRejectedValueOnce(credentialError);
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});

        try {
          await expect(useCase.run(failingSweepInput)).rejects.toBe(
            credentialError,
          );
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });

      it('rethrows a worker host credential rejection unchanged and reports only a non-transient slow-sweep failure', async () => {
        const cases = [
          {
            sweepError: new Error('slow sweep restore failed'),
            reportsIncident: true,
          },
          {
            sweepError: new Error(
              'Failed to fetch comments for https://github.com/test-org/test-repo/issues/1: HTTP 403 GitHub rate limit exceeded, please retry shortly (resets at 2024-01-01T00:59:00.000Z)',
            ),
            reportsIncident: false,
          },
        ];
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});

        try {
          for (const testCase of cases) {
            jest.clearAllMocks();
            mockProjectRepository.getProject.mockResolvedValue(mock<Project>());
            mockIssueRepository.searchIssue.mockResolvedValue([]);
            mockSpreadsheetRepository.getSheet.mockResolvedValue([
              ['LastExecutionDateTime'],
              ['2024-01-01T00:00:00Z'],
            ]);
            mockDateRepository.now.mockResolvedValue(
              new Date('2024-01-01T00:10:00Z'),
            );
            mockDependedIssueURLRestoreUseCase.run.mockRejectedValueOnce(
              testCase.sweepError,
            );
            const credentialError = new WorkerHostCredentialRejectedError({
              hostName: 'test-host',
              exitCode: 1,
              awStdoutLine: 'credential rejected',
              occurredAt: '2024-01-01T00:00:00Z',
            });
            mockStartPreparationUseCase.run.mockRejectedValueOnce(
              credentialError,
            );

            await expect(useCase.run(failingSweepInput)).rejects.toBe(
              credentialError,
            );

            if (testCase.reportsIncident) {
              expect(mockIssueRepository.searchIssue).toHaveBeenCalledWith(
                expect.objectContaining({
                  title: 'Error in HandleScheduledEvent / workflow incident',
                }),
              );
              expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
                'test-org',
                'test-repo',
                'Error in HandleScheduledEvent / workflow incident',
                expect.stringContaining(testCase.sweepError.message),
                ['test-manager'],
                ['error'],
              );
            } else {
              expect(mockIssueRepository.searchIssue).not.toHaveBeenCalledWith(
                expect.objectContaining({
                  title: 'Error in HandleScheduledEvent / workflow incident',
                }),
              );
              expect(
                mockIssueRepository.createNewIssue,
              ).not.toHaveBeenCalledWith(
                expect.anything(),
                expect.anything(),
                'Error in HandleScheduledEvent / workflow incident',
                expect.anything(),
                expect.anything(),
                expect.anything(),
              );
              expect(
                mockIssueRepository.createCommentByUrl,
              ).not.toHaveBeenCalled();
            }
          }
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });
    });

    describe('slow sweep cadence', () => {
      const baseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'test-agent',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
          defaultLlmModelName: null,
          defaultLlmAgentName: null,
        },
      };

      it('should run slow sweep use cases when no LastSlowSweepDateTime is recorded', async () => {
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          ['2024-01-01T00:00:00Z'],
        ]);
        mockDateRepository.now.mockResolvedValue(
          new Date('2024-01-01T00:10:00Z'),
        );

        await useCase.run(baseInput);

        expect(mockUpdateIssueStatusByLabelUseCase.run).toHaveBeenCalled();
        expect(mockChangeStatusByStoryColorUseCase.run).toHaveBeenCalled();
        expect(mockCreateNewStoryByLabelUseCase.run).toHaveBeenCalled();
      });

      it('should skip slow sweep use cases but still update issue status by label when LastSlowSweepDateTime is within 600 seconds', async () => {
        const now = new Date('2024-01-01T00:10:00Z');
        const recentSlowSweep = new Date(
          now.getTime() - 300 * 1000,
        ).toISOString();
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          [
            '2024-01-01T00:00:00Z',
            '',
            '',
            'LastSlowSweepDateTime',
            recentSlowSweep,
          ],
        ]);
        mockDateRepository.now.mockResolvedValue(now);

        await useCase.run(baseInput);

        expect(mockUpdateIssueStatusByLabelUseCase.run).toHaveBeenCalled();
        expect(mockChangeStatusByStoryColorUseCase.run).toHaveBeenCalled();
        expect(
          mockSetDependedIssueUrlForOpenTaskPRsUseCase.run,
        ).toHaveBeenCalled();
      });

      it('should run the new story label use case on a loop where slow sweep is skipped', async () => {
        const now = new Date('2024-01-01T00:10:00Z');
        const recentSlowSweep = new Date(
          now.getTime() - 300 * 1000,
        ).toISOString();
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          [
            '2024-01-01T00:00:00Z',
            '',
            '',
            'LastSlowSweepDateTime',
            recentSlowSweep,
          ],
        ]);
        mockDateRepository.now.mockResolvedValue(now);

        await useCase.run(baseInput);

        expect(mockCreateNewStoryByLabelUseCase.run).toHaveBeenCalledTimes(1);
      });

      it('should still run preparation use cases even when slow sweep is skipped', async () => {
        const now = new Date('2024-01-01T00:10:00Z');
        const recentSlowSweep = new Date(
          now.getTime() - 300 * 1000,
        ).toISOString();
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          [
            '2024-01-01T00:00:00Z',
            '',
            '',
            'LastSlowSweepDateTime',
            recentSlowSweep,
          ],
        ]);
        mockDateRepository.now.mockResolvedValue(now);

        await useCase.run(baseInput);

        expect(mockStartPreparationUseCase.run).toHaveBeenCalled();
      });

      it('should run slow sweep use cases when LastSlowSweepDateTime is exactly 600 seconds ago', async () => {
        const now = new Date('2024-01-01T00:10:00Z');
        const exactThresholdSlowSweep = new Date(
          now.getTime() - 600 * 1000,
        ).toISOString();
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          [
            '2024-01-01T00:00:00Z',
            '',
            '',
            'LastSlowSweepDateTime',
            exactThresholdSlowSweep,
          ],
        ]);
        mockDateRepository.now.mockResolvedValue(now);

        await useCase.run(baseInput);

        expect(mockUpdateIssueStatusByLabelUseCase.run).toHaveBeenCalled();
      });

      it('should update LastSlowSweepDateTime in spreadsheet when slow sweep runs', async () => {
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          ['2024-01-01T00:00:00Z'],
        ]);
        const now = new Date('2024-01-01T00:10:00Z');
        mockDateRepository.now.mockResolvedValue(now);

        await useCase.run(baseInput);

        const updateCellCalls = mockSpreadsheetRepository.updateCell.mock.calls;
        const slowSweepHeaderCall = updateCellCalls.find(
          (call) => call[2] === 1 && call[3] === 3,
        );
        const slowSweepValueCall = updateCellCalls.find(
          (call) => call[2] === 1 && call[3] === 4,
        );
        expect(slowSweepHeaderCall).toBeDefined();
        expect(slowSweepHeaderCall?.[4]).toBe('LastSlowSweepDateTime');
        expect(slowSweepValueCall).toBeDefined();
        expect(slowSweepValueCall?.[4]).toBe(now.toISOString());
      });

      it('should not update LastSlowSweepDateTime when slow sweep is skipped', async () => {
        const now = new Date('2024-01-01T00:10:00Z');
        const recentSlowSweep = new Date(
          now.getTime() - 300 * 1000,
        ).toISOString();
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          [
            '2024-01-01T00:00:00Z',
            '',
            '',
            'LastSlowSweepDateTime',
            recentSlowSweep,
          ],
        ]);
        mockDateRepository.now.mockResolvedValue(now);

        await useCase.run(baseInput);

        const updateCellCalls = mockSpreadsheetRepository.updateCell.mock.calls;
        const slowSweepValueCall = updateCellCalls.find(
          (call) => call[2] === 1 && call[3] === 4,
        );
        expect(slowSweepValueCall).toBeUndefined();
      });
    });

    describe('updateIssueStatusByLabelUseCase runs every cycle (issue #2864)', () => {
      const project: Project = {
        ...mock<Project>(),
        url: 'https://github.com/orgs/test-org/projects/1',
      };
      const issues: Issue[] = [mock<Issue>()];
      const storyObjectMap: StoryObjectMap = new Map();
      const now = new Date('2024-01-01T00:10:00Z');
      const baseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'test-agent',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
        },
      };

      afterEach(() => {
        mockUpdateIssueStatusByLabelUseCase.run.mockReset();
        mockIssueNoStatusUpdateUseCase.run.mockReset();
      });

      it('invokes updateIssueStatusByLabelUseCase.run exactly once per call to runEachUseCases whether runSlowSweep is true or false', async () => {
        const runSlowSweepValues: boolean[] = [true, false];
        for (const runSlowSweep of runSlowSweepValues) {
          jest.clearAllMocks();

          await useCase.runEachUseCases(
            baseInput,
            project,
            issues,
            false,
            [],
            storyObjectMap,
            runSlowSweep,
            now,
          );

          expect(mockUpdateIssueStatusByLabelUseCase.run).toHaveBeenCalledTimes(
            1,
          );
        }
      });

      it('returns the launched worker count from start preparation', async () => {
        mockStartPreparationUseCase.run.mockImplementationOnce(async () =>
          Object.assign({ rotationOrder: null }, { launchedWorkerCount: 2 }),
        );

        await expect(
          useCase.runEachUseCases(
            baseInput,
            project,
            issues,
            false,
            [],
            storyObjectMap,
            false,
            now,
          ),
        ).resolves.toEqual(expect.objectContaining({ launchedWorkerCount: 2 }));
      });

      it('passes existing preparation arguments and maxConcurrentWorkers to both dispatches', async () => {
        const earlyIssue = mock<Issue>();
        earlyIssue.isPr = false;
        earlyIssue.url = 'https://github.com/test-org/test-repo/issues/10';
        earlyIssue.status = 'Awaiting Workspace';
        earlyIssue.agent = 'test-agent';
        earlyIssue.labels = [];
        const lateIssue = mock<Issue>();
        lateIssue.isPr = false;
        lateIssue.url = 'https://github.com/test-org/test-repo/issues/11';
        lateIssue.status = 'Todo';
        lateIssue.agent = null;
        lateIssue.labels = [];
        const project = mock<Project>();
        mockStartPreparationUseCase.run.mockResolvedValue({
          rotationOrder: null,
        });
        const startPreparationInput = {
          ...baseInput.startPreparation,
          allowedIssueAuthors: ['allowed-author'],
          maxConcurrentWorkers: 37,
        };

        await useCase.runEachUseCases(
          {
            ...baseInput,
            allowedIssueAuthors: ['allowed-author'],
            startPreparation: startPreparationInput,
          },
          project,
          [earlyIssue, lateIssue],
          false,
          [],
          storyObjectMap,
          false,
          now,
        );

        expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(2);
        expect(mockStartPreparationUseCase.run.mock.calls).toEqual(
          expect.arrayContaining([
            [
              expect.objectContaining({
                maximumPreparingIssuesCount: null,
                allowedIssueAuthors: ['allowed-author'],
                onlyIssueUrls: new Set([earlyIssue.url]),
                maxConcurrentWorkers: 37,
              }),
            ],
            [expect.objectContaining({ maxConcurrentWorkers: 37 })],
          ]),
        );
      });

      it('invokes updateIssueStatusByLabelUseCase.run before issueNoStatusUpdateUseCase.run and startPreparationUseCase.run whether runSlowSweep is true or false', async () => {
        const runSlowSweepValues: boolean[] = [true, false];
        for (const runSlowSweep of runSlowSweepValues) {
          jest.clearAllMocks();
          const callOrder: string[] = [];
          mockUpdateIssueStatusByLabelUseCase.run.mockImplementation(
            async () => {
              callOrder.push('updateIssueStatusByLabel');
            },
          );
          mockIssueNoStatusUpdateUseCase.run.mockImplementation(async () => {
            callOrder.push('issueNoStatusUpdate');
          });
          mockStartPreparationUseCase.run.mockImplementation(async () => {
            callOrder.push('startPreparation');
            return { rotationOrder: null };
          });
          mockNonPreparationWorkerScopeStopUseCase.run.mockResolvedValue({
            stoppedScopeUnitNames: [],
          });

          await useCase.runEachUseCases(
            baseInput,
            project,
            issues,
            false,
            [],
            storyObjectMap,
            runSlowSweep,
            now,
          );

          expect(callOrder).toEqual([
            'updateIssueStatusByLabel',
            'issueNoStatusUpdate',
            'startPreparation',
          ]);
        }
      });

      it('still invokes issueNoStatusUpdateUseCase.run and startPreparationUseCase.run in the same cycle when updateIssueStatusByLabelUseCase.run rejects and runSlowSweep is false', async () => {
        mockUpdateIssueStatusByLabelUseCase.run.mockRejectedValueOnce(
          new Error('UpdateIssueStatusByLabelUseCase exploded'),
        );

        await useCase.runEachUseCases(
          baseInput,
          project,
          issues,
          false,
          [],
          storyObjectMap,
          false,
          now,
        );

        expect(mockUpdateIssueStatusByLabelUseCase.run).toHaveBeenCalledTimes(
          1,
        );
        expect(mockIssueNoStatusUpdateUseCase.run).toHaveBeenCalledTimes(1);
        expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
      });

      it('logs a daily security scan rejection and still starts preparation', async () => {
        const scanError = new Error('scan failed');
        mockDailySecurityScanUseCase.run.mockRejectedValueOnce(scanError);
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});

        try {
          await expect(
            useCase.runEachUseCases(
              {
                ...baseInput,
                dailySecurityScan: {
                  scanBaseDirectory: '/repos',
                  targetHourUtc: 5,
                },
              },
              project,
              issues,
              false,
              [new Date('2024-01-01T00:00:00Z')],
              storyObjectMap,
              false,
              now,
            ),
          ).resolves.toEqual({ rotationOrder: null });

          expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
          expect(
            consoleErrorSpy.mock.calls
              .flat()
              .some(
                (value) =>
                  typeof value === 'string' && value.includes('scan failed'),
              ),
          ).toBe(true);
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });

      it('passes the project repositories list to the daily security scan', async () => {
        const cases: {
          label: string;
          projectScope: {
            org: string;
            repositories: string[] | null;
            listedRepositoriesOfOtherProjects: string[];
            ownsUnlistedRepositoriesOfOwner: boolean;
          } | null;
          expectedRepositories: string[] | null;
        }[] = [
          {
            label: 'project scope with a repositories list',
            projectScope: {
              org: 'example-org',
              repositories: ['client-org/client-app'],
              listedRepositoriesOfOtherProjects: [],
              ownsUnlistedRepositoriesOfOwner: false,
            },
            expectedRepositories: ['client-org/client-app'],
          },
          {
            label: 'project scope without a repositories list',
            projectScope: {
              org: 'example-org',
              repositories: null,
              listedRepositoriesOfOtherProjects: [],
              ownsUnlistedRepositoriesOfOwner: true,
            },
            expectedRepositories: null,
          },
          {
            label: 'no project scope',
            projectScope: null,
            expectedRepositories: null,
          },
        ];

        for (const testCase of cases) {
          mockDailySecurityScanUseCase.run.mockClear();

          await useCase.runEachUseCases(
            {
              ...baseInput,
              projectScope: testCase.projectScope,
              dailySecurityScan: {
                scanBaseDirectory: '/repos',
                targetHourUtc: 5,
              },
            },
            project,
            issues,
            false,
            [new Date('2024-01-01T00:00:00Z')],
            storyObjectMap,
            false,
            now,
          );

          expect({
            label: testCase.label,
            repositories:
              mockDailySecurityScanUseCase.run.mock.calls[0]?.[0].repositories,
          }).toEqual({
            label: testCase.label,
            repositories: testCase.expectedRepositories,
          });
        }
      });

      it('still runs updateIssueStatusByLabelUseCase.run, issueNoStatusUpdateUseCase.run and startPreparationUseCase.run in the cycle when runSlowSweepUseCases rejects its aggregate error', async () => {
        mockActionAnnouncementUseCase.run.mockRejectedValueOnce(
          new Error('ActionAnnouncementUseCase exploded'),
        );

        await expect(
          useCase.runEachUseCases(
            baseInput,
            project,
            issues,
            false,
            [],
            storyObjectMap,
            true,
            now,
          ),
        ).rejects.toThrow('ActionAnnouncementUseCase exploded');

        expect(mockUpdateIssueStatusByLabelUseCase.run).toHaveBeenCalledTimes(
          1,
        );
        expect(mockIssueNoStatusUpdateUseCase.run).toHaveBeenCalledTimes(1);
        expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
      });
    });

    describe('setWorkflowManagementIssueToStoryUseCase and setNoStoryIssueToStoryUseCase run every cycle (issue #2951)', () => {
      const project: Project = {
        ...mock<Project>(),
        url: 'https://github.com/orgs/test-org/projects/1',
      };
      const issues: Issue[] = [mock<Issue>()];
      const storyObjectMap: StoryObjectMap = new Map();
      const now = new Date('2024-01-01T00:10:00Z');
      const baseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'test-agent',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
        },
      };

      afterEach(() => {
        mockSetWorkflowManagementIssueToStoryUseCase.run.mockReset();
        mockSetNoStoryIssueToStoryUseCase.run.mockReset();
        mockIssueNoStatusUpdateUseCase.run.mockReset();
        mockStartPreparationUseCase.run.mockReset();
      });

      it('invokes setWorkflowManagementIssueToStoryUseCase.run and setNoStoryIssueToStoryUseCase.run exactly once per call to runEachUseCases whether runSlowSweep is true or false', async () => {
        const runSlowSweepValues: boolean[] = [true, false];
        for (const runSlowSweep of runSlowSweepValues) {
          jest.clearAllMocks();

          await useCase.runEachUseCases(
            baseInput,
            project,
            issues,
            false,
            [],
            storyObjectMap,
            runSlowSweep,
            now,
          );

          expect(
            mockSetWorkflowManagementIssueToStoryUseCase.run,
          ).toHaveBeenCalledTimes(1);
          expect(mockSetNoStoryIssueToStoryUseCase.run).toHaveBeenCalledTimes(
            1,
          );
        }
      });

      it('invokes setWorkflowManagementIssueToStoryUseCase.run and setNoStoryIssueToStoryUseCase.run before issueNoStatusUpdateUseCase.run and startPreparationUseCase.run whether runSlowSweep is true or false', async () => {
        const runSlowSweepValues: boolean[] = [true, false];
        for (const runSlowSweep of runSlowSweepValues) {
          jest.clearAllMocks();
          const callOrder: string[] = [];
          mockSetWorkflowManagementIssueToStoryUseCase.run.mockImplementation(
            async () => {
              callOrder.push('setWorkflowManagementIssueToStory');
            },
          );
          mockSetNoStoryIssueToStoryUseCase.run.mockImplementation(async () => {
            callOrder.push('setNoStoryIssueToStory');
          });
          mockIssueNoStatusUpdateUseCase.run.mockImplementation(async () => {
            callOrder.push('issueNoStatusUpdate');
          });
          mockStartPreparationUseCase.run.mockImplementation(async () => {
            callOrder.push('startPreparation');
            return { rotationOrder: null };
          });
          mockNonPreparationWorkerScopeStopUseCase.run.mockResolvedValue({
            stoppedScopeUnitNames: [],
          });

          await useCase.runEachUseCases(
            baseInput,
            project,
            issues,
            false,
            [],
            storyObjectMap,
            runSlowSweep,
            now,
          );

          expect(callOrder).toEqual([
            'setWorkflowManagementIssueToStory',
            'setNoStoryIssueToStory',
            'issueNoStatusUpdate',
            'startPreparation',
          ]);
        }
      });

      it('still invokes issueNoStatusUpdateUseCase.run and startPreparationUseCase.run in the same cycle when setWorkflowManagementIssueToStoryUseCase.run rejects', async () => {
        mockSetWorkflowManagementIssueToStoryUseCase.run.mockRejectedValueOnce(
          new Error('SetWorkflowManagementIssueToStoryUseCase exploded'),
        );

        await useCase.runEachUseCases(
          baseInput,
          project,
          issues,
          false,
          [],
          storyObjectMap,
          false,
          now,
        );

        expect(
          mockSetWorkflowManagementIssueToStoryUseCase.run,
        ).toHaveBeenCalledTimes(1);
        expect(mockIssueNoStatusUpdateUseCase.run).toHaveBeenCalledTimes(1);
        expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
      });

      it('still invokes issueNoStatusUpdateUseCase.run and startPreparationUseCase.run in the same cycle when setNoStoryIssueToStoryUseCase.run rejects', async () => {
        mockSetNoStoryIssueToStoryUseCase.run.mockRejectedValueOnce(
          new Error('SetNoStoryIssueToStoryUseCase exploded'),
        );

        await useCase.runEachUseCases(
          baseInput,
          project,
          issues,
          false,
          [],
          storyObjectMap,
          false,
          now,
        );

        expect(mockSetNoStoryIssueToStoryUseCase.run).toHaveBeenCalledTimes(1);
        expect(mockIssueNoStatusUpdateUseCase.run).toHaveBeenCalledTimes(1);
        expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
      });
    });

    describe('depended issue URL removal cadence', () => {
      const baseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'test-agent',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
        },
      };
      const project: Project = {
        ...mock<Project>(),
        url: 'https://github.com/orgs/test-org/projects/1',
      };
      const issues: Issue[] = [mock<Issue>()];
      const storyObjectMap: StoryObjectMap = new Map();
      const scheduleSlowSweep = (): void => {
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          ['2024-01-01T00:00:00Z'],
        ]);
        mockDateRepository.now.mockResolvedValue(
          new Date('2024-01-01T00:10:00Z'),
        );
      };
      const skipSlowSweep = (): void => {
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          [
            '2024-01-01T00:00:00Z',
            '',
            '',
            'LastSlowSweepDateTime',
            '2024-01-01T00:05:00Z',
          ],
        ]);
        mockDateRepository.now.mockResolvedValue(
          new Date('2024-01-01T00:10:00Z'),
        );
      };
      const recordCallOrder = (): string[] => {
        const callOrder: string[] = [];
        mockClearDependedIssueURLUseCase.run.mockImplementation(async () => {
          callOrder.push('run');
        });
        mockClearDependedIssueURLUseCase.removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue.mockImplementation(
          async () => {
            callOrder.push(
              'removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue',
            );
          },
        );
        mockStartPreparationUseCase.run.mockImplementation(async () => {
          callOrder.push('startPreparation');
          return { rotationOrder: null };
        });
        return callOrder;
      };
      const resetDependedIssueUrlRemovalMocks = (): void => {
        mockClearDependedIssueURLUseCase.run.mockReset();
        mockClearDependedIssueURLUseCase.removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue.mockReset();
      };

      beforeEach(() => {
        resetDependedIssueUrlRemovalMocks();
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues,
          project,
          cacheUsed: false,
        });
        mockIssueRepository.searchIssue.mockResolvedValue([]);
      });

      afterEach(() => {
        resetDependedIssueUrlRemovalMocks();
      });

      it('removes the resolved depended issue URLs of issues with a closed depended issue from the issue list the cycle fetched once, before start preparation, when the slow sweep is skipped', async () => {
        skipSlowSweep();
        const callOrder = recordCallOrder();

        await useCase.run(baseInput);

        expect(callOrder).toEqual([
          'removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue',
          'startPreparation',
        ]);
        const removalCalls =
          mockClearDependedIssueURLUseCase
            .removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue
            .mock.calls;
        expect(removalCalls).toHaveLength(1);
        expect(removalCalls[0][0].project).toBe(project);
        expect(removalCalls[0][0].issues).toBe(issues);
        expect(mockIssueRepository.getAllIssues).toHaveBeenCalledTimes(1);
      });

      it('runs the full depended issue URL clear once with the cycle issue list before start preparation, and not the closed depended issue removal, when the slow sweep runs', async () => {
        scheduleSlowSweep();
        const callOrder = recordCallOrder();

        await useCase.run({
          ...baseInput,
          allowedDependencyRepoNameWithOwner: 'some-org/some-repo',
        });

        expect(callOrder).toEqual(['run', 'startPreparation']);
        const runCalls = mockClearDependedIssueURLUseCase.run.mock.calls;
        expect(runCalls).toHaveLength(1);
        expect(runCalls[0][0].project).toBe(project);
        expect(runCalls[0][0].issues).toBe(issues);
        expect(runCalls[0][0].cacheUsed).toBe(false);
        expect(runCalls[0][0].allowedExternalRepoNameWithOwner).toBe(
          'some-org/some-repo',
        );
        expect(mockIssueRepository.getAllIssues).toHaveBeenCalledTimes(1);
      });

      it('threads cacheUsed: true from a cache-fallback fetch cycle into the depended issue URL clear, so a cache-derived cycle is treated conservatively like any other', async () => {
        scheduleSlowSweep();
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues,
          project,
          cacheUsed: true,
        });
        const callOrder = recordCallOrder();

        await useCase.run({
          ...baseInput,
          allowedDependencyRepoNameWithOwner: 'some-org/some-repo',
        });

        expect(callOrder).toEqual(['run', 'startPreparation']);
        const runCalls = mockClearDependedIssueURLUseCase.run.mock.calls;
        expect(runCalls).toHaveLength(1);
        expect(runCalls[0][0].project).toBe(project);
        expect(runCalls[0][0].issues).toBe(issues);
        expect(runCalls[0][0].cacheUsed).toBe(true);
        expect(runCalls[0][0].allowedExternalRepoNameWithOwner).toBe(
          'some-org/some-repo',
        );
        expect(mockIssueRepository.getAllIssues).toHaveBeenCalledTimes(1);
      });

      it('removes the resolved depended issue URLs of issues with a closed depended issue when start preparation is not configured and the slow sweep is skipped', async () => {
        await useCase.runEachUseCases(
          { ...baseInput, startPreparation: null },
          project,
          issues,
          true,
          [],
          storyObjectMap,
          false,
          new Date('2024-01-01T00:10:00Z'),
        );

        expect(
          mockClearDependedIssueURLUseCase
            .removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue
            .mock.calls,
        ).toHaveLength(1);
        expect(mockClearDependedIssueURLUseCase.run).not.toHaveBeenCalled();
      });

      it('logs the failure and still starts preparation, without reporting a workflow incident, when the removal fails while the slow sweep is skipped', async () => {
        const removalError = new Error(
          'Failed to remove resolved depended issue URLs from 1 issue(s): https://github.com/test-org/test-repo/issues/1: clear mutation failed',
        );
        mockClearDependedIssueURLUseCase.removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue.mockRejectedValueOnce(
          removalError,
        );
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});
        skipSlowSweep();
        try {
          const result = await useCase.run(baseInput);

          expect(result?.issues).toBe(issues);
          expect(consoleErrorSpy.mock.calls).toEqual([
            [
              '[HandleScheduledEvent] Failed to remove resolved depended issue URLs for project https://github.com/orgs/test-org/projects/1: Failed to remove resolved depended issue URLs from 1 issue(s): https://github.com/test-org/test-repo/issues/1: clear mutation failed',
              removalError,
            ],
          ]);
          expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
          expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });

      it('logs a failure that is not an Error instance as text and still starts preparation when the slow sweep is skipped', async () => {
        mockClearDependedIssueURLUseCase.removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue.mockRejectedValueOnce(
          'unexpected rejection value',
        );
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});
        try {
          await useCase.runEachUseCases(
            baseInput,
            project,
            issues,
            true,
            [],
            storyObjectMap,
            false,
            new Date('2024-01-01T00:10:00Z'),
          );

          expect(consoleErrorSpy.mock.calls).toEqual([
            [
              '[HandleScheduledEvent] Failed to remove resolved depended issue URLs for project https://github.com/orgs/test-org/projects/1: unexpected rejection value',
              'unexpected rejection value',
            ],
          ]);
          expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });

      it('rejects, reports the workflow incident and still starts preparation in the same cycle when the full depended issue URL clear fails during the slow sweep', async () => {
        scheduleSlowSweep();
        const clearError = new Error('clear mutation failed');
        mockClearDependedIssueURLUseCase.run.mockRejectedValueOnce(clearError);

        await expect(useCase.run(baseInput)).rejects.toThrow(
          clearError.message,
        );

        expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
        expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
          'test-org',
          'test-repo',
          'Error in HandleScheduledEvent / workflow incident',
          expect.stringContaining('clear mutation failed'),
          ['test-manager'],
          ['error'],
        );
      });
    });

    describe('staleTaskPullRequestCloseUseCase evaluatedAt', () => {
      const baseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      it('passes now as evaluatedAt to staleTaskPullRequestCloseUseCase.run during slow sweep', async () => {
        const fixedNow = new Date('2024-06-15T12:00:00Z');
        mockDateRepository.now.mockResolvedValue(fixedNow);

        await useCase.run(baseInput);

        expect(mockStaleTaskPullRequestCloseUseCase.run).toHaveBeenCalledWith(
          expect.objectContaining({ evaluatedAt: fixedNow }),
        );
      });
    });

    describe('afterIssuesFetched callback', () => {
      it('calls the callback with project and issues from getAllIssues, before runEachUseCases', async () => {
        const callOrder: string[] = [];
        const mockProject = mock<Project>();
        const mockIssues = [mock<Issue>()];
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: mockIssues,
          project: mockProject,
          cacheUsed: false,
        });

        const afterIssuesFetched = jest
          .fn()
          .mockImplementation(async () => callOrder.push('afterIssuesFetched'));

        const runEachUseCasesSpy = jest
          .spyOn(useCase, 'runEachUseCases')
          .mockImplementation(async () => {
            callOrder.push('runEachUseCases');
            return { rotationOrder: null };
          });

        try {
          await useCase.run({
            projectName: 'test-project',
            org: 'test-org',
            projectUrl: 'https://github.com/test-org/test-project',
            manager: 'test-manager',
            workingReport: {
              repo: 'test-repo',
              members: ['member1'],
              spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
            },
            urlOfStoryView: 'https://github.com/test-org/test-project/issues',
            disabled: false,
            afterIssuesFetched,
          });
        } finally {
          runEachUseCasesSpy.mockRestore();
        }

        expect(afterIssuesFetched).toHaveBeenCalledTimes(1);
        expect(afterIssuesFetched).toHaveBeenCalledWith(
          mockProject,
          mockIssues,
        );
        expect(callOrder.indexOf('afterIssuesFetched')).toBeLessThan(
          callOrder.indexOf('runEachUseCases'),
        );
      });

      it('does not call afterIssuesFetched when it is null', async () => {
        const afterIssuesFetched = jest.fn();
        await useCase.run({
          projectName: 'test-project',
          org: 'test-org',
          projectUrl: 'https://github.com/test-org/test-project',
          manager: 'test-manager',
          workingReport: {
            repo: 'test-repo',
            members: ['member1'],
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
          },
          urlOfStoryView: 'https://github.com/test-org/test-project/issues',
          disabled: false,
          afterIssuesFetched: null,
        });
        expect(afterIssuesFetched).not.toHaveBeenCalled();
      });
    });

    describe('workflow incident issue deduplication in catch block', () => {
      const errorInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      beforeEach(() => {
        mockIssueRepository.searchIssue.mockResolvedValue([]);
      });

      it('should create a new incident issue when none exists for a non-transient error', async () => {
        const nonTransientError = new Error(
          'something went wrong unexpectedly',
        );
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          nonTransientError,
        );

        await expect(useCase.run(errorInput)).rejects.toThrow(
          'something went wrong unexpectedly',
        );

        expect(mockIssueRepository.searchIssue).toHaveBeenCalledWith(
          expect.objectContaining({
            owner: 'test-org',
            repositoryName: 'test-repo',
            type: 'issue',
            state: 'open',
            title: 'Error in HandleScheduledEvent / workflow incident',
          }),
        );
        expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
          'test-org',
          'test-repo',
          'Error in HandleScheduledEvent / workflow incident',
          expect.stringContaining('something went wrong unexpectedly'),
          ['test-manager'],
          ['error'],
        );
        expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
          'test-org',
          'test-repo',
          'Error in HandleScheduledEvent / workflow incident',
          expect.not.stringContaining('From: :robot:'),
          ['test-manager'],
          ['error'],
        );
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });

      it('should add a comment to the existing incident issue when one already exists', async () => {
        const nonTransientError = new Error(
          'something went wrong unexpectedly',
        );
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          nonTransientError,
        );
        const existingIssueUrl =
          'https://github.com/test-org/test-repo/issues/42';
        mockIssueRepository.searchIssue.mockResolvedValue([
          {
            url: existingIssueUrl,
            title: 'Error in HandleScheduledEvent / workflow incident',
            number: '42',
          },
        ]);

        await expect(useCase.run(errorInput)).rejects.toThrow(
          'something went wrong unexpectedly',
        );

        expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
          existingIssueUrl,
          expect.stringContaining('something went wrong unexpectedly'),
        );
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'Error in HandleScheduledEvent / workflow incident',
          expect.anything(),
          expect.anything(),
          expect.anything(),
        );
      });

      it('should retry once and succeed when createCommentByUrl first fails with a transient 502 error while reporting to the existing incident issue, backing off via the injected sleep before retrying, then still rethrow the original non-transient error', async () => {
        const nonTransientError = new Error(
          'something went wrong unexpectedly',
        );
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          nonTransientError,
        );
        const existingIssueUrl =
          'https://github.com/test-org/test-repo/issues/42';
        mockIssueRepository.searchIssue.mockResolvedValue([
          {
            url: existingIssueUrl,
            title: 'Error in HandleScheduledEvent / workflow incident',
            number: '42',
          },
        ]);
        const transientCommentError = Object.assign(
          new Error(
            'Failed to create comment via GitHub REST API: 502 Bad Gateway',
          ),
          { name: 'GitHubCommentCreateHttpError', statusCode: 502 },
        );
        mockIssueRepository.createCommentByUrl
          .mockRejectedValueOnce(transientCommentError)
          .mockResolvedValueOnce({
            id: 1,
            author: '',
            body: 'something went wrong unexpectedly',
            createdAt: new Date(0),
          });
        const mockSleep = jest
          .fn<Promise<void>, [number]>()
          .mockResolvedValue(undefined);
        const retryingUseCase = new HandleScheduledEventUseCase(
          mockProjectRequiredFieldCreateUseCase,
          mockSetupTowerDefenceProjectUseCase,
          mockActionAnnouncementUseCase,
          mockSetWorkflowManagementIssueToStoryUseCase,
          mockClearPastNextActionDateHourUseCase,
          mockClearDependedIssueURLUseCase,
          mockSetDependedIssueUrlForOpenTaskPRsUseCase,
          mockStaleTaskPullRequestCloseUseCase,
          mockCreateEstimationIssueUseCase,
          mockChangeStatusByStoryColorUseCase,
          mockDependedIssueURLRestoreUseCase,
          mockSetNoStoryIssueToStoryUseCase,
          mockCreateNewStoryByLabelUseCase,
          mockAssignNoAssigneeIssueToManagerUseCase,
          mockUpdateIssueStatusByLabelUseCase,
          mockIssueNoStatusUpdateUseCase,
          mockStartPreparationUseCase,
          mockRevertOrphanedPreparationUseCase,
          mockNonPreparationWorkerScopeStopUseCase,
          mockConflictedIssueRevertUseCase,
          mockOwnerRepliedIssueRevertUseCase,
          mockClosedAwaitingOwnerIssueRevertUseCase,
          mockRevertNotReadyReviewQueueIssueUseCase,
          mockAgentDesignationLabelAdoptUseCase,
          mockUpdateRateLimitCacheUseCase,
          mockDailySecurityScanUseCase,
          mockAdvanceQualityCheckUseCase,
          mockReopenedDoneIssueRevertUseCase,
          mockClosedStoryIssueReopenUseCase,
          mockDateRepository,
          mockSpreadsheetRepository,
          mockProjectRepository,
          mockIssueRepository,
          mockIssueAgentCommentWakeUseCase,
          mockSleep,
        );

        await expect(retryingUseCase.run(errorInput)).rejects.toThrow(
          'something went wrong unexpectedly',
        );

        expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledTimes(2);
        expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledWith(
          existingIssueUrl,
          expect.stringContaining('something went wrong unexpectedly'),
        );
        expect(mockSleep).toHaveBeenCalledTimes(1);
      });

      it('should not re-post when createCommentByUrl first fails with a transient 502 error while reporting to the existing incident issue and a duplicate comment is found on re-check, then still rethrow the original non-transient error', async () => {
        const nonTransientError = new Error(
          'something went wrong unexpectedly',
        );
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          nonTransientError,
        );
        const existingIssueUrl =
          'https://github.com/test-org/test-repo/issues/42';
        mockIssueRepository.searchIssue.mockResolvedValue([
          {
            url: existingIssueUrl,
            title: 'Error in HandleScheduledEvent / workflow incident',
            number: '42',
          },
        ]);
        const transientCommentError = Object.assign(
          new Error(
            'Failed to create comment via GitHub REST API: 502 Bad Gateway',
          ),
          { name: 'GitHubCommentCreateHttpError', statusCode: 502 },
        );
        mockIssueRepository.createCommentByUrl.mockRejectedValueOnce(
          transientCommentError,
        );
        mockIssueRepository.getIssueOrPullRequestComments
          .mockResolvedValueOnce([])
          .mockImplementationOnce(async () => [
            {
              id: 2,
              author: 'bot',
              body:
                mockIssueRepository.createCommentByUrl.mock.calls[0]?.[1] ?? '',
              createdAt: new Date(),
            },
          ]);
        const mockSleep = jest
          .fn<Promise<void>, [number]>()
          .mockResolvedValue(undefined);
        const retryingUseCase = new HandleScheduledEventUseCase(
          mockProjectRequiredFieldCreateUseCase,
          mockSetupTowerDefenceProjectUseCase,
          mockActionAnnouncementUseCase,
          mockSetWorkflowManagementIssueToStoryUseCase,
          mockClearPastNextActionDateHourUseCase,
          mockClearDependedIssueURLUseCase,
          mockSetDependedIssueUrlForOpenTaskPRsUseCase,
          mockStaleTaskPullRequestCloseUseCase,
          mockCreateEstimationIssueUseCase,
          mockChangeStatusByStoryColorUseCase,
          mockDependedIssueURLRestoreUseCase,
          mockSetNoStoryIssueToStoryUseCase,
          mockCreateNewStoryByLabelUseCase,
          mockAssignNoAssigneeIssueToManagerUseCase,
          mockUpdateIssueStatusByLabelUseCase,
          mockIssueNoStatusUpdateUseCase,
          mockStartPreparationUseCase,
          mockRevertOrphanedPreparationUseCase,
          mockNonPreparationWorkerScopeStopUseCase,
          mockConflictedIssueRevertUseCase,
          mockOwnerRepliedIssueRevertUseCase,
          mockClosedAwaitingOwnerIssueRevertUseCase,
          mockRevertNotReadyReviewQueueIssueUseCase,
          mockAgentDesignationLabelAdoptUseCase,
          mockUpdateRateLimitCacheUseCase,
          mockDailySecurityScanUseCase,
          mockAdvanceQualityCheckUseCase,
          mockReopenedDoneIssueRevertUseCase,
          mockClosedStoryIssueReopenUseCase,
          mockDateRepository,
          mockSpreadsheetRepository,
          mockProjectRepository,
          mockIssueRepository,
          mockIssueAgentCommentWakeUseCase,
          mockSleep,
        );

        await expect(retryingUseCase.run(errorInput)).rejects.toThrow(
          'something went wrong unexpectedly',
        );

        expect(mockIssueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
        expect(mockSleep).toHaveBeenCalledTimes(1);
      });

      it('should not create or comment an incident issue for a transient 401 error', async () => {
        const transientError = new Error('HttpError: 401 Unauthorized');
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          transientError,
        );

        await expect(useCase.run(errorInput)).rejects.toThrow('401');

        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });

      it('should not create or comment a workflow incident for a worker host credential rejection', async () => {
        const error = new WorkerHostCredentialRejectedError({
          hostName: 'worker-a',
          exitCode: 77,
          awStdoutLine:
            'gh api rate_limit failed (gh: Bad credentials (HTTP 401))',
          occurredAt: '2024-01-01T00:00:00.000Z',
        });
        mockStartPreparationUseCase.run.mockRejectedValueOnce(error);

        await expect(
          useCase.run({
            ...errorInput,
            startPreparation: {
              defaultAgentName: 'test-agent',
              configFilePath: '/path/to/config.yml',
              maximumPreparingIssuesCount: null,
            },
          }),
        ).rejects.toBe(error);

        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalledWith(
          expect.objectContaining({
            title: 'Error in HandleScheduledEvent / workflow incident',
          }),
        );
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'Error in HandleScheduledEvent / workflow incident',
          expect.anything(),
          expect.anything(),
          expect.anything(),
        );
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });

      it('should not create or comment an incident issue for a transient 429 rate limit error', async () => {
        const transientError = new Error('API rate limit exceeded 429');
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          transientError,
        );

        await expect(useCase.run(errorInput)).rejects.toThrow('429');

        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });

      it('should not create or comment an incident issue for a transient 502 error', async () => {
        const transientError = new Error('502 Bad Gateway');
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          transientError,
        );

        await expect(useCase.run(errorInput)).rejects.toThrow('502');

        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });

      it('should not create or comment an incident issue for a transient 503 error', async () => {
        const transientError = new Error('503 Service Unavailable');
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          transientError,
        );

        await expect(useCase.run(errorInput)).rejects.toThrow('503');

        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });

      it('should not create or comment an incident issue for a GraphQL RATE_LIMIT error', async () => {
        const transientError = new Error('GraphQL error: RATE_LIMIT exceeded');
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          transientError,
        );

        await expect(useCase.run(errorInput)).rejects.toThrow('RATE_LIMIT');

        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });

      it('should not create or comment an incident issue for a GraphQL transient error whose message wraps the GitHub phrase onto a later line', async () => {
        const transientError = new Error(
          'updateProjectField failed: projectId=PVT_x, fieldId=PVTSSF_x, itemId=PVTI_x, value={"singleSelectOptionId":"abc"}\nSomething went wrong while executing your query on 2026-12-10T17:05:04Z. Please include `AE4C:185E9E:1B045B8:4D66AF2:6B1ADBBE` when reporting this issue.',
        );
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          transientError,
        );

        await expect(useCase.run(errorInput)).rejects.toThrow(
          'Something went wrong',
        );

        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });

      it('should not create or comment an incident issue for a bad credentials error', async () => {
        const transientError = new Error('Bad credentials');
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          transientError,
        );

        await expect(useCase.run(errorInput)).rejects.toThrow(
          'Bad credentials',
        );

        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });

      it('should not create or comment an incident issue for a fetch AbortSignal timeout DOMException', async () => {
        const timeoutError = new DOMException(
          'The operation was aborted due to timeout',
          'TimeoutError',
        );
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          timeoutError,
        );

        await expect(useCase.run(errorInput)).rejects.toThrow(
          'The operation was aborted due to timeout',
        );

        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });

      it('should not create or comment an incident issue for a ky TimeoutError (matched by error name)', async () => {
        const timeoutError = new Error(
          'Request timed out: POST https://api.github.com/graphql',
        );
        timeoutError.name = 'TimeoutError';
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          timeoutError,
        );

        await expect(useCase.run(errorInput)).rejects.toThrow(
          'Request timed out',
        );

        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });

      it('should not create or comment an incident issue for a request timed out error (matched by message)', async () => {
        const timeoutError = new Error(
          'Request timed out: POST https://api.github.com/graphql',
        );
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          timeoutError,
        );

        await expect(useCase.run(errorInput)).rejects.toThrow(
          'Request timed out',
        );

        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });

      it('should not create or comment an incident issue for a stale story option ID error', async () => {
        const staleOptionError = new Error(
          'The single select option Id does not belong to the field',
        );
        mockCreateNewStoryByLabelUseCase.run.mockRejectedValueOnce(
          staleOptionError,
        );

        await expect(useCase.run(errorInput)).rejects.toThrow(
          'does not belong to the field',
        );

        expect(mockIssueRepository.searchIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(mockIssueRepository.createCommentByUrl).not.toHaveBeenCalled();
      });
    });

    describe('spreadsheet access failure error issue creation', () => {
      const failureInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      it('should create an error issue and rethrow when spreadsheet read fails in findTargetDateAndUpdateLastExecutionDateTime', async () => {
        const readError = new Error('boom on getSheet');
        mockSpreadsheetRepository.getSheet.mockRejectedValueOnce(readError);

        await expect(useCase.run(failureInput)).rejects.toThrow(
          'boom on getSheet',
        );

        expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
          failureInput.org,
          failureInput.workingReport.repo,
          'Error in HandleScheduledEvent / spreadsheet read failure',
          expect.stringContaining(failureInput.workingReport.spreadsheetUrl),
          [failureInput.manager],
          ['error'],
        );
        const body = mockIssueRepository.createNewIssue.mock.calls[0][3];
        expect(body).toContain('Operation: read');
        expect(body).toContain('boom on getSheet');
        expect(body).toContain(readError.stack ?? '');
        expect(body).not.toContain('From: :robot:');
      });

      it('should create an error issue and rethrow when spreadsheet write fails in findTargetDateAndUpdateLastExecutionDateTime', async () => {
        const writeError = new Error('boom on updateCell');
        mockSpreadsheetRepository.getSheet.mockResolvedValueOnce([
          ['LastExecutionDateTime'],
          ['2024-01-01T00:00:00Z'],
        ]);
        mockSpreadsheetRepository.updateCell.mockRejectedValueOnce(writeError);

        await expect(useCase.run(failureInput)).rejects.toThrow(
          'boom on updateCell',
        );

        expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
          failureInput.org,
          failureInput.workingReport.repo,
          'Error in HandleScheduledEvent / spreadsheet write failure',
          expect.stringContaining(failureInput.workingReport.spreadsheetUrl),
          [failureInput.manager],
          ['error'],
        );
        const body = mockIssueRepository.createNewIssue.mock.calls[0][3];
        expect(body).toContain('Operation: write');
        expect(body).toContain('boom on updateCell');
        expect(body).toContain(writeError.stack ?? '');
        expect(body).not.toContain('From: :robot:');
      });
    });

    describe('transient spreadsheet API error containment', () => {
      const transientInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      const createGaxiosLikeError = (
        message: string,
        status?: number,
        code?: string,
      ): Error => {
        const error: Error & {
          status?: number;
          code?: string;
          response?: { status?: number };
        } = new Error(message);
        error.name = 'GaxiosError';
        if (status !== undefined) {
          error.status = status;
          error.response = { status };
        }
        if (code !== undefined) {
          error.code = code;
        }
        return error;
      };

      let warnSpy: jest.SpyInstance;
      beforeEach(() => {
        warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      });
      afterEach(() => {
        warnSpy.mockRestore();
      });

      it('should skip the spreadsheet read and continue the cycle when getSheet fails with a gaxios HTTP 500 error', async () => {
        mockSpreadsheetRepository.getSheet.mockRejectedValue(
          createGaxiosLikeError('Internal error encountered.', 500),
        );

        const result = await useCase.run(transientInput);

        expect(result).not.toBeNull();
        expect(result?.targetDateTimes).toEqual([]);
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalled();
        expect(
          mockRevertNotReadyReviewQueueIssueUseCase.run,
        ).toHaveBeenCalled();
      });

      it('should skip the spreadsheet write and continue the cycle when updateCell fails with a gaxios HTTP 503 error', async () => {
        mockSpreadsheetRepository.updateCell.mockRejectedValue(
          createGaxiosLikeError('The service is currently unavailable.', 503),
        );

        const result = await useCase.run(transientInput);

        expect(result).not.toBeNull();
        expect(result?.targetDateTimes).toEqual([]);
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalled();
        expect(
          mockRevertNotReadyReviewQueueIssueUseCase.run,
        ).toHaveBeenCalled();
      });

      it('should skip the spreadsheet operation and continue the cycle when getSheet fails with a gaxios HTTP 429 rate limit error', async () => {
        mockSpreadsheetRepository.getSheet.mockRejectedValue(
          createGaxiosLikeError('Quota exceeded', 429),
        );

        const result = await useCase.run(transientInput);

        expect(result).not.toBeNull();
        expect(result?.targetDateTimes).toEqual([]);
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalled();
        expect(
          mockRevertNotReadyReviewQueueIssueUseCase.run,
        ).toHaveBeenCalled();
      });

      it('should skip the spreadsheet operation and continue the cycle when getSheet fails with a gaxios network error without an HTTP status', async () => {
        mockSpreadsheetRepository.getSheet.mockRejectedValue(
          createGaxiosLikeError('socket hang up', undefined, 'ECONNRESET'),
        );

        const result = await useCase.run(transientInput);

        expect(result).not.toBeNull();
        expect(result?.targetDateTimes).toEqual([]);
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalled();
        expect(
          mockRevertNotReadyReviewQueueIssueUseCase.run,
        ).toHaveBeenCalled();
      });

      it('should skip the spreadsheet operation and continue the cycle when getSheet fails with a gaxios internal error carrying no status field (matched by message)', async () => {
        mockSpreadsheetRepository.getSheet.mockRejectedValue(
          createGaxiosLikeError('Internal error encountered.'),
        );

        const result = await useCase.run(transientInput);

        expect(result).not.toBeNull();
        expect(result?.targetDateTimes).toEqual([]);
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalled();
        expect(
          mockRevertNotReadyReviewQueueIssueUseCase.run,
        ).toHaveBeenCalled();
      });

      it('should create an error issue and rethrow when getSheet fails with a gaxios HTTP 401 authentication error', async () => {
        mockSpreadsheetRepository.getSheet.mockRejectedValue(
          createGaxiosLikeError('Invalid Credentials', 401),
        );

        await expect(useCase.run(transientInput)).rejects.toThrow(
          'Invalid Credentials',
        );

        expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
          transientInput.org,
          transientInput.workingReport.repo,
          'Error in HandleScheduledEvent / spreadsheet read failure',
          expect.stringContaining(transientInput.workingReport.spreadsheetUrl),
          [transientInput.manager],
          ['error'],
        );
      });

      it('should create an error issue and rethrow when getSheet fails with a gaxios HTTP 403 permission error', async () => {
        mockSpreadsheetRepository.getSheet.mockRejectedValue(
          createGaxiosLikeError('The caller does not have permission', 403),
        );

        await expect(useCase.run(transientInput)).rejects.toThrow(
          'The caller does not have permission',
        );

        expect(mockIssueRepository.createNewIssue).toHaveBeenCalledWith(
          transientInput.org,
          transientInput.workingReport.repo,
          'Error in HandleScheduledEvent / spreadsheet read failure',
          expect.stringContaining(transientInput.workingReport.spreadsheetUrl),
          [transientInput.manager],
          ['error'],
        );
      });
    });

    describe('transient API errors from projectRequiredFieldCreateUseCase and setupTowerDefenceProjectUseCase', () => {
      const transientSetupInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      let warnSpy: jest.SpyInstance;
      beforeEach(() => {
        mockSpreadsheetRepository.updateCell.mockResolvedValue(undefined);
        warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      });
      afterEach(() => {
        warnSpy.mockRestore();
      });

      it('should skip field setup and continue the cycle when projectRequiredFieldCreateUseCase throws a transient 403 error', async () => {
        mockProjectRequiredFieldCreateUseCase.run.mockRejectedValueOnce(
          new Error(
            'Request failed with status code 403: GET https://api.github.com/orgs/test-org/projectsV2/18/fields?per_page=100',
          ),
        );

        const result = await useCase.run(transientSetupInput);

        expect(result).not.toBeNull();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'Error in HandleScheduledEvent / workflow incident',
          expect.anything(),
          expect.anything(),
          expect.anything(),
        );
        expect(warnSpy).toHaveBeenCalled();
        expect(mockUpdateIssueStatusByLabelUseCase.run).toHaveBeenCalled();
      });

      it('should skip field setup and continue the cycle when projectRequiredFieldCreateUseCase throws a GraphQL transient error whose message wraps the GitHub phrase onto a later line', async () => {
        mockProjectRequiredFieldCreateUseCase.run.mockRejectedValueOnce(
          new Error(
            'updateProjectField failed: projectId=PVT_x, fieldId=PVTSSF_x, itemId=PVTI_x, value={"singleSelectOptionId":"abc"}\nSomething went wrong while executing your query on 2026-12-10T17:05:04Z. Please include `AE4C:185E9E:1B045B8:4D66AF2:6B1ADBBE` when reporting this issue.',
          ),
        );

        const result = await useCase.run(transientSetupInput);

        expect(result).not.toBeNull();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'Error in HandleScheduledEvent / workflow incident',
          expect.anything(),
          expect.anything(),
          expect.anything(),
        );
        expect(warnSpy).toHaveBeenCalled();
        expect(mockUpdateIssueStatusByLabelUseCase.run).toHaveBeenCalled();
      });

      it('should skip project setup and continue the cycle when setupTowerDefenceProjectUseCase throws a GraphQL transient error whose message wraps the GitHub phrase onto a later line', async () => {
        mockSetupTowerDefenceProjectUseCase.run.mockRejectedValueOnce(
          new Error(
            'updateProjectField failed: projectId=PVT_x, fieldId=PVTSSF_x, itemId=PVTI_x, value={"singleSelectOptionId":"abc"}\nSomething went wrong while executing your query on 2026-12-10T17:05:04Z. Please include `AE4C:185E9E:1B045B8:4D66AF2:6B1ADBBE` when reporting this issue.',
          ),
        );

        const result = await useCase.run(transientSetupInput);

        expect(result).not.toBeNull();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'Error in HandleScheduledEvent / workflow incident',
          expect.anything(),
          expect.anything(),
          expect.anything(),
        );
        expect(warnSpy).toHaveBeenCalled();
        expect(mockUpdateIssueStatusByLabelUseCase.run).toHaveBeenCalled();
      });

      it('should skip project setup and continue the cycle when setupTowerDefenceProjectUseCase throws a transient 403 error', async () => {
        mockSetupTowerDefenceProjectUseCase.run.mockRejectedValueOnce(
          new Error(
            'Request failed with status code 403: GET https://api.github.com/orgs/test-org/projectsV2/18/fields?per_page=100',
          ),
        );

        const result = await useCase.run(transientSetupInput);

        expect(result).not.toBeNull();
        expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'Error in HandleScheduledEvent / workflow incident',
          expect.anything(),
          expect.anything(),
          expect.anything(),
        );
        expect(warnSpy).toHaveBeenCalled();
        expect(mockUpdateIssueStatusByLabelUseCase.run).toHaveBeenCalled();
      });

      it.each([
        {
          name: 'project required field creation',
          reject: () =>
            mockProjectRequiredFieldCreateUseCase.run.mockRejectedValueOnce(
              new AggregateError([
                new Error(
                  'Something went wrong while executing your query on 2026-12-10T17:07:44Z',
                ),
                new Error('request failed due to a network error'),
              ]),
            ),
          run: () => mockProjectRequiredFieldCreateUseCase.run,
        },
        {
          name: 'project setup',
          reject: () =>
            mockSetupTowerDefenceProjectUseCase.run.mockRejectedValueOnce(
              new AggregateError([
                new Error(
                  'Something went wrong while executing your query on 2026-12-10T17:07:44Z',
                ),
                new Error('request failed due to a network error'),
              ]),
            ),
          run: () => mockSetupTowerDefenceProjectUseCase.run,
        },
      ])(
        'continues after an all-transient AggregateError from $name',
        async ({ reject, run }) => {
          reject();
          const result = await useCase.run(transientSetupInput);

          expect(result).not.toBeNull();
          expect(run()).toHaveBeenCalled();
          expect(warnSpy).toHaveBeenCalled();
        },
      );

      it.each([
        {
          name: 'project required field creation',
          reject: () =>
            mockProjectRequiredFieldCreateUseCase.run.mockRejectedValueOnce(
              new AggregateError([
                new Error(
                  'Something went wrong while executing your query on 2026-12-10T17:07:44Z',
                ),
                new Error('Validation Failed'),
              ]),
            ),
          run: () => mockProjectRequiredFieldCreateUseCase.run,
        },
        {
          name: 'project setup',
          reject: () =>
            mockSetupTowerDefenceProjectUseCase.run.mockRejectedValueOnce(
              new AggregateError([
                new Error(
                  'Something went wrong while executing your query on 2026-12-10T17:07:44Z',
                ),
                new Error('Validation Failed'),
              ]),
            ),
          run: () => mockSetupTowerDefenceProjectUseCase.run,
        },
      ])(
        'rethrows a mixed AggregateError from $name',
        async ({ reject, run }) => {
          reject();

          await expect(useCase.run(transientSetupInput)).rejects.toBeInstanceOf(
            AggregateError,
          );
          expect(run()).toHaveBeenCalled();
        },
      );
    });

    describe('empty targetDateTimes handling', () => {
      const emptyTargetInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      it('should not crash and should skip the LastExecutionDateTime write when lastExecutionDateTime is within 60 seconds of now', async () => {
        const lastExecution = '2024-01-01T00:00:00Z';
        const now = new Date('2024-01-01T00:00:30Z');
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          ['', '', lastExecution],
        ]);
        mockDateRepository.now.mockResolvedValue(now);

        const result = await useCase.run(emptyTargetInput);

        expect(result).not.toBeNull();
        expect(result?.targetDateTimes).toEqual([]);
        const updateCellCalls = mockSpreadsheetRepository.updateCell.mock.calls;
        const lastExecutionWrite = updateCellCalls.find(
          (call) => call[2] === 1 && call[3] === 2,
        );
        expect(lastExecutionWrite).toBeUndefined();
      });

      it('should not crash and should skip the LastExecutionDateTime write when lastExecutionDateTime equals now', async () => {
        const sameTime = '2024-01-01T00:00:00Z';
        mockSpreadsheetRepository.getSheet.mockResolvedValue([
          ['LastExecutionDateTime'],
          ['', '', sameTime],
        ]);
        mockDateRepository.now.mockResolvedValue(new Date(sameTime));

        const result = await useCase.run(emptyTargetInput);

        expect(result).not.toBeNull();
        expect(result?.targetDateTimes).toEqual([]);
        const updateCellCalls = mockSpreadsheetRepository.updateCell.mock.calls;
        const lastExecutionWrite = updateCellCalls.find(
          (call) => call[2] === 1 && call[3] === 2,
        );
        expect(lastExecutionWrite).toBeUndefined();
      });
    });

    describe('autoAdvanceQualityCheckEnabled', () => {
      const baseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      it('does not call advanceQualityCheckUseCase when autoAdvanceQualityCheckEnabled is absent', async () => {
        await useCase.run(baseInput);

        expect(mockAdvanceQualityCheckUseCase.run).not.toHaveBeenCalled();
      });

      it('does not call advanceQualityCheckUseCase when autoAdvanceQualityCheckEnabled is false', async () => {
        await useCase.run({
          ...baseInput,
          startPreparation: {
            defaultAgentName: 'agent1',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: null,
            autoAdvanceQualityCheckEnabled: false,
          },
        });

        expect(mockAdvanceQualityCheckUseCase.run).not.toHaveBeenCalled();
      });

      it('calls advanceQualityCheckUseCase when autoAdvanceQualityCheckEnabled is true', async () => {
        const mockProject = mock<Project>();
        const mockIssues: Issue[] = [];
        const fixedNow = new Date('2024-06-15T12:00:00Z');
        mockDateRepository.now.mockResolvedValue(fixedNow);
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: mockIssues,
          project: mockProject,
          cacheUsed: false,
        });

        await useCase.run({
          ...baseInput,
          startPreparation: {
            defaultAgentName: 'agent1',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: null,
            autoAdvanceQualityCheckEnabled: true,
          },
        });

        expect(mockAdvanceQualityCheckUseCase.run).toHaveBeenCalledWith(
          expect.objectContaining({
            project: mockProject,
            issues: mockIssues,
            evaluatedAt: fixedNow,
          }),
        );
      });

      it('passes awaitingOwnerStatus to advanceQualityCheckUseCase when configured', async () => {
        const mockProject = mock<Project>();
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [],
          project: mockProject,
          cacheUsed: false,
        });

        await useCase.run({
          ...baseInput,
          startPreparation: {
            defaultAgentName: 'agent1',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: null,
            autoAdvanceQualityCheckEnabled: true,
            awaitingOwnerStatus: 'Custom Review Status',
          },
        });

        expect(mockAdvanceQualityCheckUseCase.run).toHaveBeenCalledWith(
          expect.objectContaining({
            awaitingOwnerStatusName: 'Custom Review Status',
          }),
        );
      });

      it('continues to startPreparationUseCase when qualityCheckAdvanceUseCase.run rejects', async () => {
        mockAdvanceQualityCheckUseCase.run.mockRejectedValue(
          new AggregateError(
            [new Error('GitHub API rate limit')],
            'Failed to advance 1 issue(s) from Awaiting Owner to Done',
          ),
        );

        await useCase.run({
          ...baseInput,
          startPreparation: {
            defaultAgentName: 'agent1',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: null,
            autoAdvanceQualityCheckEnabled: true,
          },
        });

        expect(mockStartPreparationUseCase.run).toHaveBeenCalled();
      });
    });

    describe('reopenedDoneIssueRevertUseCase', () => {
      const baseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      it('does not call reopenedDoneIssueRevertUseCase when startPreparation is absent', async () => {
        await useCase.run(baseInput);

        expect(mockReopenedDoneIssueRevertUseCase.run).not.toHaveBeenCalled();
      });

      it('does not call reopenedDoneIssueRevertUseCase when autoRevertReopenedDoneEnabled is absent', async () => {
        await useCase.run({
          ...baseInput,
          startPreparation: {
            defaultAgentName: 'agent1',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: null,
            autoAdvanceQualityCheckEnabled: false,
          },
        });

        expect(mockReopenedDoneIssueRevertUseCase.run).not.toHaveBeenCalled();
      });

      it('does not call reopenedDoneIssueRevertUseCase when autoRevertReopenedDoneEnabled is false', async () => {
        await useCase.run({
          ...baseInput,
          startPreparation: {
            defaultAgentName: 'agent1',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: null,
            autoAdvanceQualityCheckEnabled: false,
            autoRevertReopenedDoneEnabled: false,
          },
        });

        expect(mockReopenedDoneIssueRevertUseCase.run).not.toHaveBeenCalled();
      });

      it('calls reopenedDoneIssueRevertUseCase with project and issues when autoRevertReopenedDoneEnabled is true', async () => {
        const mockProject = mock<Project>();
        const mockIssues: Issue[] = [];
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: mockIssues,
          project: mockProject,
          cacheUsed: false,
        });

        await useCase.run({
          ...baseInput,
          startPreparation: {
            defaultAgentName: 'agent1',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: null,
            autoAdvanceQualityCheckEnabled: false,
            autoRevertReopenedDoneEnabled: true,
          },
        });

        expect(mockReopenedDoneIssueRevertUseCase.run).toHaveBeenCalledWith({
          project: mockProject,
          issues: mockIssues,
        });
      });

      it('continues to startPreparationUseCase when reopenedDoneIssueRevertUseCase.run rejects', async () => {
        mockReopenedDoneIssueRevertUseCase.run.mockRejectedValue(
          new AggregateError(
            [new Error('GitHub API error')],
            'Failed to revert 1 reopened Done issue(s)',
          ),
        );

        await useCase.run({
          ...baseInput,
          startPreparation: {
            defaultAgentName: 'agent1',
            configFilePath: '/path/to/config.yml',
            maximumPreparingIssuesCount: null,
            autoAdvanceQualityCheckEnabled: false,
            autoRevertReopenedDoneEnabled: true,
          },
        });

        expect(mockStartPreparationUseCase.run).toHaveBeenCalled();
      });
    });

    describe('revertOrphanedPreparationUseCase call-site isolation (criterion 5)', () => {
      const baseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'aw',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
          preparationProcessCheckCommand: 'pgrep -f "{URL}"',
        },
      };

      it('logs the error and continues to startPreparationUseCase, without the cycle rejecting, when revertOrphanedPreparationUseCase.run rejects with an AggregateError', async () => {
        mockRevertOrphanedPreparationUseCase.run.mockRejectedValue(
          new AggregateError(
            [new Error('GraphQL rate limit exceeded')],
            'RevertOrphanedPreparationUseCase: failed to revert 1 issue(s): https://github.com/user/repo/issues/1 (GraphQL rate limit exceeded)',
          ),
        );

        await useCase.run(baseInput);

        expect(mockStartPreparationUseCase.run).toHaveBeenCalled();
      });

      it('continues to startPreparationUseCase after revertOrphanedPreparationUseCase.run resolves normally (unchanged)', async () => {
        mockRevertOrphanedPreparationUseCase.run.mockResolvedValue(undefined);

        await useCase.run(baseInput);

        expect(mockRevertOrphanedPreparationUseCase.run).toHaveBeenCalled();
        expect(mockStartPreparationUseCase.run).toHaveBeenCalled();
      });
    });

    describe('closedStoryIssueReopenUseCase', () => {
      const baseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      it('continues the cycle when closedStoryIssueReopenUseCase.run rejects', async () => {
        mockClosedStoryIssueReopenUseCase.run.mockRejectedValue(
          new AggregateError(
            [new Error('GitHub API error')],
            'Failed to reopen 1 story issue(s)',
          ),
        );

        await useCase.run(baseInput);

        expect(mockUpdateIssueStatusByLabelUseCase.run).toHaveBeenCalled();
      });
    });

    describe('setWorkflowManagementIssueToStoryUseCase and setNoStoryIssueToStoryUseCase caller resilience', () => {
      const baseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };
      const project: Project = {
        ...mock<Project>(),
        url: 'https://github.com/orgs/test-org/projects/1',
      };

      beforeEach(() => {
        mockIssueRepository.getAllIssues.mockResolvedValue({
          issues: [],
          project,
          cacheUsed: false,
        });
        mockClosedStoryIssueReopenUseCase.run.mockResolvedValue(0);
      });

      it('logs the failure and still reaches startPreparationUseCase when setWorkflowManagementIssueToStoryUseCase.run rejects (issue #2951)', async () => {
        const rejectionError = new Error('GitHub API rate limit');
        mockSetWorkflowManagementIssueToStoryUseCase.run.mockRejectedValueOnce(
          rejectionError,
        );
        mockIssueRepository.searchIssue.mockResolvedValue([]);
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});

        try {
          await expect(
            useCase.run({
              ...baseInput,
              startPreparation: {
                defaultAgentName: 'agent1',
                configFilePath: '/path/to/config.yml',
                maximumPreparingIssuesCount: null,
              },
            }),
          ).resolves.not.toBeNull();

          expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
          expect(consoleErrorSpy.mock.calls).toEqual([
            [
              `[HandleScheduledEvent] Failed to set workflow-management issues to Story for project ${project.url}: ${rejectionError.message}`,
              expect.any(Error),
            ],
          ]);
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });

      it('logs the failure and still reaches startPreparationUseCase when setNoStoryIssueToStoryUseCase.run rejects (issue #2951)', async () => {
        const rejectionError = new Error('GitHub API rate limit');
        mockSetNoStoryIssueToStoryUseCase.run.mockRejectedValueOnce(
          rejectionError,
        );
        mockIssueRepository.searchIssue.mockResolvedValue([]);
        const consoleErrorSpy = jest
          .spyOn(console, 'error')
          .mockImplementation(() => {});

        try {
          await expect(
            useCase.run({
              ...baseInput,
              startPreparation: {
                defaultAgentName: 'agent1',
                configFilePath: '/path/to/config.yml',
                maximumPreparingIssuesCount: null,
              },
            }),
          ).resolves.not.toBeNull();

          expect(mockStartPreparationUseCase.run).toHaveBeenCalledTimes(1);
          expect(consoleErrorSpy.mock.calls).toEqual([
            [
              `[HandleScheduledEvent] Failed to set NO STORY issues to Story for project ${project.url}: ${rejectionError.message}`,
              expect.any(Error),
            ],
          ]);
        } finally {
          consoleErrorSpy.mockRestore();
        }
      });
    });

    describe('runSlowSweepUseCases operation isolation (issue #2789)', () => {
      const isolationInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      const allSlowSweepOperationMocks = (): jest.Mock[] => [
        mockActionAnnouncementUseCase.run,
        mockClearPastNextActionDateHourUseCase.run,
        mockClearDependedIssueURLUseCase.run,
        mockSetDependedIssueUrlForOpenTaskPRsUseCase.run,
        mockStaleTaskPullRequestCloseUseCase.run,
        mockCreateEstimationIssueUseCase.run,
        mockChangeStatusByStoryColorUseCase.run,
        mockAssignNoAssigneeIssueToManagerUseCase.run,
      ];

      it('forwards queryToAddManagerAssignedIssues to the assignee use case, or null when the key is absent', async () => {
        mockAssignNoAssigneeIssueToManagerUseCase.run.mockClear();
        await useCase.run({
          ...isolationInput,
          queryToAddManagerAssignedIssues:
            'repo:client-org/client-app is:issue',
        });
        await useCase.run(isolationInput);

        expect(
          mockAssignNoAssigneeIssueToManagerUseCase.run.mock.calls.map(
            (call) => call[0].queryToAddManagerAssignedIssues,
          ),
        ).toEqual(['repo:client-org/client-app is:issue', null]);
      });

      it('forwards addManagerAssignedIssuesFromAnyAuthor to the assignee use case, defaulting to false when the key is absent', async () => {
        mockAssignNoAssigneeIssueToManagerUseCase.run.mockClear();
        await useCase.run({
          ...isolationInput,
          queryToAddManagerAssignedIssues: 'repo:testOrg/testRepo is:issue',
          addManagerAssignedIssuesFromAnyAuthor: true,
        });
        await useCase.run({
          ...isolationInput,
          queryToAddManagerAssignedIssues: 'repo:testOrg/testRepo is:issue',
        });

        expect(
          mockAssignNoAssigneeIssueToManagerUseCase.run.mock.calls.map(
            (call) => call[0].addManagerAssignedIssuesFromAnyAuthor,
          ),
        ).toEqual([true, false]);
      });

      it('calls all 8 slow-sweep operations and resolves when none fail', async () => {
        await expect(useCase.run(isolationInput)).resolves.not.toBeNull();

        for (const operationMock of allSlowSweepOperationMocks()) {
          expect(operationMock).toHaveBeenCalledTimes(1);
        }
      });

      it('still calls all 8 slow-sweep operations and rejects with one aggregate error naming the failed operation when 1 operation fails', async () => {
        const rejectionError = new Error(
          'ChangeStatusByStoryColorUseCase exploded',
        );
        mockChangeStatusByStoryColorUseCase.run.mockRejectedValueOnce(
          rejectionError,
        );
        mockIssueRepository.searchIssue.mockResolvedValue([]);

        await expect(useCase.run(isolationInput)).rejects.toThrow(
          rejectionError.message,
        );

        for (const operationMock of allSlowSweepOperationMocks()) {
          expect(operationMock).toHaveBeenCalledTimes(1);
        }
      });

      it('still calls all 8 slow-sweep operations and rejects with one aggregate error naming every failed operation when 2 or more operations fail', async () => {
        const firstError = new Error('ActionAnnouncementUseCase exploded');
        const secondError = new Error(
          'AssignNoAssigneeIssueToManagerUseCase exploded',
        );
        mockActionAnnouncementUseCase.run.mockRejectedValueOnce(firstError);
        mockAssignNoAssigneeIssueToManagerUseCase.run.mockRejectedValueOnce(
          secondError,
        );
        mockIssueRepository.searchIssue.mockResolvedValue([]);

        const runPromise = useCase.run(isolationInput);
        runPromise.catch(() => {});
        let caughtError: unknown;
        try {
          await runPromise;
        } catch (error) {
          caughtError = error;
        }

        if (!(caughtError instanceof Error)) {
          throw new Error('Expected run() to reject with an Error instance');
        }
        expect(caughtError).toBeInstanceOf(AggregateError);
        expect(caughtError.message).toContain(firstError.message);
        expect(caughtError.message).toContain(secondError.message);
        for (const operationMock of allSlowSweepOperationMocks()) {
          expect(operationMock).toHaveBeenCalledTimes(1);
        }
      });

      it.each([
        {
          name: 'only a nested transient clear failure',
          clearError: new AggregateError([
            new Error(
              'Something went wrong while executing your query on 2026-12-10T17:07:44Z. Please include `ABCD:1234` when reporting this issue.',
            ),
          ]),
          otherError: null,
          expectedTransient: true,
        },
        {
          name: 'a nested transient clear failure and a non-transient failure',
          clearError: new AggregateError([
            new Error(
              'Something went wrong while executing your query on 2026-12-10T17:07:44Z. Please include `ABCD:1234` when reporting this issue.',
            ),
          ]),
          otherError: new Error('Validation Failed'),
          expectedTransient: false,
        },
        {
          name: 'only a non-transient clear failure',
          clearError: new AggregateError([new Error('Validation Failed')]),
          otherError: null,
          expectedTransient: false,
        },
      ])(
        'preserves aggregate failures and classifies $name',
        async ({ clearError, otherError, expectedTransient }) => {
          mockClearDependedIssueURLUseCase.run.mockRejectedValueOnce(
            clearError,
          );
          if (otherError) {
            mockChangeStatusByStoryColorUseCase.run.mockRejectedValueOnce(
              otherError,
            );
          }
          mockIssueRepository.searchIssue.mockResolvedValue([]);

          const rejection = await useCase
            .runSlowSweepUseCases(
              isolationInput,
              {
                ...mock<Project>(),
                url: 'https://github.com/test-org/projects/1',
              },
              [],
              false,
              [],
              new Map(),
              new Date('2026-12-10T17:07:44Z'),
            )
            .catch((error: unknown) => error);

          if (!(rejection instanceof AggregateError)) {
            throw new Error('Expected an AggregateError');
          }
          expect(isTransientApiError(rejection)).toBe(expectedTransient);
          expect(rejection.message).toContain(clearError.message);
          expect(rejection.errors).toContain(clearError);
          if (otherError) {
            expect(rejection.errors).toContain(otherError);
          }
        },
      );

      it.each([
        {
          name: 'only transient slow-sweep failure',
          secondFailure: null,
          expectedIncidentIssue: false,
        },
        {
          name: 'mixed slow-sweep failures',
          secondFailure: new Error('Validation Failed'),
          expectedIncidentIssue: true,
        },
      ])(
        'classifies $name at the run() error boundary',
        async ({ secondFailure, expectedIncidentIssue }) => {
          const transientError = new Error(
            'Something went wrong while executing your query on 2026-12-10T17:07:44Z',
          );
          mockActionAnnouncementUseCase.run.mockRejectedValueOnce(
            transientError,
          );
          if (secondFailure) {
            mockChangeStatusByStoryColorUseCase.run.mockRejectedValueOnce(
              secondFailure,
            );
          }
          mockIssueRepository.searchIssue.mockResolvedValue([]);

          const rejection = await useCase
            .run(isolationInput)
            .catch((error: unknown) => error);

          if (!(rejection instanceof AggregateError)) {
            throw new Error('Expected run() to reject with an AggregateError');
          }
          expect(rejection.errors).toContain(transientError);
          if (secondFailure) {
            expect(rejection.errors).toContain(secondFailure);
          }
          if (expectedIncidentIssue) {
            expect(mockIssueRepository.createNewIssue).toHaveBeenCalled();
          } else {
            expect(mockIssueRepository.createNewIssue).not.toHaveBeenCalled();
            expect(
              mockIssueRepository.createCommentByUrl,
            ).not.toHaveBeenCalled();
          }
        },
      );
    });

    describe('setDependedIssueUrlForOpenTaskPRsUseCase runs every cycle (issue #3016)', () => {
      const project: Project = {
        ...mock<Project>(),
        url: 'https://github.com/orgs/test-org/projects/1',
      };
      const issues: Issue[] = [mock<Issue>()];
      const storyObjectMap: StoryObjectMap = new Map();
      const now = new Date('2024-01-01T00:10:00Z');
      const baseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'test-agent',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
        },
      };

      it('invokes setDependedIssueUrlForOpenTaskPRsUseCase.run exactly once per call to runEachUseCases whether runSlowSweep is true or false', async () => {
        const runSlowSweepValues: boolean[] = [true, false];
        for (const runSlowSweep of runSlowSweepValues) {
          jest.clearAllMocks();

          await useCase.runEachUseCases(
            baseInput,
            project,
            issues,
            false,
            [],
            storyObjectMap,
            runSlowSweep,
            now,
          );

          expect(
            mockSetDependedIssueUrlForOpenTaskPRsUseCase.run,
          ).toHaveBeenCalledTimes(1);
        }
      });
    });

    describe('runSlowSweepUseCases excludes setDependedIssueUrlForOpenTaskPRsUseCase (issue #3016)', () => {
      const project: Project = {
        ...mock<Project>(),
        url: 'https://github.com/orgs/test-org/projects/1',
      };
      const issues: Issue[] = [mock<Issue>()];
      const storyObjectMap: StoryObjectMap = new Map();
      const now = new Date('2024-01-01T00:10:00Z');
      const isolationInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
      };

      const otherSlowSweepOperationMocks = (): jest.Mock[] => [
        mockActionAnnouncementUseCase.run,
        mockClearPastNextActionDateHourUseCase.run,
        mockClearDependedIssueURLUseCase.run,
        mockStaleTaskPullRequestCloseUseCase.run,
        mockCreateEstimationIssueUseCase.run,
        mockChangeStatusByStoryColorUseCase.run,
        mockDependedIssueURLRestoreUseCase.run,
        mockAssignNoAssigneeIssueToManagerUseCase.run,
      ];

      it('calls each of the other 8 slow-sweep operations exactly once per SLOW_SWEEP_INTERVAL_SECONDS cycle but never calls setDependedIssueUrlForOpenTaskPRsUseCase.run', async () => {
        await useCase.runSlowSweepUseCases(
          isolationInput,
          project,
          issues,
          false,
          [],
          storyObjectMap,
          now,
        );

        for (const operationMock of otherSlowSweepOperationMocks()) {
          expect(operationMock).toHaveBeenCalledTimes(1);
        }
        expect(
          mockSetDependedIssueUrlForOpenTaskPRsUseCase.run,
        ).not.toHaveBeenCalled();
        expect(
          mockDependedIssueURLRestoreUseCase.run.mock.invocationCallOrder[0],
        ).toBeGreaterThan(
          mockChangeStatusByStoryColorUseCase.run.mock.invocationCallOrder[0],
        );
        expect(
          mockDependedIssueURLRestoreUseCase.run.mock.invocationCallOrder[0],
        ).toBeLessThan(
          mockAssignNoAssigneeIssueToManagerUseCase.run.mock
            .invocationCallOrder[0],
        );
      });

      it('passes the resolved allowedIssueAuthors through to dependedIssueURLRestoreUseCase.run', async () => {
        const allowedIssueAuthors = ['HiromiShikata'];

        await useCase.runSlowSweepUseCases(
          { ...isolationInput, allowedIssueAuthors },
          project,
          issues,
          false,
          [],
          storyObjectMap,
          now,
        );

        expect(mockDependedIssueURLRestoreUseCase.run).toHaveBeenCalledWith(
          expect.objectContaining({
            project,
            issues,
            allowedIssueAuthors,
          }),
        );
      });
    });

    describe('changeStatusByStoryColorUseCase runs every cycle (issue #3091)', () => {
      const project: Project = {
        ...mock<Project>(),
        url: 'https://github.com/orgs/test-org/projects/1',
      };
      const issues: Issue[] = [mock<Issue>()];
      const storyObjectMap: StoryObjectMap = new Map();
      const now = new Date('2024-01-01T00:10:00Z');
      const baseInput = {
        projectName: 'test-project',
        org: 'test-org',
        projectUrl: 'https://github.com/test-org/test-project',
        manager: 'test-manager',
        workingReport: {
          repo: 'test-repo',
          members: ['member1'],
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/test',
        },
        urlOfStoryView: 'https://github.com/test-org/test-project/issues',
        disabled: false,
        startPreparation: {
          defaultAgentName: 'test-agent',
          configFilePath: '/path/to/config.yml',
          maximumPreparingIssuesCount: null,
        },
      };

      it('invokes changeStatusByStoryColorUseCase.run exactly once per call to runEachUseCases whether runSlowSweep is true or false', async () => {
        const runSlowSweepValues: boolean[] = [true, false];
        for (const runSlowSweep of runSlowSweepValues) {
          jest.clearAllMocks();

          await useCase.runEachUseCases(
            baseInput,
            project,
            issues,
            false,
            [],
            storyObjectMap,
            runSlowSweep,
            now,
          );

          expect(mockChangeStatusByStoryColorUseCase.run).toHaveBeenCalledTimes(
            1,
          );
        }
      });

      it('still calls startPreparationUseCase.run when changeStatusByStoryColorUseCase.run rejects in the non-slow-sweep branch', async () => {
        mockChangeStatusByStoryColorUseCase.run.mockRejectedValue(
          new Error('simulated changeStatusByStoryColorUseCase failure'),
        );

        await useCase
          .runEachUseCases(
            baseInput,
            project,
            issues,
            false,
            [],
            storyObjectMap,
            false,
            now,
          )
          .catch(() => undefined);

        expect(mockStartPreparationUseCase.run).toHaveBeenCalled();
      });
    });
  });

  describe('storyIssues', () => {
    const useCase = new HandleScheduledEventUseCase(
      mock<ProjectRequiredFieldCreateUseCase>(),
      mock<SetupTowerDefenceProjectUseCase>(),
      mock<ActionAnnouncementUseCase>(),
      mock<SetWorkflowManagementIssueToStoryUseCase>(),
      mock<ClearPastNextActionDateHourUseCase>(),
      mock<ClearDependedIssueURLUseCase>(),
      mock<SetDependedIssueUrlForOpenTaskPRsUseCase>(),
      mock<StaleTaskPullRequestCloseUseCase>(),
      mock<CreateEstimationIssueUseCase>(),
      mock<ChangeStatusByStoryColorUseCase>(),
      mock<DependedIssueURLRestoreUseCase>(),
      mock<SetNoStoryIssueToStoryUseCase>(),
      mock<CreateNewStoryByLabelUseCase>(),
      mock<AssignNoAssigneeIssueToManagerUseCase>(),
      mock<UpdateIssueStatusByLabelUseCase>(),
      mock<IssueNoStatusUpdateUseCase>(),
      mock<StartPreparationUseCase>(),
      mock<RevertOrphanedPreparationUseCase>(),
      mock<NonPreparationWorkerScopeStopUseCase>(),
      mock<ConflictedIssueRevertUseCase>(),
      mock<OwnerRepliedIssueRevertUseCase>(),
      mock<ClosedAwaitingOwnerIssueRevertUseCase>(),
      mock<RevertNotReadyReviewQueueIssueUseCase>(),
      mock<AgentDesignationLabelAdoptUseCase>(),
      null,
      null,
      mock<QualityCheckAdvanceUseCase>(),
      mock<ReopenedDoneIssueRevertUseCase>(),
      mock<ClosedStoryIssueReopenUseCase>(),
      mock<DateRepository>(),
      mock<SpreadsheetRepository>(),
      mock<ProjectRepository>(),
      mock<IssueRepository>(),
      mock<IssueAgentCommentWakeUseCase>(),
    );

    const storyName = 'my story / feature';
    const storyOption: FieldOption = {
      id: 'story-1',
      name: storyName,
      color: 'BLUE',
      description: '',
    };
    const baseProject: Project = {
      id: 'project-1',
      url: 'https://github.com/orgs/user/projects/1',
      databaseId: 1,
      name: 'Test Project',
      status: { name: 'Status', fieldId: 'status-field-id', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: {
        name: 'Story',
        fieldId: 'story-field-id',
        databaseId: 1,
        stories: [storyOption],
        workflowManagementStory: { id: 'wms-1', name: 'workflow management' },
      },
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };

    const baseIssue: Issue = {
      nameWithOwner: 'user/repo',
      number: 1,
      title: storyName,
      state: 'OPEN',
      status: null,
      story: null,
      nextActionDate: null,
      nextActionHour: null,
      estimationMinutes: null,
      dependedIssueUrls: [],
      completionDate50PercentConfidence: null,
      url: 'https://github.com/user/repo/issues/1',
      assignees: [],
      labels: ['story'],
      org: 'user',
      repo: 'repo',
      body: '',
      itemId: 'item-1',
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date('2024-01-01T00:00:00Z'),
      author: '',
      closingIssueReferenceUrls: [],
      plainCrossRepoIssueReferenceUrls: [],
      agent: null,
      stateReason: null,
    };

    it('should return storyIssue as null when the only matching issue is closed', async () => {
      const closedIssue: Issue = {
        ...baseIssue,
        state: 'CLOSED',
        isClosed: true,
      };
      const result = await useCase.storyIssues({
        project: baseProject,
        issues: [closedIssue],
      });
      expect(result.get(storyOption.id)?.storyIssue).toBeNull();
    });

    it('should return the open matching issue as storyIssue', async () => {
      const result = await useCase.storyIssues({
        project: baseProject,
        issues: [baseIssue],
      });
      expect(result.get(storyOption.id)?.storyIssue).toBe(baseIssue);
    });

    describe('duplicate story option name key collision regression', () => {
      const liveStoryOption: FieldOption = {
        id: 'story-live',
        name: 'feature / duplicate',
        color: 'BLUE',
        description: '',
      };
      const disabledStoryOption: FieldOption = {
        id: 'story-disabled',
        name: 'feature / duplicate',
        color: 'GRAY',
        description: '',
      };
      const firstStatus: FieldOption = {
        id: 'status-todo',
        name: 'ToDo',
        color: 'BLUE',
        description: '',
      };
      const iceboxStatus: FieldOption = {
        id: 'status-icebox',
        name: ICEBOX_STATUS_NAME,
        color: 'GRAY',
        description: '',
      };
      const duplicateStoryProject: Project = {
        ...baseProject,
        status: {
          name: 'Status',
          fieldId: 'status-field-id',
          statuses: [firstStatus, iceboxStatus],
        },
        story: {
          name: 'Story',
          fieldId: 'story-field-id',
          databaseId: 1,
          stories: [liveStoryOption, disabledStoryOption],
          workflowManagementStory: { id: 'wms-1', name: 'workflow management' },
        },
      };
      const liveIssue: Issue = {
        ...baseIssue,
        title: 'Live task',
        url: 'https://github.com/user/repo/issues/101',
        itemId: 'item-101',
        story: 'feature / duplicate',
        storyOptionId: 'story-live',
        status: null,
        assignees: [],
      };
      const disabledIssue: Issue = {
        ...baseIssue,
        title: 'Disabled task',
        url: 'https://github.com/user/repo/issues/102',
        itemId: 'item-102',
        story: 'feature / duplicate',
        storyOptionId: 'story-disabled',
        status: null,
        assignees: [],
      };

      it('moves the task bound to the disabled (GRAY) story option to Icebox but never the task bound to the live story option sharing the same display name', async () => {
        const map = await useCase.storyIssues({
          project: duplicateStoryProject,
          issues: [liveIssue, disabledIssue],
        });

        const colorMockDateRepository = mock<DateRepository>();
        const colorMockIssueRepository = mock<IssueRepository>();
        colorMockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue(
          [],
        );
        colorMockIssueRepository.get.mockImplementation(async (url) => {
          if (url === liveIssue.url) {
            return liveIssue;
          }
          if (url === disabledIssue.url) {
            return disabledIssue;
          }
          return null;
        });

        const changeStatusByStoryColorUseCase =
          new ChangeStatusByStoryColorUseCase(
            colorMockDateRepository,
            colorMockIssueRepository,
          );

        await changeStatusByStoryColorUseCase.run({
          project: duplicateStoryProject,
          org: 'org',
          repo: 'repo',
          storyObjectMap: map,
          manager: 'manager-user',
        });

        expect(
          colorMockIssueRepository.updateStatus.mock.calls.some(
            (call) => call[1] === liveIssue && call[2] === iceboxStatus.id,
          ),
        ).toBe(false);
        expect(colorMockIssueRepository.updateStatus.mock.calls).toContainEqual(
          [duplicateStoryProject, disabledIssue, iceboxStatus.id],
        );
      });
    });
  });
});
