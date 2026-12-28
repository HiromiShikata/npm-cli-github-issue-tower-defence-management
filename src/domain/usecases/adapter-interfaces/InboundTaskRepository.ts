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

export type InboundTaskSearchOptions = {
  limit?: number;
  includeTitle?: boolean;
  includeComments?: boolean;
  includeInboundWrittenComments?: boolean;
  matchAsCounterpartyName?: boolean;
};

export interface InboundTaskRepository {
  findTaskTextByIssueUrl?(issueUrl: string): Promise<InboundTaskText | null>;
  beginSearchCycle?(): void;
  endSearchCycle?(): void;
  searchOpenTasksMentioning(
    taskRepository: string,
    searchText: string,
    options?: InboundTaskSearchOptions,
  ): Promise<CandidateTask[]>;
  searchOpenTasksCreatedFromInboundSince?(
    taskRepository: string,
    createdSinceIso: string,
  ): Promise<RecentInboundTaskSearchResult>;
  searchOpenTasksMentioningAny?(
    taskRepository: string,
    searchTexts: string[],
    options?: InboundTaskSearchOptions,
  ): Promise<CandidateTask[]>;
  searchOpenTasksRecordingConversation(
    taskRepository: string,
    conversationId: string,
  ): Promise<CandidateTask[]>;
  searchOpenTasksRecordingSender?(
    taskRepository: string,
    senderAddress: string,
  ): Promise<CandidateTask[]>;
  searchOpenTasksRecordingCounterpartyKeys?(
    taskRepository: string,
    keys: readonly CounterpartyKey[],
    ownDomains: readonly string[],
    rules: InboundCounterpartyKeyRules,
  ): Promise<CounterpartyRecordTask[]>;
  searchOpenTasksMentioningSentMessages?(
    taskRepository: string,
    sentMessages: SentMessage[],
    options?: { rootConversationId?: string },
  ): Promise<CandidateTask[]>;
  searchOpenTasksMentioningConversationAfterSentMessages?(
    taskRepository: string,
    conversationId: string,
    sentMessages: SentMessage[],
  ): Promise<CandidateTask[]>;
  taskRecordsConversation?(
    candidate: CandidateTask,
    conversationKey: string,
  ): Promise<boolean>;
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
