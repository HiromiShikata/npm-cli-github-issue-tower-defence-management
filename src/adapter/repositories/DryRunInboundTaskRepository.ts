import type {
  CandidateTask,
  InboundMessage,
  RecentInboundTaskSearchResult,
} from '../../domain/entities/inboundMessage/InboundMessage';
import type {
  InboundTaskRepository,
  InboundTaskSearchOptions,
} from '../../domain/usecases/adapter-interfaces/InboundTaskRepository';
import type { SentMessage } from '../../domain/services/inboundMessage/inboundSentMessageOwner';
import type {
  CounterpartyKey,
  CounterpartyRecordTask,
} from '../../domain/services/inboundMessage/inboundCounterpartyKey';
import type { InboundTaskText } from '../../domain/entities/inboundMessage/InboundTaskText';
import {
  EMPTY_INBOUND_COUNTERPARTY_KEY_RULES,
  type InboundCounterpartyKeyRules,
} from '../../domain/entities/inboundMessage/InboundCounterpartyKeyRules';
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
  searchOpenTasksMentioningAny(
    taskRepository: string,
    searchTexts: string[],
    options?: InboundTaskSearchOptions,
  ): Promise<CandidateTask[]> {
    if (this.reader.searchOpenTasksMentioningAny === undefined)
      return Promise.resolve([]);
    return this.reader.searchOpenTasksMentioningAny(
      taskRepository,
      searchTexts,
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
    taskRepository: string,
    senderAddress: string,
  ): Promise<CandidateTask[]> {
    if (this.reader.searchOpenTasksRecordingSender === undefined)
      return Promise.resolve([]);
    return this.reader.searchOpenTasksRecordingSender(
      taskRepository,
      senderAddress,
    );
  }
  searchOpenTasksRecordingCounterpartyKeys(
    taskRepository: string,
    keys: readonly CounterpartyKey[],
    ownDomains: readonly string[],
    rules: InboundCounterpartyKeyRules = EMPTY_INBOUND_COUNTERPARTY_KEY_RULES,
  ): Promise<CounterpartyRecordTask[]> {
    if (this.reader.searchOpenTasksRecordingCounterpartyKeys === undefined)
      return Promise.resolve([]);
    return this.reader.searchOpenTasksRecordingCounterpartyKeys(
      taskRepository,
      keys,
      ownDomains,
      rules,
    );
  }
  searchOpenTasksMentioningSentMessages(
    taskRepository: string,
    sentMessages: SentMessage[],
    options?: { rootConversationId?: string },
  ): Promise<CandidateTask[]> {
    if (this.reader.searchOpenTasksMentioningSentMessages === undefined)
      return Promise.resolve([]);
    if (options === undefined)
      return this.reader.searchOpenTasksMentioningSentMessages(
        taskRepository,
        sentMessages,
      );
    return this.reader.searchOpenTasksMentioningSentMessages(
      taskRepository,
      sentMessages,
      options,
    );
  }
  searchOpenTasksMentioningConversationAfterSentMessages(
    taskRepository: string,
    conversationId: string,
    sentMessages: SentMessage[],
  ): Promise<CandidateTask[]> {
    if (
      this.reader.searchOpenTasksMentioningConversationAfterSentMessages ===
      undefined
    )
      return Promise.resolve([]);
    return this.reader.searchOpenTasksMentioningConversationAfterSentMessages(
      taskRepository,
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
