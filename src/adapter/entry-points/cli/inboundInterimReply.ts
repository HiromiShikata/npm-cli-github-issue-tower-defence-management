import path from 'path';
import {
  ScheduleInboundInterimReplyUseCase,
  type ScheduleInboundInterimReplyResult,
} from '../../../domain/usecases/ScheduleInboundInterimReplyUseCase';
import { NodeFileInboundInterimReplyStateRepository } from '../../repositories/NodeFileInboundInterimReplyStateRepository';
import { readInboundOperationsConfig } from './inboundOperations';

export const runScheduleInboundInterimReply = async (options: {
  configFilePath: string;
  issueUrl: string;
  threadKey: string;
  receivedAtIso: string;
  dueAtIso: string;
  dryRun: boolean;
}): Promise<ScheduleInboundInterimReplyResult> => {
  const config = readInboundOperationsConfig(options.configFilePath);
  return new ScheduleInboundInterimReplyUseCase({
    interimReplyStateRepository: new NodeFileInboundInterimReplyStateRepository(
      path.join(
        config.operations.stateDirectoryPath,
        'interim-reply-pending.json',
      ),
    ),
  }).execute({
    issueUrl: options.issueUrl,
    threadKey: options.threadKey,
    receivedAtIso: options.receivedAtIso,
    dueAtIso: options.dueAtIso,
    dryRun: options.dryRun,
  });
};
