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
  const textEncoder = new TextEncoder();
  const utf8ByteCountOf = (value: string): number =>
    textEncoder.encode(value).length;
  const prefixCharacterCount = prefix.length;
  const prefixByteCount = utf8ByteCountOf(prefix);
  const untruncated = `${prefix}${body}`;
  if (
    untruncated.length <= INBOUND_TASK_BODY_MAX_CHARACTERS &&
    utf8ByteCountOf(untruncated) <= INBOUND_TASK_BODY_MAX_BYTES
  )
    return untruncated;
  const marker = `[truncated: ${body.length} characters omitted]`;
  const markerCharacterCount = marker.length;
  const markerByteCount = utf8ByteCountOf(marker);
  const remainingCharacterCount =
    INBOUND_TASK_BODY_MAX_CHARACTERS -
    prefixCharacterCount -
    markerCharacterCount -
    2;
  const remainingByteCount =
    INBOUND_TASK_BODY_MAX_BYTES - prefixByteCount - markerByteCount - 2;
  const beginningCharacterLimit = Math.floor(remainingCharacterCount / 2);
  const endCharacterLimit = remainingCharacterCount - beginningCharacterLimit;
  const beginningByteLimit = Math.floor(remainingByteCount / 2);
  const endByteLimit = remainingByteCount - beginningByteLimit;
  const keptBeginningCharacters: string[] = [];
  let keptBeginningCharacterCount = 0;
  let keptBeginningByteCount = 0;
  for (const character of body) {
    const characterByteCount = utf8ByteCountOf(character);
    if (
      keptBeginningCharacterCount + character.length >
        beginningCharacterLimit ||
      keptBeginningByteCount + characterByteCount > beginningByteLimit
    )
      break;
    keptBeginningCharacters.push(character);
    keptBeginningCharacterCount += character.length;
    keptBeginningByteCount += characterByteCount;
  }
  const keptEndCharacters: string[] = [];
  let keptEndCharacterCount = 0;
  let keptEndByteCount = 0;
  for (const character of Array.from(body).reverse()) {
    const characterByteCount = utf8ByteCountOf(character);
    if (
      keptEndCharacterCount + character.length > endCharacterLimit ||
      keptEndByteCount + characterByteCount > endByteLimit
    )
      break;
    keptEndCharacters.push(character);
    keptEndCharacterCount += character.length;
    keptEndByteCount += characterByteCount;
  }
  let keptBeginning = keptBeginningCharacters.join('');
  let keptEnd = keptEndCharacters.reverse().join('');
  if (keptBeginning.length > keptEnd.length * 1.5)
    keptBeginning = Array.from(keptBeginning)
      .slice(0, Math.floor(keptEnd.length * 1.5))
      .join('');
  else if (keptEnd.length > keptBeginning.length * 1.5)
    keptEnd = Array.from(keptEnd)
      .slice(-Math.floor(keptBeginning.length * 1.5))
      .join('');
  const omittedCharacterCount =
    body.length - keptBeginning.length - keptEnd.length;
  return `${prefix}${keptBeginning}\n[truncated: ${omittedCharacterCount} characters omitted]\n${keptEnd}`;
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
