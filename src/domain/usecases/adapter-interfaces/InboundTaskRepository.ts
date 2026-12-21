import type { CandidateTask } from '../../entities/inboundMessage/InboundMessage';
import type { SentMessage } from '../../services/inboundMessage/inboundSentMessageOwner';

export type InboundTaskSearchOptions = {
  includeTitle?: boolean;
};

export type InboundIssueWorkflowState = {
  status: string | null;
  nextActionDate: Date | null;
  nextActionHour: number | null;
};

export interface InboundTaskRepository {
  findOpenTaskCandidatesByKeywords?(
    keywords: readonly string[],
  ): Promise<CandidateTask[]>;
  searchOpenTasksMentioning(
    taskRepository: string,
    searchText: string,
    options?: InboundTaskSearchOptions,
  ): Promise<CandidateTask[]>;
  searchOpenTasksRecordingConversation(
    taskRepository: string,
    conversationId: string,
  ): Promise<CandidateTask[]>;
  searchOpenTasksMentioningSentMessages?(
    taskRepository: string,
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
  commentOnTask(issueUrl: string, body: string): Promise<void>;
  readIssueWorkflowState?(issueUrl: string): Promise<InboundIssueWorkflowState>;
  updateIssueWorkflowState?(
    issueUrl: string,
    change: { status: string | null; clearNextAction: boolean },
  ): Promise<void>;
  createTask(input: {
    taskRepository: string;
    title: string;
    body: string;
    labelNames: string[];
  }): Promise<CandidateTask>;
}
