import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export const INBOUND_TASK_COMMENT_HEADER_LABELS = [
  'Sender',
  'Sent at (UTC)',
  'Channel',
  'Conversation id',
  'Subject',
] as const;

export const inboundMessageKeyOf = (message: InboundMessage): string =>
  `${message.channel}:${message.messageId}`;

export const inboundTaskCommentHeaderOf = (message: InboundMessage): string =>
  [
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[0]}: ${message.senderAddress}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[1]}: ${message.sentAtIso}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[2]}: ${message.channel}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[3]}: ${message.conversationId}`,
    `${INBOUND_TASK_COMMENT_HEADER_LABELS[4]}: ${message.subject}`,
  ].join('\n');

export const inboundTaskCommentBodyOf = (message: InboundMessage): string =>
  `${inboundTaskCommentHeaderOf(message)}\n\n${message.body}`;

export const INBOUND_NEW_TASK_BODY_PREFIX =
  'Created from an inbound message by the inbound message ingest.';

export const isInboundNewTaskBodyOf = (
  body: string,
  message: InboundMessage,
): boolean =>
  body
    .split('\n')
    .some((line) => line.trimEnd() === INBOUND_NEW_TASK_BODY_PREFIX) &&
  body.includes(inboundTaskCommentHeaderOf(message));

const inboundTaskHeaderOf = (body: string): string | null => {
  const lines = body.split('\n');
  for (let lineIndex = 0; lineIndex <= lines.length - 5; lineIndex += 1) {
    if (
      INBOUND_TASK_COMMENT_HEADER_LABELS.every((label, headerIndex) =>
        lines[lineIndex + headerIndex].startsWith(`${label}: `),
      )
    )
      return `${lines.slice(lineIndex, lineIndex + 5).join('\n')}${
        lines[lineIndex + 5] === '' ? '\n\n' : '\n'
      }`;
  }
  return null;
};

const inboundTaskPartEndOf = (
  body: string,
  start: number,
  limit: number,
): number => {
  const end = Math.min(start + limit, body.length);
  return end > start &&
    end < body.length &&
    body.charCodeAt(end - 1) >= 0xd800 &&
    body.charCodeAt(end - 1) <= 0xdbff &&
    body.charCodeAt(end) >= 0xdc00 &&
    body.charCodeAt(end) <= 0xdfff
    ? end - 1
    : end;
};

export const inboundTaskBodyPartsOf = (body: string): string[] => {
  if (body.length <= 65536) return [body];
  const header = inboundTaskHeaderOf(body);
  const parts: string[] = [];
  let bodyStart = 0;
  while (bodyStart < body.length) {
    const partPrefix = parts.length > 0 ? (header ?? '') : '';
    const partEnd = inboundTaskPartEndOf(
      body,
      bodyStart,
      65536 - partPrefix.length,
    );
    parts.push(`${partPrefix}${body.slice(bodyStart, partEnd)}`);
    bodyStart = partEnd;
  }
  return parts;
};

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
  `${INBOUND_NEW_TASK_BODY_PREFIX}\n\n${inboundTaskCommentBodyOf(message)}`;
