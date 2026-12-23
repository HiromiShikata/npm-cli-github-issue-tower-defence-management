import type {
  CandidateTask,
  InboundMessage,
} from '../../entities/inboundMessage/InboundMessage';
import {
  inboundTaskCommentBodyOf,
  inboundMessageKeyOf,
} from './inboundTaskComment';
import {
  IN_TMUX_STATUS_NAME,
  TODO_STATUS_NAME,
} from '../../entities/WorkflowStatus';

const INBOUND_ISSUE_URL_PATTERN =
  /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/issues\/\d+$/;

export const inboundOwnerReplyMarkerOf = (threadKey: string): string =>
  `<!-- inbound-owner-reply-thread: ${threadKey} -->`;

export const inboundOwnerReplyTaskOf = (
  candidates: CandidateTask[],
  threadKey: string,
): CandidateTask | null => {
  const marker = inboundOwnerReplyMarkerOf(threadKey);
  return (
    candidates.find(
      (candidate) =>
        candidate.summary?.includes(marker) === true ||
        candidate.body?.includes(marker) === true,
    ) ?? null
  );
};

export const inboundOwnerReplyTaskBodyOf = (input: {
  threadKey: string;
  ownerHeldIssueUrl: string;
  message: InboundMessage;
  bodyNote: string;
}): string =>
  [
    inboundOwnerReplyMarkerOf(input.threadKey),
    '',
    input.bodyNote,
    '',
    `Owner-held issue: ${input.ownerHeldIssueUrl}`,
    `Message: ${inboundMessageKeyOf(input.message)}`,
    '',
    inboundTaskCommentBodyOf(input.message),
  ].join('\n');

export const isInboundOwnerHeldStatus = (status: string | null): boolean =>
  status === TODO_STATUS_NAME || status === IN_TMUX_STATUS_NAME;

export const isInboundIssueUrl = (issueUrl: string): boolean =>
  INBOUND_ISSUE_URL_PATTERN.test(issueUrl);

export const inboundIssueRepositoryOf = (issueUrl: string): string => {
  const match = INBOUND_ISSUE_URL_PATTERN.exec(issueUrl);
  if (match === null) throw new Error(`not a GitHub issue URL: ${issueUrl}`);
  return match[1];
};
