import type { CandidateTask } from '../../entities/inboundMessage/InboundMessage';
import { INBOUND_TASK_COMMENT_HEADER_LABELS } from './inboundTaskComment';

type ConversationIdentity = {
  channel: string;
  senderAddress: string;
  conversationId: string;
};

export type InboundTaskHeaderBlock = ConversationIdentity & {
  sentAtIso: string;
  subject: string;
};

export const inboundSameConversationKeyOf = (
  identity: ConversationIdentity,
): string =>
  JSON.stringify([
    identity.channel,
    identity.senderAddress,
    identity.conversationId,
  ]);

const headerValueOf = (line: string, label: string): string =>
  line.slice(`${label}: `.length);

export const inboundTaskHeaderBlocksOf = (
  body: string,
): InboundTaskHeaderBlock[] => {
  const lines = body.split('\n');
  const blocks: InboundTaskHeaderBlock[] = [];
  for (let index = 0; index <= lines.length - 5; index += 1) {
    if (
      !INBOUND_TASK_COMMENT_HEADER_LABELS.every((label, headerIndex) =>
        lines[index + headerIndex].startsWith(`${label}: `),
      )
    )
      continue;
    blocks.push({
      senderAddress: headerValueOf(
        lines[index],
        INBOUND_TASK_COMMENT_HEADER_LABELS[0],
      ),
      sentAtIso: headerValueOf(
        lines[index + 1],
        INBOUND_TASK_COMMENT_HEADER_LABELS[1],
      ),
      channel: headerValueOf(
        lines[index + 2],
        INBOUND_TASK_COMMENT_HEADER_LABELS[2],
      ),
      conversationId: headerValueOf(
        lines[index + 3],
        INBOUND_TASK_COMMENT_HEADER_LABELS[3],
      ),
      subject: headerValueOf(
        lines[index + 4],
        INBOUND_TASK_COMMENT_HEADER_LABELS[4],
      ),
    });
  }
  return blocks;
};

export const inboundSameConversationKeyOfTaskBody = (
  body: string,
): string | null => {
  const blocks = inboundTaskHeaderBlocksOf(body);
  const block = blocks.find((candidate) => candidate.conversationId !== '');
  return block === undefined ? null : inboundSameConversationKeyOf(block);
};

export const inboundSameConversationTaskOf = (
  message: ConversationIdentity,
  openInboundTasks: readonly CandidateTask[],
): CandidateTask | undefined => {
  if (message.conversationId === '') return undefined;
  const key = inboundSameConversationKeyOf(message);
  return openInboundTasks.find(
    (task) =>
      task.body !== undefined &&
      inboundTaskHeaderBlocksOf(task.body).some(
        (block) =>
          block.conversationId !== '' &&
          inboundSameConversationKeyOf(block) === key,
      ),
  );
};
