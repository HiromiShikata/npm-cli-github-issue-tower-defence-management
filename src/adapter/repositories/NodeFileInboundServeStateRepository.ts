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
      const value: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!isInboundServeState(value)) throw new Error('invalid serve state');
      return { ...initialState(new Date().toISOString()), ...value };
    } catch (e) {
      if (!isNodeError(e) || e.code !== 'ENOENT') throw e;
      const state = initialState(new Date().toISOString());
      this.write(state);
      return state;
    }
  }
  update(
    change: (current: InboundServeState) => Partial<InboundServeState>,
  ): InboundServeState {
    const current = this.load();
    const next = { ...current, ...change(current) };
    this.write(next);
    return next;
  }
  private write(state: InboundServeState): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state));
    fs.renameSync(temp, this.file);
  }
}
const initialState = (startedAtIso: string): InboundServeState => ({
  serviceStartedAtIso: startedAtIso,
  gmailHistoryId: null,
  gmailLastSuccessAtIso: null,
  gmailMessagesListedAtIso: null,
  chatLastSuccessAtIso: null,
  gmailWatchExpiresAtIso: null,
  chatSubscriptionName: null,
  chatSubscriptionExpiresAtIso: null,
  lastSweepAtIso: null,
  chatBaselineAtIso: null,
  recentNewTaskCreatedAtIso: [],
  consumedCodeHolds: [],
});
const isNodeError = (error: unknown): error is { code?: string } =>
  typeof error === 'object' && error !== null && 'code' in error;
const isInboundServeState = (value: unknown): value is InboundServeState =>
  typeof value === 'object' &&
  value !== null &&
  'serviceStartedAtIso' in value &&
  'gmailHistoryId' in value;
