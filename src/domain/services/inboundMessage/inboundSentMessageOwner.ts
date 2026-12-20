export type SentMessage = {
  sentMessageId: string;
  sentAtIso: string;
};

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
  sentMessages: readonly SentMessage[],
  mentions: readonly SentMessageMention[],
): string[] => {
  const owners = new Set<string>();
  for (const sentMessage of sentMessages) {
    const sentAt = Date.parse(sentMessage.sentAtIso);
    const earliest = mentions
      .filter((mention) => mention.sentMessageId === sentMessage.sentMessageId)
      .sort((a, b) => {
        const timeDifference =
          Date.parse(a.mentionedAtIso) - Date.parse(b.mentionedAtIso);
        return timeDifference === 0
          ? a.issueUrl.localeCompare(b.issueUrl)
          : timeDifference;
      })[0];
    if (earliest !== undefined) owners.add(earliest.issueUrl);
    for (const mention of mentions) {
      if (mention.sentMessageId !== sentMessage.sentMessageId) continue;
      const mentionedAt = Date.parse(mention.mentionedAtIso);
      if (mentionedAt >= sentAt && mentionedAt <= sentAt + 60 * 60 * 1000)
        owners.add(mention.issueUrl);
    }
  }
  return [...owners].sort();
};
