export const parseInboundOwnerSenderIds = (section: unknown): string[] => {
  if (typeof section !== 'object' || section === null) return [];
  if (!('ownerSenderIds' in section) || section.ownerSenderIds === undefined)
    return [];
  const value = section.ownerSenderIds;
  if (
    !Array.isArray(value) ||
    !value.every(
      (entry): entry is string =>
        typeof entry === 'string' && entry.trim() !== '',
    )
  )
    throw new Error(
      'inboundMessageIngest.ownerSenderIds must be a list of non-empty strings',
    );
  return value;
};
