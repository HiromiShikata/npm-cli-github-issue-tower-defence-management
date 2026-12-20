export type SentMessageMention = {
  sentMessageId: string;
  issueUrl: string;
  mentionedAtIso: string;
};

export const mentionsSentMessageId = (
  text: string,
  sentMessageId: string,
): boolean =>
  new RegExp(`(?<![0-9a-z])${sentMessageId}(?![0-9a-z])`).test(text);

export const sentMessageOwnersOf = (
  mentions: readonly SentMessageMention[],
): string[] => {
  const ownerBySentMessageId = new Map<string, SentMessageMention>();
  for (const mention of mentions) {
    const current = ownerBySentMessageId.get(mention.sentMessageId);
    if (
      current === undefined ||
      mention.mentionedAtIso < current.mentionedAtIso ||
      (mention.mentionedAtIso === current.mentionedAtIso &&
        mention.issueUrl < current.issueUrl)
    )
      ownerBySentMessageId.set(mention.sentMessageId, mention);
  }
  return [
    ...new Set([...ownerBySentMessageId.values()].map((x) => x.issueUrl)),
  ].sort();
};
