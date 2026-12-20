import { google } from 'googleapis';
import type { JWT } from 'google-auth-library';

export type ChatServiceAccountConfig = {
  chatServiceAccountKeyFilePath: string;
  chatDelegatedUserEmail: string;
};

type JwtOptions = {
  keyFile: string;
  subject: string;
  scopes: string[];
};

export function googleServiceAccountClient(
  config: ChatServiceAccountConfig,
): JWT;
export function googleServiceAccountClient(
  config: ChatServiceAccountConfig,
  jwtConstructor: (options: JwtOptions) => unknown,
): unknown;
export function googleServiceAccountClient(
  config: ChatServiceAccountConfig,
  jwtConstructor: (options: JwtOptions) => unknown = (options) =>
    new google.auth.JWT(options),
) {
  return jwtConstructor({
    keyFile: config.chatServiceAccountKeyFilePath,
    subject: config.chatDelegatedUserEmail,
    scopes: ['https://www.googleapis.com/auth/chat.spaces'],
  });
}
