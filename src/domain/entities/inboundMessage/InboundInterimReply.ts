export type InboundInterimReplyPending = {
  issueUrl: string;
  threadKey: string;
  receivedAtIso: string;
  dueAtIso: string;
  noticePostedAtIso?: string;
};
