import type { CandidateTask, InboundMessage } from '../../entities/inboundMessage/InboundMessage';

export const inboundOwnerReplyMarkerOf = (threadKey: string): string => {
  throw new Error('not implemented');
};

export const inboundOwnerReplyTaskOf = (
  candidates: CandidateTask[],
  threadKey: string,
): CandidateTask | null => {
  throw new Error('not implemented');
};

export const inboundOwnerReplyTaskBodyOf = (input: {
  threadKey: string;
  ownerHeldIssueUrl: string;
  message: InboundMessage;
}): string => {
  throw new Error('not implemented');
};

export const isInboundOwnerHeldStatus = (status: string | null): boolean => {
  throw new Error('not implemented');
};

export const inboundIssueRepositoryOf = (issueUrl: string): string => {
  throw new Error('not implemented');
};
