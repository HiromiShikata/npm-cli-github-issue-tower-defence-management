import type { InboundWakePending } from '../../entities/inboundMessage/InboundTriageRecord';
export interface InboundWakeStateRepository {
  readPending(): Promise<InboundWakePending[]>;
  writePending(entries: InboundWakePending[]): Promise<void>;
  appendPending(entries: InboundWakePending[]): Promise<void>;
  removePending?(entries: InboundWakePending[]): Promise<void>;
  updatePending(input: {
    remove: InboundWakePending[];
    replace: InboundWakePending[];
  }): Promise<void>;
}
