import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project = {
  projectCode: 'example',
  taskRepository: 'o/r',
  criteriaFilePath: '/criteria',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
};

describe('ProcessInboundMessagesUseCase activity dependencies', () => {
  it('does not call activity ports when the activity repository is unset', async () => {
    const activityRepository = { readActivity: jest.fn() };
    const issueRepository = { readOpenIssueTitle: jest.fn() };
    const useCase = new ProcessInboundMessagesUseCase({
      triageRepository: { runTriage: jest.fn() },
      taskRepository: {
        searchOpenTasksMentioning: jest.fn(),
        searchOpenTasksRecordingConversation: jest.fn(),
        findTaskByExactTitleUpdatedSince: jest.fn(),
        commentOnTask: jest.fn(),
        createTask: jest.fn(),
      },
      processedStateRepository: {
        isProcessed: jest.fn().mockResolvedValue(false),
        markProcessed: jest.fn(),
      },
      activityRepository: undefined,
      issueRepository: undefined,
    });
    await expect(
      useCase.execute({
        project,
        triageModel: 'model',
        criteriaText: 'criteria',
        messages: [],
        reserveNewTask: () => true,
      }),
    ).resolves.toEqual({ outcomes: [], triageUsages: [] });
    expect(activityRepository.readActivity).not.toHaveBeenCalled();
    expect(issueRepository.readOpenIssueTitle).not.toHaveBeenCalled();
  });
});
