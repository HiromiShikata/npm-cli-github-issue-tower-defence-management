import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { InboundThreadAnswer } from '../../entities/inboundMessage/InboundThreadAnswer';

export const inboundThreadAnswerOf = (
  message: InboundMessage,
  ownerSenderIds: readonly string[],
): InboundThreadAnswer | null => {
  throw new Error('not implemented');
};

export const mergeInboundThreadAnswers = (
  answers: InboundThreadAnswer[],
  incoming: InboundThreadAnswer,
): InboundThreadAnswer[] => {
  throw new Error('not implemented');
};

export const isThreadAnsweredAfter = (
  answers: InboundThreadAnswer[],
  threadKey: string,
  receivedAtIso: string,
): boolean => {
  throw new Error('not implemented');
};
