export type AgentCommentWakeClaim =
  | { kind: 'claimed' }
  | { kind: 'alreadyClaimed' }
  | { kind: 'rateLimited'; retryAtMs: number };

export interface AgentCommentWakeLogRepository {
  claimWake(params: {
    issueUrl: string;
    commentKey: string;
    atMs: number;
  }): Promise<AgentCommentWakeClaim>;
  releaseWake(params: { issueUrl: string; commentKey: string }): Promise<void>;
}
