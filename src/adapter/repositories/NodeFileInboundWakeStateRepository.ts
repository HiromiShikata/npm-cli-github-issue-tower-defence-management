import fs from 'fs';
import path from 'path';
import type { InboundWakePending } from '../../domain/entities/inboundMessage/InboundTriageRecord';
import type { InboundWakeStateRepository } from '../../domain/usecases/adapter-interfaces/InboundWakeStateRepository';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';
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
    await this.withLock(async () => {
      await writeJsonFileAtomically(this.filePath, { pending: entries });
    });
  }
  async appendPending(entries: InboundWakePending[]): Promise<void> {
    await this.withLock(async () => {
      await writeJsonFileAtomically(this.filePath, {
        pending: [...(await this.readPending()), ...entries],
      });
    });
  }
  async removePending(entries: InboundWakePending[]): Promise<void> {
    const keys = new Set(
      entries.map((entry) => `${entry.issueUrl}\u0000${entry.recordedAtIso}`),
    );
    await this.withLock(async () => {
      const pending = await this.readPending();
      await writeJsonFileAtomically(this.filePath, {
        pending: pending.filter(
          (entry) => !keys.has(`${entry.issueUrl}\u0000${entry.recordedAtIso}`),
        ),
      });
    });
  }
  private async withLock(action: () => Promise<void>): Promise<void> {
    const lockPath = `${this.filePath}.lock`;
    await fs.promises.mkdir(path.dirname(lockPath), { recursive: true });
    for (let attempt = 0; attempt < 200; attempt += 1) {
      try {
        await fs.promises.mkdir(lockPath);
        try {
          await action();
        } finally {
          await fs.promises.rm(lockPath, { recursive: true, force: true });
        }
        return;
      } catch (error) {
        if (
          typeof error !== 'object' ||
          error === null ||
          !('code' in error) ||
          error.code !== 'EEXIST'
        )
          throw error;
        try {
          const lock = await fs.promises.stat(lockPath);
          if (Date.now() - lock.mtimeMs > 30000)
            await fs.promises.rm(lockPath, { recursive: true, force: true });
        } catch (statError) {
          if (
            typeof statError !== 'object' ||
            statError === null ||
            !('code' in statError) ||
            statError.code !== 'ENOENT'
          )
            throw statError;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    throw new Error(`could not acquire inbound wake state lock: ${lockPath}`);
  }
}
