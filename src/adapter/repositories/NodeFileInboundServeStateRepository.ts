import fs from 'fs';
import path from 'path';
import type {
  InboundServeState,
  InboundServeStateRepository,
} from '../../domain/usecases/adapter-interfaces/InboundServeStateRepository';
export class NodeFileInboundServeStateRepository implements InboundServeStateRepository {
  constructor(private readonly file: string) {}
  load(): InboundServeState {
    try {
      return JSON.parse(
        fs.readFileSync(this.file, 'utf8'),
      ) as InboundServeState;
    } catch (e) {
      if ((e as { code?: string }).code !== 'ENOENT') throw e;
      return {
        serviceStartedAtIso: new Date().toISOString(),
        gmailHistoryId: null,
        gmailLastSuccessAtIso: null,
        chatLastSuccessAtIso: null,
        gmailWatchExpiresAtIso: null,
        chatSubscriptionName: null,
        chatSubscriptionExpiresAtIso: null,
        lastSweepAtIso: null,
      };
    }
  }
  save(state: InboundServeState): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state));
    fs.renameSync(temp, this.file);
  }
}
