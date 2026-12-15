export type InboundOperationsProject = {
  projectCode: string;
  projectUrl: string;
};
export type InboundOpusCheckConfig = { model: string; rulesFilePath: string };
export type InboundSlackConfig = {
  botTokenFilePath: string;
  botUserId: string;
  channelTypes: ('public_channel' | 'private_channel')[];
  userTokenFilePath?: string;
  userTokenCookieFilePath?: string;
};
export type InboundOperationsConfig = {
  stateDirectoryPath: string;
  opusCheck: InboundOpusCheckConfig;
  slack: InboundSlackConfig | null;
  projects: InboundOperationsProject[];
};
