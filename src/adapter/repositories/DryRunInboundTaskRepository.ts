import type { CandidateTask } from '../../domain/entities/inboundMessage/InboundMessage';
import type {
  InboundIssueWorkflowState,
  InboundTaskRepository,
  InboundTaskSearchOptions,
} from '../../domain/usecases/adapter-interfaces/InboundTaskRepository';
import type { SentMessage } from '../../domain/services/inboundMessage/inboundSentMessageOwner';
export class DryRunInboundTaskRepository implements InboundTaskRepository {
  private readonly reader: InboundTaskRepository;
  private readonly intendedActions: string[];
  constructor(input: {
    reader: InboundTaskRepository;
    intendedActions: string[];
  }) {
    this.reader = input.reader;
    this.intendedActions = input.intendedActions;
  }
  searchOpenTasksMentioning(
    taskRepository: string,
    searchText: string,
    options?: InboundTaskSearchOptions,
  ): Promise<CandidateTask[]> {
    return this.reader.searchOpenTasksMentioning(
      taskRepository,
      searchText,
      options,
    );
  }
  searchOpenTasksRecordingConversation(
    taskRepository: string,
    conversationId: string,
  ): Promise<CandidateTask[]> {
    return this.reader.searchOpenTasksRecordingConversation(
      taskRepository,
      conversationId,
    );
  }
  searchOpenTasksMentioningSentMessages(
    taskRepository: string,
    sentMessages: SentMessage[],
  ): Promise<CandidateTask[]> {
    if (this.reader.searchOpenTasksMentioningSentMessages === undefined)
      return Promise.resolve([]);
    return this.reader.searchOpenTasksMentioningSentMessages(
      taskRepository,
      sentMessages,
    );
  }
  taskRecordsConversation(
    candidate: CandidateTask,
    conversationId: string,
  ): Promise<boolean> {
    if (this.reader.taskRecordsConversation === undefined)
      return Promise.resolve(false);
    return this.reader.taskRecordsConversation(candidate, conversationId);
  }

  findTaskByExactTitleUpdatedSince(input: {
    taskRepository: string;
    title: string;
    updatedSinceIso: string;
  }): Promise<CandidateTask | null> {
    return this.reader.findTaskByExactTitleUpdatedSince(input);
  }
  async commentOnTask(issueUrl: string, _body: string): Promise<void> {
    this.intendedActions.push(`commentOnTask ${issueUrl}`);
  }
  readIssueWorkflowState(issueUrl: string): Promise<InboundIssueWorkflowState> {
    if (this.reader.readIssueWorkflowState === undefined)
      return Promise.reject(
        new Error('workflow state reader is not configured'),
      );
    return this.reader.readIssueWorkflowState(issueUrl);
  }
  async updateIssueWorkflowState(
    issueUrl: string,
    _change: { status: string | null; clearNextAction: boolean },
  ): Promise<void> {
    this.intendedActions.push(`updateIssueWorkflowState ${issueUrl}`);
  }
  async createTask(input: {
    taskRepository: string;
    title: string;
    body: string;
    labelNames: string[];
  }): Promise<CandidateTask> {
    this.intendedActions.push(
      `createTask ${input.taskRepository} ${input.title}`,
    );
    return { issueUrl: 'dry-run://new-task', title: input.title, summary: '' };
  }
}
