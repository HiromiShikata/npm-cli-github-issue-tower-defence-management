import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export const directMessageSpaceKeyOf = (spaceName: string): string =>
  `directMessageSpace:${spaceName}`;

export const inboundThreadKeyOf = (message: InboundMessage): string =>
  message.directMessageSpaceName === undefined
    ? message.conversationId
    : directMessageSpaceKeyOf(message.directMessageSpaceName);

const threadNamePattern = /^(spaces\/[^/]+)\/threads\/[^/]+$/;

export const spaceNameOfThreadName = (threadName: string): string | null =>
  threadNamePattern.exec(threadName)?.[1] ?? null;

export const threadKeyMatchesAnswerKey = (
  answerKey: string,
  threadKey: string,
): boolean => {
  if (answerKey === threadKey) return true;
  const spaceName = spaceNameOfThreadName(threadKey);
  return spaceName !== null && answerKey === directMessageSpaceKeyOf(spaceName);
};
