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
  commentOnTask(issueUrl: string, body: string): Promise<void>;
  createTask(input: {
    taskRepository: string;
    title: string;
    body: string;
    labelNames: string[];
  }): Promise<CandidateTask>;
}
