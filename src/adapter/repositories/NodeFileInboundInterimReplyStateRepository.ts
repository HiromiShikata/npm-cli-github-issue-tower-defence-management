import type { InboundInterimReplyPending } from '../../domain/entities/inboundMessage/InboundInterimReply';
import type { InboundInterimReplyStateRepository } from '../../domain/usecases/adapter-interfaces/InboundInterimReplyStateRepository';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';
import { withInboundStateFileLock } from './inboundStateFileLock';
import { upsertInboundInterimReplyPending } from '../../domain/services/inboundMessage/inboundInterimReply';

const reservationKeyOf = (entry: InboundInterimReplyPending): string =>
  [entry.issueUrl, entry.threadKey, entry.receivedAtIso, entry.dueAtIso].join(
    '\u0000',
  );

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

  async upsertPending(entry: InboundInterimReplyPending): Promise<void> {
    await withInboundStateFileLock(this.filePath, async () => {
      await writeJsonFileAtomically(this.filePath, {
        pending: upsertInboundInterimReplyPending(
          await this.readPending(),
          entry,
        ),
      });
    });
  }

  async markNoticePosted(
    entry: InboundInterimReplyPending,
    noticePostedAtIso: string,
  ): Promise<void> {
    const key = reservationKeyOf(entry);
    await withInboundStateFileLock(this.filePath, async () => {
      const pending = await this.readPending();
      await writeJsonFileAtomically(this.filePath, {
        pending: pending.map((item) =>
          reservationKeyOf(item) === key
            ? { ...item, noticePostedAtIso }
            : item,
        ),
      });
    });
  }

  async removePending(entries: InboundInterimReplyPending[]): Promise<void> {
    const keys = new Set(entries.map(reservationKeyOf));
    await withInboundStateFileLock(this.filePath, async () => {
      const pending = await this.readPending();
      await writeJsonFileAtomically(this.filePath, {
        pending: pending.filter((entry) => !keys.has(reservationKeyOf(entry))),
      });
    });
  }
}
