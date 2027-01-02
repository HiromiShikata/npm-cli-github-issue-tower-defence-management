export type ChatServiceAccountConfig = {
  chatServiceAccountKeyFilePath: string;
  chatDelegatedUserEmail: string;
};

export type ChatServiceAccountJwtOptions = {
  keyFile: string;
  subject: string;
  scopes: string[];
};

export function googleServiceAccountClient<T>(
  config: ChatServiceAccountConfig,
  jwtConstructor: (options: ChatServiceAccountJwtOptions) => T,
): T {
  return jwtConstructor({
    keyFile: config.chatServiceAccountKeyFilePath,
    subject: config.chatDelegatedUserEmail,
    scopes: ['https://www.googleapis.com/auth/chat.spaces'],
  });
}
