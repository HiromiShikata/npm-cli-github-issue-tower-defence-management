import type { CandidateTask } from '../../entities/inboundMessage/InboundMessage';

export interface InboundTaskRepository {
  searchOpenTasksMentioning(
    taskRepository: string,
    searchText: string,
  ): Promise<CandidateTask[]>;
  searchOpenTasksRecordingConversation(
    taskRepository: string,
    conversationId: string,
  ): Promise<CandidateTask[]>;
  searchOpenTasksMentioningSentMessages?(
    taskRepository: string,
    sentMessageIds: string[],
  ): Promise<CandidateTask[]>;
  searchOpenTasksWithSentRecordInConversation?(
    taskRepository: string,
    conversationId: string,
  ): Promise<CandidateTask[]>;
  findTaskByExactTitleUpdatedSince(input: {
    taskRepository: string;
    title: string;
    updatedSinceIso: string;
  }): Promise<CandidateTask | null>;
  commentOnTask(issueUrl: string, body: string): Promise<void>;
  createTask(input: {
    taskRepository: string;
    title: string;
    body: string;
    labelNames: string[];
  }): Promise<CandidateTask>;
}
