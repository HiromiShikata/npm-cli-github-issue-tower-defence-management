import fs from 'fs';
import path from 'path';
import type {
  InboundServeState,
  InboundServeStateRepository,
} from '../../domain/usecases/adapter-interfaces/InboundServeStateRepository';
export class NodeFileInboundServeStateRepository implements InboundServeStateRepository {
  private initialState: InboundServeState | null = null;
  constructor(private readonly file: string) {}
  load(): InboundServeState {
    try {
      const value: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!isInboundServeState(value)) throw new Error('invalid serve state');
      return value;
    } catch (e) {
      if (!isNodeError(e) || e.code !== 'ENOENT') throw e;
      const state = {
        serviceStartedAtIso: new Date().toISOString(),
        gmailHistoryId: null,
        gmailLastSuccessAtIso: null,
        chatLastSuccessAtIso: null,
        gmailWatchExpiresAtIso: null,
        chatSubscriptionName: null,
        chatSubscriptionExpiresAtIso: null,
        lastSweepAtIso: null,
      };
      this.initialState = state;
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(state));
      return state;
    }
  }
  save(state: InboundServeState): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state));
    fs.renameSync(temp, this.file);
  }
}
const isNodeError = (error: unknown): error is { code?: string } =>
  typeof error === 'object' && error !== null && 'code' in error;
const isInboundServeState = (value: unknown): value is InboundServeState =>
  typeof value === 'object' &&
  value !== null &&
  'serviceStartedAtIso' in value &&
  'gmailHistoryId' in value;
