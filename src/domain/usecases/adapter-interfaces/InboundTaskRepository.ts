import type {
  CandidateTask,
  InboundMessage,
  RecentInboundTaskSearchResult,
} from '../../entities/inboundMessage/InboundMessage';
import type { SentMessage } from '../../services/inboundMessage/inboundSentMessageOwner';
import type {
  CounterpartyKey,
  CounterpartyRecordTask,
} from '../../services/inboundMessage/inboundCounterpartyKey';
import type { InboundTaskText } from '../../entities/inboundMessage/InboundTaskText';
import type { InboundCounterpartyKeyRules } from '../../entities/inboundMessage/InboundCounterpartyKeyRules';

export type InboundTaskSearchScope = {
  taskRepository: string;
  projectUrl: string;
};

export type InboundTaskSearchOptions = {
  limit?: number;
  includeTitle?: boolean;
  includeComments?: boolean;
  includeCommentBodies?: boolean;
  includeInboundWrittenComments?: boolean;
  matchAsCounterpartyName?: boolean;
};

export interface InboundTaskRepository {
  findTaskTextByIssueUrl?(
    issueUrl: string,
    options?: { rethrowOnError?: boolean },
  ): Promise<InboundTaskText | null>;
  findTaskTextsByIssueUrls?(
    issueUrls: string[],
  ): Promise<(InboundTaskText | null)[]>;
  beginSearchCycle?(): void;
  endSearchCycle?(): void;
  searchOpenTasksMentioning(
    searchScope: InboundTaskSearchScope,
    searchText: string,
    options?: InboundTaskSearchOptions,
  ): Promise<CandidateTask[]>;
  listOpenBoardTasks?(
    searchScope: InboundTaskSearchScope,
  ): Promise<CandidateTask[]>;
  searchOpenTasksCreatedFromInboundSince?(
    taskRepository: string,
    createdSinceIso: string,
  ): Promise<RecentInboundTaskSearchResult>;
  searchOpenTasksMentioningAny?(
    searchScope: InboundTaskSearchScope,
    searchTexts: string[],
    options?: InboundTaskSearchOptions,
  ): Promise<CandidateTask[]>;
  searchOpenTasksRecordingConversation(
    searchScope: InboundTaskSearchScope,
    conversationId: string,
  ): Promise<CandidateTask[]>;
  searchOpenTasksRecordingSender?(
    searchScope: InboundTaskSearchScope,
    senderAddress: string,
  ): Promise<CandidateTask[]>;
  searchOpenTasksRecordingCounterpartyKeys?(
    searchScope: InboundTaskSearchScope,
    keys: readonly CounterpartyKey[],
    ownDomains: readonly string[],
    rules: InboundCounterpartyKeyRules,
  ): Promise<CounterpartyRecordTask[]>;
  searchOpenTasksMentioningSentMessages?(
    searchScope: InboundTaskSearchScope,
    sentMessages: SentMessage[],
    options?: { rootConversationId?: string },
  ): Promise<CandidateTask[]>;
  searchOpenTasksMentioningConversationAfterSentMessages?(
    searchScope: InboundTaskSearchScope,
    conversationId: string,
    sentMessages: SentMessage[],
  ): Promise<CandidateTask[]>;
  taskRecordsConversation?(
    candidate: CandidateTask,
    conversationKey: string,
  ): Promise<boolean>;
  filterTasksRecordingConversation?(
    candidates: CandidateTask[],
    conversationKey: string,
  ): Promise<CandidateTask[]>;
  findTaskByExactTitleUpdatedSince(input: {
    taskRepository: string;
    title: string;
    updatedSinceIso: string;
  }): Promise<CandidateTask | null>;
  inboundMessageRecordedOn?(
    issueUrl: string,
    message: InboundMessage,
  ): Promise<boolean>;
  issueCreatedFromInboundMessage?(
    issueUrl: string,
    message: InboundMessage,
  ): Promise<boolean>;
  findTaskCreatedFromInboundMessage?(input: {
    taskRepository: string;
    message: InboundMessage;
  }): Promise<CandidateTask | null>;
  commentOnTask(issueUrl: string, body: string): Promise<void>;
  createTask(input: {
    taskRepository: string;
    title: string;
    body: string;
    labelNames: string[];
  }): Promise<CandidateTask>;
}
