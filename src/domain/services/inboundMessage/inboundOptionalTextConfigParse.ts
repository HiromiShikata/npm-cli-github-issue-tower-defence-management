const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const optionalText = (
  section: unknown,
  parent: string,
  key: string,
): string | null => {
  if (!isRecord(section) || !isRecord(section[parent])) return null;
  const value = section[parent][key];
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(
      `inboundMessageIngest.${parent}.${key} must be a non-empty string`,
    );
  return value;
};

export const parseInboundOwnerReplyBodyNote = (
  section: unknown,
): string | null => optionalText(section, 'ownerReplyTask', 'bodyNote');

export const parseInboundInterimReplyLive = (section: unknown): boolean => {
  if (!isRecord(section) || !isRecord(section.interimReply)) return false;
  const value = section.interimReply.live;
  if (value === undefined) return false;
  if (typeof value !== 'boolean')
    throw new Error(
      'inboundMessageIngest.interimReply.live must be true or false',
    );
  return value;
};

export const parseInboundInterimReplyDueCommentTemplate = (
  section: unknown,
): string | null => {
  const template = optionalText(section, 'interimReply', 'dueCommentTemplate');
  if (template !== null && !template.includes('{dueAtIso}'))
    throw new Error(
      'inboundMessageIngest.interimReply.dueCommentTemplate must contain {dueAtIso}',
    );
  return template;
};
