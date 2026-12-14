import { loadConfigFile } from './projectConfig';

const tokenSourceWarning =
  'inbound triage OAuth token source is not configured: provide --tokenConfigFilePath, claudeCodeOauthTokenListJsonPath in --configFilePath, or CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH; triage will fail until it is configured.\n';

export const inboundTriageTokenListJsonPathOf = (options: {
  configFilePath: string;
  tokenConfigFilePath?: string;
}): string | null => {
  const configuredTokenListJsonPath = loadConfigFile(
    options.tokenConfigFilePath ?? options.configFilePath,
  ).claudeCodeOauthTokenListJsonPath;
  if (
    options.tokenConfigFilePath !== undefined &&
    configuredTokenListJsonPath === undefined
  ) {
    throw new Error(
      'token configuration must contain claudeCodeOauthTokenListJsonPath as a string',
    );
  }
  if (configuredTokenListJsonPath !== undefined) {
    return configuredTokenListJsonPath;
  }
  const environmentPath = process.env.CLAUDE_CODE_OAUTH_TOKEN_LIST_JSON_PATH;
  if (environmentPath !== undefined && environmentPath.length > 0) {
    return environmentPath;
  }
  process.stderr.write(tokenSourceWarning);
  return null;
};
