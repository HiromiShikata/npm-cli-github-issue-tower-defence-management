import * as path from 'path';
import { AgentCommentWakeLogRepository } from '../../domain/usecases/adapter-interfaces/AgentCommentWakeLogRepository';
import { AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS } from '../../domain/usecases/agentCommentWakeRateLimit';
import { withInboundStateFileLock } from './inboundStateFileLock';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';
import { tdpmCacheDirectory } from './localStorageCacheDirectory';

type WakeLogFile = { wakes: Record<string, number[]> };

const isWakeLogFile = (value: unknown): value is WakeLogFile =>
  typeof value === 'object' &&
  value !== null &&
  'wakes' in value &&
  typeof value.wakes === 'object' &&
  value.wakes !== null &&
  !Array.isArray(value.wakes) &&
  Object.values(value.wakes).every(
    (times) =>
      Array.isArray(times) && times.every((time) => typeof time === 'number'),
  );

export const defaultAgentCommentWakeLogFilePath = (): string =>
  path.join(tdpmCacheDirectory(), 'agent-comment-wake-log.json');

export class FileSystemAgentCommentWakeLogRepository implements AgentCommentWakeLogRepository {
  constructor(
    private readonly filePath: string = defaultAgentCommentWakeLogFilePath(),
  ) {}

  private readWakes = async (): Promise<Record<string, number[]>> => {
    const value = await readJsonFileOrNull(this.filePath);
    if (value === null) return {};
    if (!isWakeLogFile(value))
      throw new Error(
        `agent comment wake log has an unexpected shape: ${this.filePath}`,
      );
    return value.wakes;
  };

  recentWakeTimesMs = async (
    issueUrl: string,
    sinceMs: number,
  ): Promise<number[]> => {
    const wakes = await this.readWakes();
    return (wakes[issueUrl] ?? []).filter((time) => time >= sinceMs);
  };

  recordWake = async (issueUrl: string, atMs: number): Promise<void> => {
    await withInboundStateFileLock(this.filePath, async () => {
      const wakes = await this.readWakes();
      const cutoffMs = atMs - AGENT_COMMENT_WAKE_WINDOW_MILLISECONDS;
      const kept: Record<string, number[]> = {};
      for (const [url, times] of Object.entries(wakes)) {
        const recent = times.filter((time) => time >= cutoffMs);
        if (recent.length > 0) kept[url] = recent;
      }
      kept[issueUrl] = [...(kept[issueUrl] ?? []), atMs];
      await writeJsonFileAtomically(this.filePath, { wakes: kept });
    });
  };
}
