import fs from 'fs';
import path from 'path';
import type {
  InboundWorkNeedGateSkippedMessageLog,
  InboundWorkNeedGateSkippedMessageRecord,
} from '../../domain/usecases/adapter-interfaces/InboundWorkNeedGateDecisionLog';

export class NodeFileInboundWorkNeedGateSkippedMessageLog implements InboundWorkNeedGateSkippedMessageLog {
  constructor(private readonly stateFilePath: string) {}
  async append(record: InboundWorkNeedGateSkippedMessageRecord): Promise<void> {
    const date = record.receivedAt.slice(0, 10);
    const filePath = path.join(
      path.dirname(this.stateFilePath),
      `work-need-gate-skipped-${date}.jsonl`,
    );
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.appendFile(filePath, `${JSON.stringify(record)}\n`);
  }
}
