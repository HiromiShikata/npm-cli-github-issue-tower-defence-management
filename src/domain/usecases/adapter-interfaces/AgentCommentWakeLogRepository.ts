export interface AgentCommentWakeLogRepository {
  recentWakeTimesMs(issueUrl: string, sinceMs: number): Promise<number[]>;
  recordWake(issueUrl: string, atMs: number): Promise<void>;
}
