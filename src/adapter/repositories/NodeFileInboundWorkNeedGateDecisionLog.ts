import fs from 'fs';
import path from 'path';
import type {
  InboundWorkNeedGateDecisionLog,
  InboundWorkNeedGateDecisionRecord,
} from '../../domain/usecases/adapter-interfaces/InboundWorkNeedGateDecisionLog';

export class NodeFileInboundWorkNeedGateDecisionLog implements InboundWorkNeedGateDecisionLog {
  constructor(private readonly stateFilePath: string) {}
  async append(record: InboundWorkNeedGateDecisionRecord): Promise<void> {
    const filePath = path.join(
      path.dirname(this.stateFilePath),
      'work-need-gate-decisions.jsonl',
    );
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.appendFile(filePath, `${JSON.stringify(record)}\n`);
  }
}
