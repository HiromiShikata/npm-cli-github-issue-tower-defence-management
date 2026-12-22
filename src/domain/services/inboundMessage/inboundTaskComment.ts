import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

const INBOUND_TASK_BODY_MAX_CHARACTERS = 65536;
const INBOUND_TASK_BODY_MAX_BYTES = 120000;

export const INBOUND_TASK_COMMENT_HEADER_LABELS = [
  'Sender',
  'Sent at (UTC)',
  'Channel',
  'Conversation id',
  'Subject',
] as const;

export const inboundMessageKeyOf = (message: InboundMessage): string =>
  `${message.channel}:${message.messageId}`;

const inboundTaskCommentHeaderOf = (message: InboundMessage): string =>
  [
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[0]}: ${message.senderAddress}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[1]}: ${message.sentAtIso}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[2]}: ${message.channel}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[3]}: ${message.conversationId}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[4]}: ${message.subject}`,
  ].join('\n');

const inboundTaskBodyWithinLimitOf = (prefix: string, body: string): string => {
  const prefixCharacterCount = prefix.length;
  const prefixByteCount = new TextEncoder().encode(prefix).length;
  const untruncated = `${prefix}${body}`;
  if (
    untruncated.length <= INBOUND_TASK_BODY_MAX_CHARACTERS &&
    new TextEncoder().encode(untruncated).length <= INBOUND_TASK_BODY_MAX_BYTES
  )
    return untruncated;
  const markerOf = (omittedCharacters: number): string =>
    `[truncated: ${omittedCharacters} characters omitted]`;
  const keptBodyCharacters: string[] = [];
  let keptBodyCharacterCount = 0;
  let keptBodyByteCount = 0;
  for (const character of body) {
    const characterByteCount = new TextEncoder().encode(character).length;
    const candidateBodyCharacterCount =
      keptBodyCharacterCount + character.length;
    const marker = markerOf(body.length - candidateBodyCharacterCount);
    const candidateResultCharacterCount =
      prefixCharacterCount + candidateBodyCharacterCount + 1 + marker.length;
    const candidateByteCount =
      prefixByteCount +
      keptBodyByteCount +
      characterByteCount +
      1 +
      new TextEncoder().encode(marker).length;
    if (
      candidateResultCharacterCount <= INBOUND_TASK_BODY_MAX_CHARACTERS &&
      candidateByteCount <= INBOUND_TASK_BODY_MAX_BYTES
    ) {
      keptBodyCharacters.push(character);
      keptBodyCharacterCount = candidateBodyCharacterCount;
      keptBodyByteCount += characterByteCount;
    } else break;
  }
  const keptBody = keptBodyCharacters.join('');
  const marker = markerOf(body.length - keptBodyCharacterCount);
  return `${prefix}${keptBody}\n${marker}`;
};

export const inboundTaskCommentBodyOf = (message: InboundMessage): string =>
  inboundTaskBodyWithinLimitOf(
    `${inboundTaskCommentHeaderOf(message)}\n\n`,
    message.body,
  );

export const isInboundTaskCommentBody = (body: string): boolean => {
  const lines = body.split('\n');
  return INBOUND_TASK_COMMENT_HEADER_LABELS.every((label, index) =>
    lines[index]?.startsWith(`${label}: `),
  );
};

export const inboundNewTaskTitleOf = (message: InboundMessage): string => {
  const displayName =
    message.senderDisplayName?.trim() ||
    (message.channel === 'chat' && message.senderAddress.startsWith('users/')
      ? 'Google Chat sender'
      : message.senderAddress);
  const subject = message.subject.trim();
  const head =
    subject ||
    Array.from(message.body.replace(/\s+/g, ' ').trim()).slice(0, 40).join('');
  return Array.from(`${displayName}: ${head}`).slice(0, 200).join('');
};

export const inboundNewTaskBodyOf = (message: InboundMessage): string =>
  inboundTaskBodyWithinLimitOf(
    `Created from an inbound message by the inbound message ingest.\n\n${inboundTaskCommentHeaderOf(
      message,
    )}\n\n`,
    message.body,
  );
