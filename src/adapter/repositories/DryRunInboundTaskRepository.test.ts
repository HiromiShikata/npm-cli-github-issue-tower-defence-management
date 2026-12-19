import { DryRunInboundTaskRepository } from './DryRunInboundTaskRepository';
describe('DryRunInboundTaskRepository', () => {
  it('delegates search but records writes without calling the reader', async () => {
    const reader = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksWithSentRecordInConversation: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
    };
    const actions: string[] = [];
    const r = new DryRunInboundTaskRepository({
      reader,
      intendedActions: actions,
    });
    await r.searchOpenTasksMentioning('example-org/example-tasks', 'sender');
    await r.searchOpenTasksRecordingConversation(
      'example-org/example-tasks',
      'conversation-1',
    );
    await expect(
      r.findTaskByExactTitleUpdatedSince({
        taskRepository: 'example-org/example-tasks',
        title: 'digest',
        updatedSinceIso: '2026-12-13T00:00:00Z',
      }),
    ).resolves.toBeNull();
    await r.commentOnTask(
      'https://github.com/example-org/example-tasks/issues/1',
      'body',
    );
    const createdWithSummary = await r.createTask({
      taskRepository: 'example-org/example-tasks',
      title: 'title',
      body: 'body',
      labelNames: ['inbound-message'],
    });
    const { summary, ...created } = createdWithSummary;
    expect(reader.searchOpenTasksMentioning).toHaveBeenCalled();
    expect(reader.searchOpenTasksRecordingConversation).toHaveBeenCalledWith(
      'example-org/example-tasks',
      'conversation-1',
    );
    expect(reader.commentOnTask).not.toHaveBeenCalled();
    expect(reader.createTask).not.toHaveBeenCalled();
    expect(actions).toEqual([
      'commentOnTask https://github.com/example-org/example-tasks/issues/1',
      'createTask example-org/example-tasks title',
    ]);
    expect(created).toEqual({ issueUrl: 'dry-run://new-task', title: 'title' });
    expect(summary).toBe('');
  });

  it('delegates exact-title search to the reader', async () => {
    const task = {
      issueUrl: 'https://github.com/example-org/example-tasks/issues/7',
      title: 'digest',
    };
    const reader = {
      searchOpenTasksMentioning: jest.fn(async () => []),
      searchOpenTasksWithSentRecordInConversation: jest.fn(async () => []),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => task),
      commentOnTask: jest.fn(),
      createTask: jest.fn(),
    };
    const r = new DryRunInboundTaskRepository({
      reader,
      intendedActions: [],
    });

    await expect(
      r.findTaskByExactTitleUpdatedSince({
        taskRepository: 'example-org/example-tasks',
        title: 'digest',
        updatedSinceIso: '2026-12-13T00:00:00Z',
      }),
    ).resolves.toBe(task);
    expect(reader.findTaskByExactTitleUpdatedSince).toHaveBeenCalledWith({
      taskRepository: 'example-org/example-tasks',
      title: 'digest',
      updatedSinceIso: '2026-12-13T00:00:00Z',
    });
  });
});
