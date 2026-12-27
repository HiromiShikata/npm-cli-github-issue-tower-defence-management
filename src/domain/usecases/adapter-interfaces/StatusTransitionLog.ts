import type { StatusTransitionRecord } from '../../entities/StatusTransition';

export interface StatusTransitionLog {
  readAll: () => Promise<StatusTransitionRecord[]>;
  append: (records: StatusTransitionRecord[]) => Promise<void>;
}
