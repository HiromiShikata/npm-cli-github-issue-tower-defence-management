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

export const isWithinSentMessageWindow = (
  sentAtIso: string,
  atIso: string,
): boolean => {
  const sentAt = Date.parse(sentAtIso);
  const at = Date.parse(atIso);
  return at >= sentAt && at <= sentAt + 60 * 60 * 1000;
};

export const sentMessageOwnersOf = (
  sentMessages: readonly SentMessage[],
  mentions: readonly SentMessageMention[],
): string[] => {
  const owners = new Set<string>();
  for (const sentMessage of sentMessages) {
    const ownMentions = mentions.filter(
      (mention) => mention.sentMessageId === sentMessage.sentMessageId,
    );
    const inWindow = ownMentions.filter((mention) =>
      isWithinSentMessageWindow(sentMessage.sentAtIso, mention.mentionedAtIso),
    );
    if (inWindow.length > 0) {
      for (const mention of inWindow) owners.add(mention.issueUrl);
      continue;
    }
    const earliest = [...ownMentions].sort((a, b) => {
      const timeDifference =
        Date.parse(a.mentionedAtIso) - Date.parse(b.mentionedAtIso);
      return timeDifference === 0
        ? a.issueUrl.localeCompare(b.issueUrl)
        : timeDifference;
    })[0];
    if (earliest !== undefined) owners.add(earliest.issueUrl);
  }
  return [...owners].sort();
};
