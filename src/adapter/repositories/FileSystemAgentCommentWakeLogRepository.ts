import * as path from 'path';
import {
  AgentCommentWakeClaim,
  AgentCommentWakeLogRepository,
} from '../../domain/usecases/adapter-interfaces/AgentCommentWakeLogRepository';
import {
  AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS,
  AGENT_MESSAGE_WAKE_RETENTION_MILLISECONDS,
  isAgentCommentWakeRateLimited,
  isMessageWakeCommentKey,
} from '../../domain/usecases/agentCommentWakeRateLimit';
import { withInboundStateFileLock } from './inboundStateFileLock';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';
import { tdpmCacheDirectory } from './localStorageCacheDirectory';

type AgentCommentWake = { commentKey: string; atMs: number };

type WakeLogFile = { wakes: Record<string, AgentCommentWake[]> };

const isAgentCommentWake = (value: unknown): value is AgentCommentWake =>
  typeof value === 'object' &&
  value !== null &&
  'commentKey' in value &&
  typeof value.commentKey === 'string' &&
  'atMs' in value &&
  typeof value.atMs === 'number';

const isWakeLogFile = (value: unknown): value is WakeLogFile =>
  typeof value === 'object' &&
  value !== null &&
  'wakes' in value &&
  typeof value.wakes === 'object' &&
  value.wakes !== null &&
  !Array.isArray(value.wakes) &&
  Object.values(value.wakes).every(
    (wakes) => Array.isArray(wakes) && wakes.every(isAgentCommentWake),
  );

export const defaultAgentCommentWakeLogFilePath = (): string =>
  path.join(tdpmCacheDirectory(), 'agent-comment-wake-log.json');

export class FileSystemAgentCommentWakeLogRepository implements AgentCommentWakeLogRepository {
  constructor(
    private readonly filePath: string = defaultAgentCommentWakeLogFilePath(),
  ) {}

  private readWakes = async (): Promise<Record<string, AgentCommentWake[]>> => {
    const value = await readJsonFileOrNull(this.filePath);
    if (value === null) return {};
    if (!isWakeLogFile(value))
      throw new Error(
        `agent comment wake log has an unexpected shape: ${this.filePath}`,
      );
    return value.wakes;
  };

  claimWake = async (params: {
    issueUrl: string;
    commentKey: string;
    atMs: number;
  }): Promise<AgentCommentWakeClaim> =>
    withInboundStateFileLock(
      this.filePath,
      async (): Promise<AgentCommentWakeClaim> => {
        const { issueUrl, commentKey, atMs } = params;
        const cutoffMs = atMs - AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS;
        const messageCutoffMs =
          atMs - AGENT_MESSAGE_WAKE_RETENTION_MILLISECONDS;
        const kept: Record<string, AgentCommentWake[]> = {};
        for (const [url, wakes] of Object.entries(await this.readWakes())) {
          const recent = wakes.filter((wake) =>
            isMessageWakeCommentKey(wake.commentKey)
              ? wake.atMs >= messageCutoffMs
              : wake.atMs >= cutoffMs,
          );
          if (recent.length > 0) kept[url] = recent;
        }
        const issueWakes = kept[issueUrl] ?? [];
        if (issueWakes.some((wake) => wake.commentKey === commentKey))
          return { kind: 'alreadyClaimed' };
        const wakeTimesMs = issueWakes
          .filter((wake) => wake.atMs >= cutoffMs)
          .map((wake) => wake.atMs);
        if (isAgentCommentWakeRateLimited(wakeTimesMs, atMs))
          return {
            kind: 'rateLimited',
            retryAtMs:
              Math.min(...wakeTimesMs) +
              AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS +
              1,
          };
        kept[issueUrl] = [...issueWakes, { commentKey, atMs }];
        await writeJsonFileAtomically(this.filePath, { wakes: kept });
        return { kind: 'claimed' };
      },
    );

  hasWake = async (params: {
    issueUrl: string;
    commentKey: string;
  }): Promise<boolean> =>
    (await this.readWakes())[params.issueUrl]?.some(
      (wake) => wake.commentKey === params.commentKey,
    ) ?? false;

  releaseWake = async (params: {
    issueUrl: string;
    commentKey: string;
  }): Promise<void> => {
    await withInboundStateFileLock(this.filePath, async () => {
      const wakes = await this.readWakes();
      await writeJsonFileAtomically(this.filePath, {
        wakes: {
          ...wakes,
          [params.issueUrl]: (wakes[params.issueUrl] ?? []).filter(
            (wake) => wake.commentKey !== params.commentKey,
          ),
        },
      });
    });
  };
}
