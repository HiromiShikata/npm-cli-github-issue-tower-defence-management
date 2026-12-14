import type { InboundWakePending } from '../../domain/entities/inboundMessage/InboundTriageRecord';
import type { InboundWakeStateRepository } from '../../domain/usecases/adapter-interfaces/InboundWakeStateRepository';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';
import { withInboundStateFileLock } from './inboundStateFileLock';
const isPending = (
  value: unknown,
): value is { pending: InboundWakePending[] } =>
  typeof value === 'object' &&
  value !== null &&
  'pending' in value &&
  Array.isArray(value.pending);
export class NodeFileInboundWakeStateRepository implements InboundWakeStateRepository {
  constructor(private readonly filePath: string) {}
  async readPending(): Promise<InboundWakePending[]> {
    const value = await readJsonFileOrNull(this.filePath);
    if (value === null) return [];
    if (!isPending(value))
      throw new Error(
        `inbound wake state has an unexpected shape: ${this.filePath}`,
      );
    return value.pending;
  }
  async writePending(entries: InboundWakePending[]): Promise<void> {
    await withInboundStateFileLock(this.filePath, async () => {
      await writeJsonFileAtomically(this.filePath, { pending: entries });
    });
  }
  async appendPending(entries: InboundWakePending[]): Promise<void> {
    await withInboundStateFileLock(this.filePath, async () => {
      await writeJsonFileAtomically(this.filePath, {
        pending: [...(await this.readPending()), ...entries],
      });
    });
  }
  async removePending(entries: InboundWakePending[]): Promise<void> {
    const keys = new Set(
      entries.map((entry) => `${entry.issueUrl}\u0000${entry.recordedAtIso}`),
    );
    await withInboundStateFileLock(this.filePath, async () => {
      const pending = await this.readPending();
      await writeJsonFileAtomically(this.filePath, {
        pending: pending.filter(
          (entry) => !keys.has(`${entry.issueUrl}\u0000${entry.recordedAtIso}`),
        ),
      });
    });
  }
}
