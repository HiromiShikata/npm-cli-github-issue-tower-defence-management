import type { InboundInterimReplyPending } from '../../domain/entities/inboundMessage/InboundInterimReply';
import type { InboundInterimReplyStateRepository } from '../../domain/usecases/adapter-interfaces/InboundInterimReplyStateRepository';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';
import { withInboundStateFileLock } from './inboundStateFileLock';

const isPendingState = (
  value: unknown,
): value is { pending: InboundInterimReplyPending[] } =>
  typeof value === 'object' &&
  value !== null &&
  'pending' in value &&
  Array.isArray(value.pending);

export class NodeFileInboundInterimReplyStateRepository implements InboundInterimReplyStateRepository {
  constructor(private readonly filePath: string) {}

  async readPending(): Promise<InboundInterimReplyPending[]> {
    const value = await readJsonFileOrNull(this.filePath);
    if (value === null) return [];
    if (!isPendingState(value))
      throw new Error(
        `inbound interim reply state has an unexpected shape: ${this.filePath}`,
      );
    return value.pending;
  }

  async writePending(entries: InboundInterimReplyPending[]): Promise<void> {
    await withInboundStateFileLock(this.filePath, async () => {
      await writeJsonFileAtomically(this.filePath, { pending: entries });
    });
  }
}
