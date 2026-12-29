import type {
  CandidateTask,
  InboundMessage,
  RecentInboundTaskSearchResult,
} from '../../domain/entities/inboundMessage/InboundMessage';
import type {
  InboundTaskRepository,
  InboundTaskSearchOptions,
  InboundTaskSearchScope,
} from '../../domain/usecases/adapter-interfaces/InboundTaskRepository';
import type { SentMessage } from '../../domain/services/inboundMessage/inboundSentMessageOwner';
import type {
  CounterpartyKey,
  CounterpartyRecordTask,
} from '../../domain/services/inboundMessage/inboundCounterpartyKey';
import type { InboundTaskText } from '../../domain/entities/inboundMessage/InboundTaskText';
import type { InboundCounterpartyKeyRules } from '../../domain/entities/inboundMessage/InboundCounterpartyKeyRules';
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
  findTaskTextByIssueUrl(issueUrl: string): Promise<InboundTaskText | null> {
    if (this.reader.findTaskTextByIssueUrl === undefined)
      return Promise.resolve(null);
    return this.reader.findTaskTextByIssueUrl(issueUrl);
  }
  searchOpenTasksMentioning(
    searchScope: InboundTaskSearchScope,
    searchText: string,
    options?: InboundTaskSearchOptions,
  ): Promise<CandidateTask[]> {
    return this.reader.searchOpenTasksMentioning(
      searchScope,
      searchText,
      options,
    );
  }
  listOpenBoardTasks?(
    searchScope: InboundTaskSearchScope,
  ): Promise<CandidateTask[]> {
    if (this.reader.listOpenBoardTasks === undefined)
      return Promise.resolve([]);
    return this.reader.listOpenBoardTasks(searchScope);
  }
  searchOpenTasksMentioningAny(
    searchScope: InboundTaskSearchScope,
    searchTexts: string[],
    options?: InboundTaskSearchOptions,
  ): Promise<CandidateTask[]> {
    if (this.reader.searchOpenTasksMentioningAny === undefined)
      return Promise.resolve([]);
    return this.reader.searchOpenTasksMentioningAny(
      searchScope,
      searchTexts,
      options,
    );
  }
  searchOpenTasksRecordingConversation(
    searchScope: InboundTaskSearchScope,
    conversationId: string,
  ): Promise<CandidateTask[]> {
    return this.reader.searchOpenTasksRecordingConversation(
      searchScope,
      conversationId,
    );
  }
  searchOpenTasksCreatedFromInboundSince(
    taskRepository: string,
    createdSinceIso: string,
  ): Promise<RecentInboundTaskSearchResult> {
    if (this.reader.searchOpenTasksCreatedFromInboundSince === undefined)
      return Promise.resolve({ tasks: [], commentLookupFailures: [] });
    return this.reader.searchOpenTasksCreatedFromInboundSince(
      taskRepository,
      createdSinceIso,
    );
  }
  searchOpenTasksRecordingSender(
    searchScope: InboundTaskSearchScope,
    senderAddress: string,
  ): Promise<CandidateTask[]> {
    if (this.reader.searchOpenTasksRecordingSender === undefined)
      return Promise.resolve([]);
    return this.reader.searchOpenTasksRecordingSender(
      searchScope,
      senderAddress,
    );
  }
  searchOpenTasksRecordingCounterpartyKeys(
    searchScope: InboundTaskSearchScope,
    keys: readonly CounterpartyKey[],
    ownDomains: readonly string[],
    rules: InboundCounterpartyKeyRules,
  ): Promise<CounterpartyRecordTask[]> {
    if (this.reader.searchOpenTasksRecordingCounterpartyKeys === undefined)
      return Promise.resolve([]);
    return this.reader.searchOpenTasksRecordingCounterpartyKeys(
      searchScope,
      keys,
      ownDomains,
      rules,
    );
  }
  searchOpenTasksMentioningSentMessages(
    searchScope: InboundTaskSearchScope,
    sentMessages: SentMessage[],
    options?: { rootConversationId?: string },
  ): Promise<CandidateTask[]> {
    if (this.reader.searchOpenTasksMentioningSentMessages === undefined)
      return Promise.resolve([]);
    if (options === undefined)
      return this.reader.searchOpenTasksMentioningSentMessages(
        searchScope,
        sentMessages,
      );
    return this.reader.searchOpenTasksMentioningSentMessages(
      searchScope,
      sentMessages,
      options,
    );
  }
  searchOpenTasksMentioningConversationAfterSentMessages(
    searchScope: InboundTaskSearchScope,
    conversationId: string,
    sentMessages: SentMessage[],
  ): Promise<CandidateTask[]> {
    if (
      this.reader.searchOpenTasksMentioningConversationAfterSentMessages ===
      undefined
    )
      return Promise.resolve([]);
    return this.reader.searchOpenTasksMentioningConversationAfterSentMessages(
      searchScope,
      conversationId,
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

  inboundMessageRecordedOn(
    issueUrl: string,
    message: InboundMessage,
  ): Promise<boolean> {
    if (this.reader.inboundMessageRecordedOn === undefined)
      return Promise.resolve(false);
    return this.reader.inboundMessageRecordedOn(issueUrl, message);
  }

  issueCreatedFromInboundMessage(
    issueUrl: string,
    message: InboundMessage,
  ): Promise<boolean> {
    if (this.reader.issueCreatedFromInboundMessage === undefined)
      return Promise.resolve(false);
    return this.reader.issueCreatedFromInboundMessage(issueUrl, message);
  }

  findTaskCreatedFromInboundMessage(input: {
    taskRepository: string;
    message: InboundMessage;
  }): Promise<CandidateTask | null> {
    if (this.reader.findTaskCreatedFromInboundMessage === undefined)
      return Promise.resolve(null);
    return this.reader.findTaskCreatedFromInboundMessage(input);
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
