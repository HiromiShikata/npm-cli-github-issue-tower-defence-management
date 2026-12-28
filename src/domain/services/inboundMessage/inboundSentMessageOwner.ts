export type SentMessage = {
  sentMessageId: string;
  sentAtIso: string;
  recipientAddresses?: string[];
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

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const isSentMessageRecordedByRecipientAndTime = (
  text: string,
  sentMessage: SentMessage,
): boolean => {
  const recipientAddresses = sentMessage.recipientAddresses ?? [];
  if (recipientAddresses.length === 0) return false;
  const sentAt = new Date(sentMessage.sentAtIso);
  if (Number.isNaN(sentAt.getTime())) return false;
  const sentAtPattern = `${sentAt.getUTCFullYear().toString().padStart(4, '0')}-${(
    sentAt.getUTCMonth() + 1
  )
    .toString()
    .padStart(2, '0')}-${sentAt
    .getUTCDate()
    .toString()
    .padStart(2, '0')}T${sentAt
    .getUTCHours()
    .toString()
    .padStart(2, '0')}:${sentAt
    .getUTCMinutes()
    .toString()
    .padStart(2, '0')}:${sentAt.getUTCSeconds().toString().padStart(2, '0')}Z`;
  return (
    new RegExp(
      `(?<![A-Za-z0-9._%+-])(?:${recipientAddresses
        .map((address) => escapeRegExp(address))
        .join('|')})(?![A-Za-z0-9._%+-])`,
      'i',
    ).test(text) && new RegExp(`(?<![0-9])${sentAtPattern}(?![0-9])`).test(text)
  );
};

export const sentMessageOwnersOf = (
  sentMessages: readonly SentMessage[],
  mentions: readonly SentMessageMention[],
): string[] => {
  const owners = new Set<string>();
  for (const sentMessage of sentMessages) {
    const sentAt = Date.parse(sentMessage.sentAtIso);
    const ownMentions = mentions.filter(
      (mention) => mention.sentMessageId === sentMessage.sentMessageId,
    );
    const inWindow = ownMentions.filter((mention) => {
      const mentionedAt = Date.parse(mention.mentionedAtIso);
      return mentionedAt >= sentAt && mentionedAt <= sentAt + 60 * 60 * 1000;
    });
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

export type RecipientRecordCandidate = {
  issueUrl: string;
  recordCompletedAtIso: string;
};

export const recipientRecordOwnerOf = (
  candidates: readonly RecipientRecordCandidate[],
): string | null => {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0].issueUrl;
  const times = candidates.map((candidate) =>
    Date.parse(candidate.recordCompletedAtIso),
  );
  if (times.some((time) => Number.isNaN(time))) return null;
  const earliest = Math.min(...times);
  const earliestCandidates = candidates.filter(
    (_candidate, index) => times[index] === earliest,
  );
  return earliestCandidates.length === 1
    ? earliestCandidates[0].issueUrl
    : null;
};
