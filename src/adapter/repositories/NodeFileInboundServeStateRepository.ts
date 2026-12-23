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
      const fileDescriptor = fs.openSync(this.file, 'r');
      let contents = '';
      const buffer = Buffer.alloc(8192);
      try {
        let bytesRead: number;
        do {
          bytesRead = fs.readSync(
            fileDescriptor,
            buffer,
            0,
            buffer.length,
            null,
          );
          contents += buffer.toString('utf8', 0, bytesRead);
        } while (bytesRead === buffer.length);
      } finally {
        fs.closeSync(fileDescriptor);
      }
      const value: unknown = JSON.parse(contents);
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
    return withServeStateFileLock(this.file, () => {
      const current = this.load();
      const next = { ...current, ...change(current) };
      this.write(next);
      return next;
    });
  }
  private write(state: InboundServeState): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state));
    fs.renameSync(temp, this.file);
  }
}

const withServeStateFileLock = <T>(file: string, action: () => T): T => {
  const lockPath = `${file}.lock`;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const waitBuffer = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 1200; attempt += 1) {
    try {
      fs.mkdirSync(lockPath);
      try {
        return action();
      } finally {
        fs.rmSync(lockPath, { recursive: true, force: true });
      }
    } catch (error) {
      if (!isNodeError(error) || error.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs > 30000)
          fs.rmSync(lockPath, { recursive: true, force: true });
      } catch (statError) {
        if (!isNodeError(statError) || statError.code !== 'ENOENT')
          throw statError;
      }
      Atomics.wait(waitBuffer, 0, 0, 25);
    }
  }
  throw new Error(`could not acquire inbound serve state lock: ${lockPath}`);
};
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
  gmailHistoryCursorObtainedAtIso: null,
  consumedCodeHolds: [],
  gmailPendingRetries: [],
  gmailPendingLabels: [],
});
const isNodeError = (error: unknown): error is { code?: string } =>
  typeof error === 'object' && error !== null && 'code' in error;
const isInboundServeState = (value: unknown): value is InboundServeState =>
  typeof value === 'object' &&
  value !== null &&
  'serviceStartedAtIso' in value &&
  'gmailHistoryId' in value;
