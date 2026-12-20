import path from 'path';
import {
  ScheduleInboundInterimReplyUseCase,
  type ScheduleInboundInterimReplyResult,
} from '../../../domain/usecases/ScheduleInboundInterimReplyUseCase';
import { NodeFileInboundInterimReplyStateRepository } from '../../repositories/NodeFileInboundInterimReplyStateRepository';
import { readInboundOperationsConfig } from './inboundOperations';
import type { InboundChannelKind } from '../../../domain/entities/inboundMessage/InboundMessage';
import type { InboundMessageSource } from '../../../domain/entities/inboundMessage/InboundTriageRecord';

const isInboundChannelKind = (value: string): value is InboundChannelKind =>
  value === 'gmail' || value === 'chat' || value === 'slack';

export const runScheduleInboundInterimReply = async (options: {
  configFilePath: string;
  issueUrl: string;
  threadKey: string;
  receivedAtIso: string;
  dueAtIso: string;
  channel?: string;
  messageId?: string;
  dryRun: boolean;
}): Promise<ScheduleInboundInterimReplyResult> => {
  if ((options.channel === undefined) !== (options.messageId === undefined))
    throw new Error(
      options.channel === undefined
        ? '--channel is required when --messageId is given'
        : '--messageId is required when --channel is given',
    );
  let messageSource: InboundMessageSource | undefined;
  if (options.channel !== undefined) {
    if (!isInboundChannelKind(options.channel))
      throw new Error('--channel must be one of gmail, chat, slack');
    if (options.messageId !== undefined)
      messageSource = {
        channel: options.channel,
        messageId: options.messageId,
      };
  }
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
    messageSource,
    dryRun: options.dryRun,
  });
};
