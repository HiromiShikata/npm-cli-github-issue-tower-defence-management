import type { CandidateTask } from '../../entities/inboundMessage/InboundMessage';
import { INBOUND_TASK_COMMENT_HEADER_LABELS } from './inboundTaskComment';

type ConversationIdentity = {
  channel: string;
  senderAddress: string;
  conversationId: string;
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

export const inboundSameConversationKeyOfTaskBody = (
  body: string,
): string | null => {
  const lines = body.split('\n');
  const [senderLabel, , channelLabel, conversationLabel] =
    INBOUND_TASK_COMMENT_HEADER_LABELS;
  for (let index = 0; index <= lines.length - 5; index += 1) {
    if (
      INBOUND_TASK_COMMENT_HEADER_LABELS.every((label, headerIndex) =>
        lines[index + headerIndex].startsWith(`${label}: `),
      )
    ) {
      const conversationId = headerValueOf(lines[index + 3], conversationLabel);
      if (conversationId === '') return null;
      return inboundSameConversationKeyOf({
        senderAddress: headerValueOf(lines[index], senderLabel),
        channel: headerValueOf(lines[index + 2], channelLabel),
        conversationId,
      });
    }
  }
  return null;
};

// A later notice from the same sender in the same conversation is recorded on
// the open task an earlier notice created, without a judgement by the model.
export const inboundSameConversationTaskOf = (
  message: ConversationIdentity,
  openInboundTasks: readonly CandidateTask[],
): CandidateTask | undefined => {
  if (message.conversationId === '') return undefined;
  const key = inboundSameConversationKeyOf(message);
  return openInboundTasks.find(
    (task) =>
      task.body !== undefined &&
      inboundSameConversationKeyOfTaskBody(task.body) === key,
  );
};
