import type { InboundOutcomeBody } from '../../usecases/ProcessInboundMessagesUseCase';
export const labelNameForOutcome = (
  outcome: InboundOutcomeBody['outcome'],
  names: { recorded: string; newTask: string; noAction: string },
): string | null =>
  outcome === 'recorded' ||
  outcome === 'recordedWithoutTriage' ||
  outcome === 'actionOnExistingTask'
    ? names.recorded
    : outcome === 'taskCreated'
      ? names.newTask
      : outcome === 'ignored' || outcome === 'skipped'
        ? names.noAction
        : null;
