import type {
  InboundWorkNeedGateDecisionLog,
  InboundWorkNeedGateDecisionRecord,
  InboundWorkNeedGateSkippedMessageLog,
  InboundWorkNeedGateSkippedMessageRecord,
} from '../../domain/usecases/adapter-interfaces/InboundWorkNeedGateDecisionLog';

export class NoOpInboundWorkNeedGateDecisionLog implements InboundWorkNeedGateDecisionLog {
  async append(_record: InboundWorkNeedGateDecisionRecord): Promise<void> {}
}

export class NoOpInboundWorkNeedGateSkippedMessageLog implements InboundWorkNeedGateSkippedMessageLog {
  async append(
    _record: InboundWorkNeedGateSkippedMessageRecord,
  ): Promise<void> {}
}
