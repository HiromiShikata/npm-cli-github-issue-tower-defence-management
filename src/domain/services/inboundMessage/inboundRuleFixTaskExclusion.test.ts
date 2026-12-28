import type {
  CandidateTask,
  InboundTaskCommentLookupFailure,
  RecentInboundTaskSearchResult,
} from '../../entities/inboundMessage/InboundMessage';
import type { InboundTaskRepository } from '../../usecases/adapter-interfaces/InboundTaskRepository';
import { inboundRuleFixTaskTitleOf } from './inboundOpusCheck';
import { excludingRuleFixTasks } from './inboundRuleFixTaskExclusion';

const ruleFixTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/38942',
  title: `${inboundRuleFixTaskTitleOf('2026-12-26T07:58:48.000Z')}: 取引先`,
  body: 'messageId: thread-m1',
};
const ordinaryTask: CandidateTask = {
  issueUrl: 'https://github.com/o/r/issues/38943',
  title: '取引先の請求書を確認する',
  body: 'Thread: thread-m1',
};
const searchScope = {
  taskRepository: 'o/r',
  projectUrl: 'https://github.com/users/o/projects/7',
};

class FakeTaskRepository implements InboundTaskRepository {
  readonly calls: string[] = [];
  constructor(
    private readonly results: CandidateTask[],
    private readonly failures: InboundTaskCommentLookupFailure[] = [],
  ) {}
  async searchOpenTasksMentioning(): Promise<CandidateTask[]> {
    this.calls.push('searchOpenTasksMentioning');
    return this.results;
  }
  async listOpenBoardTasks(): Promise<CandidateTask[]> {
    this.calls.push('listOpenBoardTasks');
    return this.results;
  }
  async searchOpenTasksMentioningAny(): Promise<CandidateTask[]> {
    this.calls.push('searchOpenTasksMentioningAny');
    return this.results;
  }
  async searchOpenTasksRecordingConversation(): Promise<CandidateTask[]> {
    this.calls.push('searchOpenTasksRecordingConversation');
    return this.results;
  }
  async searchOpenTasksRecordingSender(): Promise<CandidateTask[]> {
    this.calls.push('searchOpenTasksRecordingSender');
    return this.results;
  }
  async searchOpenTasksMentioningSentMessages(): Promise<CandidateTask[]> {
    this.calls.push('searchOpenTasksMentioningSentMessages');
    return this.results;
  }
  async searchOpenTasksMentioningConversationAfterSentMessages(): Promise<
    CandidateTask[]
  > {
    this.calls.push('searchOpenTasksMentioningConversationAfterSentMessages');
    return this.results;
  }
  async searchOpenTasksCreatedFromInboundSince(): Promise<RecentInboundTaskSearchResult> {
    this.calls.push('searchOpenTasksCreatedFromInboundSince');
    return { tasks: this.results, commentLookupFailures: this.failures };
  }
  async findTaskByExactTitleUpdatedSince(): Promise<CandidateTask | null> {
    this.calls.push('findTaskByExactTitleUpdatedSince');
    return ruleFixTask;
  }
  async commentOnTask(): Promise<void> {
    this.calls.push('commentOnTask');
  }
  async createTask(): Promise<CandidateTask> {
    this.calls.push('createTask');
    return ordinaryTask;
  }
}

const searchCalls: {
  name: string;
  search: (
    repository: InboundTaskRepository,
  ) => Promise<CandidateTask[]> | undefined;
}[] = [
  {
    name: 'listOpenBoardTasks',
    search: (repository) => repository.listOpenBoardTasks?.(searchScope),
  },
  {
    name: 'searchOpenTasksMentioning',
    search: (repository) =>
      repository.searchOpenTasksMentioning(searchScope, 'thread-m1'),
  },
  {
    name: 'searchOpenTasksMentioningAny',
    search: (repository) =>
      repository.searchOpenTasksMentioningAny?.(searchScope, ['thread-m1']),
  },
  {
    name: 'searchOpenTasksRecordingConversation',
    search: (repository) =>
      repository.searchOpenTasksRecordingConversation(searchScope, 'thread-m1'),
  },
  {
    name: 'searchOpenTasksRecordingSender',
    search: (repository) =>
      repository.searchOpenTasksRecordingSender?.(
        searchScope,
        'sender@example.com',
      ),
  },
  {
    name: 'searchOpenTasksMentioningSentMessages',
    search: (repository) =>
      repository.searchOpenTasksMentioningSentMessages?.(searchScope, []),
  },
  {
    name: 'searchOpenTasksMentioningConversationAfterSentMessages',
    search: (repository) =>
      repository.searchOpenTasksMentioningConversationAfterSentMessages?.(
        searchScope,
        'thread-m1',
        [],
      ),
  },
];

describe('excludingRuleFixTasks', () => {
  it.each(searchCalls)(
    '$name never returns a rule-fix task and keeps ordinary tasks',
    async ({ search }) => {
      const repository = new FakeTaskRepository([ruleFixTask, ordinaryTask]);
      const wrapped = excludingRuleFixTasks(repository);
      expect(await search(wrapped)).toEqual([ordinaryTask]);
    },
  );

  it('excludes rule-fix tasks from recent-task search failures', async () => {
    const ruleFixFailure: InboundTaskCommentLookupFailure = {
      task: ruleFixTask,
      reason: 'comment lookup failed',
    };
    const ordinaryFailure: InboundTaskCommentLookupFailure = {
      task: ordinaryTask,
      reason: 'comment lookup failed',
    };
    const repository = new FakeTaskRepository(
      [ruleFixTask, ordinaryTask],
      [ruleFixFailure, ordinaryFailure],
    );
    const wrapped = excludingRuleFixTasks(repository);

    await expect(
      wrapped.searchOpenTasksCreatedFromInboundSince?.(
        'o/r',
        '2026-12-25T00:00:00.000Z',
      ),
    ).resolves.toEqual({
      tasks: [ordinaryTask],
      commentLookupFailures: [ordinaryFailure],
    });
  });

  it('returns a rule-fix task unchanged from a non-search method', async () => {
    const repository = new FakeTaskRepository([]);
    const wrapped = excludingRuleFixTasks(repository);
    expect(
      await wrapped.findTaskByExactTitleUpdatedSince({
        taskRepository: 'o/r',
        title: ruleFixTask.title,
        updatedSinceIso: '2026-12-26T00:00:00.000Z',
      }),
    ).toEqual(ruleFixTask);
  });

  it('keeps optional methods absent when the repository does not define them', () => {
    const repository = new FakeTaskRepository([]);
    const wrapped = excludingRuleFixTasks(repository);
    expect('taskRecordsConversation' in wrapped).toBe(false);
    expect('searchOpenTasksMentioningAny' in wrapped).toBe(true);
  });

  it('forwards writes to the wrapped repository', async () => {
    const repository = new FakeTaskRepository([]);
    const wrapped = excludingRuleFixTasks(repository);
    await wrapped.commentOnTask(ordinaryTask.issueUrl, 'body');
    expect(repository.calls).toEqual(['commentOnTask']);
  });
});
