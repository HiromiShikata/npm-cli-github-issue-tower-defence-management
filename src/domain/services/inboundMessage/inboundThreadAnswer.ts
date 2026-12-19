import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { InboundThreadAnswer } from '../../entities/inboundMessage/InboundThreadAnswer';
import { inboundThreadKeyOf } from './inboundThreadKey';

export const inboundThreadAnswerOf = (
  message: InboundMessage,
  ownerSenderIds: readonly string[],
): InboundThreadAnswer | null =>
  message.isSentByMailbox || ownerSenderIds.includes(message.senderAddress)
    ? {
        threadKey: inboundThreadKeyOf(message),
        answeredAtIso: message.sentAtIso,
      }
    : null;

export const mergeInboundThreadAnswers = (
  answers: InboundThreadAnswer[],
  incoming: InboundThreadAnswer,
): InboundThreadAnswer[] => {
  const existing = answers.find(
    (answer) => answer.threadKey === incoming.threadKey,
  );
  if (existing === undefined) return [...answers, incoming];
  if (Date.parse(incoming.answeredAtIso) <= Date.parse(existing.answeredAtIso))
    return answers;
  return answers.map((answer) =>
    answer.threadKey === incoming.threadKey ? incoming : answer,
  );
};

export const isThreadAnsweredAfter = (
  answers: InboundThreadAnswer[],
  threadKey: string,
  receivedAtIso: string,
): boolean => {
  const answer = answers.find((item) => item.threadKey === threadKey);
  return (
    answer !== undefined &&
    Date.parse(answer.answeredAtIso) > Date.parse(receivedAtIso)
  );
};
