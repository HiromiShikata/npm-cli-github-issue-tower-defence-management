export type InboundTaskText = {
  issueUrl: string;
  title: string;
  body: string;
  inboundWrittenComments: readonly string[];
  otherComments: readonly string[];
};
