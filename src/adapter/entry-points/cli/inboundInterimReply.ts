import type { ScheduleInboundInterimReplyResult } from '../../../domain/usecases/ScheduleInboundInterimReplyUseCase';

export const runScheduleInboundInterimReply = async (options: {
  configFilePath: string;
  issueUrl: string;
  threadKey: string;
  receivedAtIso: string;
  dueAtIso: string;
  live: boolean;
}): Promise<ScheduleInboundInterimReplyResult> => {
  throw new Error('not implemented');
};
