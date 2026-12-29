import YAML, { type YAMLError } from 'yaml';
import * as fs from 'fs';
import { fetchGithubGraphql } from '../../repositories/githubGraphqlClient';
import {
  GitHubRateLimitError,
  hasRateLimitSignals,
} from '../../repositories/issue/githubRateLimitRetry';

export type ConfigFile = {
  projectUrl?: string;
  manager?: string;
  defaultAgentName?: string;
  developerAgentNames?: string[];
  defaultLlmModelName?: string;
  defaultLlmEffortLevel?: string;
  defaultLlmAutocompactMode?: string;
  defaultLlmAgentName?: string;
  maximumPreparingIssuesCount?: number;
  utilizationPercentageThreshold?: number;
  allowedIssueAuthors?: string;
  autoAssignManagerAuthors?: string;
  thresholdForAutoReject?: number;
  thresholdForDispatchLoop?: number;
  workflowBlockerResolvedWebhookUrl?: string;
  projectName?: string;
  preparationProcessCheckCommand?: string;
  codexHomeCandidates?: string[];
  claudeCodeOauthTokenListJsonPath?: string;
  awLogDirectoryPath?: string;
  agentDefinitionsDirectoryPath?: string;
  awLogStaleThresholdMinutes?: number;
  labelsAsLlmAgentName?: string[];
  labelsNotRequiringPullRequest?: string[];
  agentDesignationLabelsToKeep?: string[];
  changeTargetPathAliases?: Record<string, string>;
  agents?: string[];
  consoleDataOutputDir?: string;
  workerHostsPath?: string;
  localHostName?: string;
  consoleAccessToken?: string;
  consoleWebPushEnabled?: boolean;
  consoleWebPushVapidPublicKey?: string;
  consoleWebPushVapidPrivateKey?: string;
  consoleWebPushVapidSubject?: string;
  consoleTimeTrackingSelection?: ConsoleTimeTrackingSelectionConfig;
  previousConsoleAccessToken?: string;
  previousConsoleAccessTokenExpiresAt?: string;
  previousConsoleAccessTokens?: Array<{
    token: string | undefined;
    expiresAt: string | undefined;
  }>;
  consoleProjects?: Record<string, string>;
  consoleGithubTokens?: Record<string, string>;
  consoleGithubAppPrivateKeyPaths?: Record<string, string[]>;
  consoleGithubTokenFileDir?: string;
  consoleProjectConfigDirectory?: string;
  consoleVisibleAssigneeLogins?: string[];
  githubAppPrivateKeyPaths?: string[];
  disks?: DiskConfig[];
  errorReportingRepository?: string;
};

export type ConsoleTimeTrackingSelectionConfig = {
  endpointUrl: string;
  apiKey: string;
  unchangedPjcodes: string[];
};

export type LocalOnlyConfigKey =
  | 'defaultAgentName'
  | 'defaultLlmModelName'
  | 'preparationProcessCheckCommand'
  | 'allowedIssueAuthors'
  | 'autoAssignManagerAuthors'
  | 'workflowBlockerResolvedWebhookUrl'
  | 'errorReportingRepository'
  | 'codexHomeCandidates'
  | 'claudeCodeOauthTokenListJsonPath'
  | 'awLogDirectoryPath'
  | 'agentDefinitionsDirectoryPath'
  | 'consoleDataOutputDir'
  | 'consoleTimeTrackingSelection'
  | 'consoleWebPushEnabled'
  | 'consoleWebPushVapidPublicKey'
  | 'consoleWebPushVapidPrivateKey'
  | 'consoleWebPushVapidSubject'
  | 'workerHostsPath'
  | 'localHostName';

export type ProjectReadmeConfig = Omit<ConfigFile, LocalOnlyConfigKey>;

export type DiskConfig = {
  title: string;
  mountpoint: string;
};

const getStringValue = (
  obj: Record<string, unknown>,
  key: string,
): string | undefined => {
  const value = obj[key];
  return typeof value === 'string' ? value : undefined;
};

const getBooleanValue = (
  obj: Record<string, unknown>,
  key: string,
): boolean | undefined =>
  typeof obj[key] === 'boolean' ? obj[key] : undefined;

const getNumberValue = (
  obj: Record<string, unknown>,
  key: string,
): number | undefined => {
  const value = obj[key];
  return typeof value === 'number' ? value : undefined;
};

const getStringRecordValue = (
  obj: Record<string, unknown>,
  key: string,
): Record<string, string> | undefined => {
  const value = obj[key];
  if (!isRecord(value)) {
    return undefined;
  }
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== 'string') {
      return undefined;
    }
    result[k] = v;
  }
  return result;
};

const getStringArrayValue = (
  obj: Record<string, unknown>,
  key: string,
): string[] | undefined => {
  const value = obj[key];
  if (!Array.isArray(value)) {
    return undefined;
  }
  const strings: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      return undefined;
    }
    strings.push(item);
  }
  return strings;
};

const getPreviousConsoleAccessTokensValue = (
  obj: Record<string, unknown>,
):
  | Array<{ token: string | undefined; expiresAt: string | undefined }>
  | undefined => {
  if (
    !Object.prototype.hasOwnProperty.call(obj, 'previousConsoleAccessTokens')
  ) {
    return undefined;
  }
  const value = obj.previousConsoleAccessTokens;
  if (!Array.isArray(value)) {
    return [{ token: undefined, expiresAt: undefined }];
  }
  const entries: Array<{
    token: string | undefined;
    expiresAt: string | undefined;
  }> = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      entries.push({ token: undefined, expiresAt: undefined });
      continue;
    }
    const token = getStringValue(entry, 'token');
    const expiresAt = getStringValue(entry, 'expiresAt');
    entries.push({ token, expiresAt });
  }
  return entries;
};

const getConsoleTimeTrackingSelectionValue = (
  obj: Record<string, unknown>,
): ConsoleTimeTrackingSelectionConfig | undefined => {
  const value = obj.consoleTimeTrackingSelection;
  if (!isRecord(value)) {
    return undefined;
  }
  const endpointUrl = getStringValue(value, 'endpointUrl');
  const apiKey = getStringValue(value, 'apiKey');
  const unchangedPjcodes = getStringArrayValue(value, 'unchangedPjcodes');
  if (
    endpointUrl === undefined ||
    apiKey === undefined ||
    unchangedPjcodes === undefined
  ) {
    return undefined;
  }
  return { endpointUrl, apiKey, unchangedPjcodes };
};

const getStringArrayRecordValue = (
  obj: Record<string, unknown>,
  key: string,
): Record<string, string[]> | undefined => {
  const value = obj[key];
  if (!isRecord(value)) {
    return undefined;
  }
  const result: Record<string, string[]> = {};
  for (const entryKey of Object.keys(value)) {
    const strings = getStringArrayValue(value, entryKey);
    if (strings !== undefined) {
      result[entryKey] = strings;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const getDeveloperAgentNamesValue = (
  obj: Record<string, unknown>,
): string[] | undefined => {
  const arrayValue = getStringArrayValue(obj, 'developerAgentNames');
  if (arrayValue !== undefined) {
    return arrayValue;
  }
  const stringValue = getStringValue(obj, 'developerAgentName');
  if (stringValue !== undefined) {
    return [stringValue];
  }
  return undefined;
};

const getDisksValue = (
  obj: Record<string, unknown>,
  key: string,
): DiskConfig[] | undefined => {
  const value = obj[key];
  if (!Array.isArray(value)) {
    return undefined;
  }
  const disks: DiskConfig[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      return undefined;
    }
    const title = item['title'];
    const mountpoint = item['mountpoint'];
    if (typeof title !== 'string' || typeof mountpoint !== 'string') {
      return undefined;
    }
    disks.push({ title, mountpoint });
  }
  return disks;
};

const knownProjectReadmeConfigKeys = [
  'developerAgentName',
  'developerAgentNames',
  'defaultLlmAgentName',
  'maximumPreparingIssuesCount',
  'utilizationPercentageThreshold',
  'thresholdForAutoReject',
  'awLogStaleThresholdMinutes',
  'labelsAsLlmAgentName',
  'labelsNotRequiringPullRequest',
  'agentDesignationLabelsToKeep',
  'changeTargetPathAliases',
] as const;

const formatYamlErrorLocation = (error: YAMLError): string => {
  const start = error.linePos?.[0];
  return start === undefined
    ? ''
    : ` at line ${start.line}, column ${start.col}`;
};

export const loadConfigFile = (configFilePath: string): ConfigFile => {
  try {
    const content = fs.readFileSync(configFilePath, 'utf-8');
    const doc = YAML.parseDocument(content);
    for (const warning of doc.warnings) {
      process.stderr.write(
        `Config file warning: ${warning.code}${formatYamlErrorLocation(warning)}\n`,
      );
    }
    if (doc.errors.length > 0) {
      const [error] = doc.errors;
      throw new Error(`${error.code}${formatYamlErrorLocation(error)}`);
    }
    const parsed: unknown = doc.toJS();
    if (!isRecord(parsed)) {
      return {};
    }
    return {
      projectUrl: getStringValue(parsed, 'projectUrl'),
      manager: getStringValue(parsed, 'manager'),
      defaultAgentName: getStringValue(parsed, 'defaultAgentName'),
      developerAgentNames: getDeveloperAgentNamesValue(parsed),
      defaultLlmModelName: getStringValue(parsed, 'defaultLlmModelName'),
      defaultLlmEffortLevel: getStringValue(parsed, 'defaultLlmEffortLevel'),
      defaultLlmAutocompactMode: getStringValue(
        parsed,
        'defaultLlmAutocompactMode',
      ),
      defaultLlmAgentName: getStringValue(parsed, 'defaultLlmAgentName'),
      maximumPreparingIssuesCount: getNumberValue(
        parsed,
        'maximumPreparingIssuesCount',
      ),
      utilizationPercentageThreshold: getNumberValue(
        parsed,
        'utilizationPercentageThreshold',
      ),
      allowedIssueAuthors: getStringValue(parsed, 'allowedIssueAuthors'),
      autoAssignManagerAuthors: getStringValue(
        parsed,
        'autoAssignManagerAuthors',
      ),
      thresholdForAutoReject: getNumberValue(parsed, 'thresholdForAutoReject'),
      workflowBlockerResolvedWebhookUrl: getStringValue(
        parsed,
        'workflowBlockerResolvedWebhookUrl',
      ),
      projectName: getStringValue(parsed, 'projectName'),
      preparationProcessCheckCommand: getStringValue(
        parsed,
        'preparationProcessCheckCommand',
      ),
      codexHomeCandidates: getStringArrayValue(parsed, 'codexHomeCandidates'),
      claudeCodeOauthTokenListJsonPath: getStringValue(
        parsed,
        'claudeCodeOauthTokenListJsonPath',
      ),
      awLogDirectoryPath: getStringValue(parsed, 'awLogDirectoryPath'),
      agentDefinitionsDirectoryPath: getStringValue(
        parsed,
        'agentDefinitionsDirectoryPath',
      ),
      awLogStaleThresholdMinutes: getNumberValue(
        parsed,
        'awLogStaleThresholdMinutes',
      ),
      labelsAsLlmAgentName: getStringArrayValue(parsed, 'labelsAsLlmAgentName'),
      labelsNotRequiringPullRequest: getStringArrayValue(
        parsed,
        'labelsNotRequiringPullRequest',
      ),
      agentDesignationLabelsToKeep: getStringArrayValue(
        parsed,
        'agentDesignationLabelsToKeep',
      ),
      changeTargetPathAliases: getStringRecordValue(
        parsed,
        'changeTargetPathAliases',
      ),
      agents: getStringArrayValue(parsed, 'agents'),
      consoleDataOutputDir: getStringValue(parsed, 'consoleDataOutputDir'),
      workerHostsPath: getStringValue(parsed, 'workerHostsPath'),
      localHostName: getStringValue(parsed, 'localHostName'),
      consoleAccessToken: getStringValue(parsed, 'consoleAccessToken'),
      consoleWebPushEnabled: getBooleanValue(parsed, 'consoleWebPushEnabled'),
      consoleWebPushVapidPublicKey: getStringValue(
        parsed,
        'consoleWebPushVapidPublicKey',
      ),
      consoleWebPushVapidPrivateKey: getStringValue(
        parsed,
        'consoleWebPushVapidPrivateKey',
      ),
      consoleWebPushVapidSubject: getStringValue(
        parsed,
        'consoleWebPushVapidSubject',
      ),
      consoleTimeTrackingSelection:
        getConsoleTimeTrackingSelectionValue(parsed),
      previousConsoleAccessToken: getStringValue(
        parsed,
        'previousConsoleAccessToken',
      ),
      previousConsoleAccessTokenExpiresAt: getStringValue(
        parsed,
        'previousConsoleAccessTokenExpiresAt',
      ),
      previousConsoleAccessTokens: getPreviousConsoleAccessTokensValue(parsed),
      consoleProjects: getStringRecordValue(parsed, 'consoleProjects'),
      consoleGithubTokens: getStringRecordValue(parsed, 'consoleGithubTokens'),
      consoleGithubAppPrivateKeyPaths: getStringArrayRecordValue(
        parsed,
        'consoleGithubAppPrivateKeyPaths',
      ),
      consoleGithubTokenFileDir: getStringValue(
        parsed,
        'consoleGithubTokenFileDir',
      ),
      consoleProjectConfigDirectory: getStringValue(
        parsed,
        'consoleProjectConfigDirectory',
      ),
      consoleVisibleAssigneeLogins: getStringArrayValue(
        parsed,
        'consoleVisibleAssigneeLogins',
      ),
      githubAppPrivateKeyPaths: getStringArrayValue(
        parsed,
        'githubAppPrivateKeyPaths',
      ),
      disks: getDisksValue(parsed, 'disks'),
      errorReportingRepository: getStringValue(
        parsed,
        'errorReportingRepository',
      ),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `Failed to load configuration file "${configFilePath}": ${message}`,
    );
    process.exit(1);
  }
};

const createProjectReadmeConfigParseError = (
  error: unknown,
  projectUrl?: string,
): Error => {
  const message = error instanceof Error ? error.message : String(error);
  const projectUrlSuffix = projectUrl ? ` (project URL: ${projectUrl})` : '';
  return new Error(
    `Failed to parse YAML from project README config section${projectUrlSuffix}: ${message}`,
  );
};

export const parseProjectReadmeConfig = (
  readme: string,
  projectUrl?: string,
): ProjectReadmeConfig => {
  const detailsRegex =
    /<details>\s*<summary>config<\/summary>([\s\S]*?)<\/details>/i;
  const match = detailsRegex.exec(readme);
  if (!match) {
    return {};
  }
  const yamlContent = match[1].trim();
  if (!yamlContent) {
    return {};
  }
  try {
    const parsed: unknown = YAML.parse(yamlContent);
    if (!isRecord(parsed)) {
      return {};
    }
    const knownKeySet = new Set<string>(knownProjectReadmeConfigKeys);
    const projectUrlSuffix = projectUrl ? ` (project URL: ${projectUrl})` : '';
    for (const key of Object.keys(parsed)) {
      if (!knownKeySet.has(key)) {
        console.warn(
          `Unknown key "${key}" in project README config section${projectUrlSuffix}`,
        );
      }
    }
    return {
      developerAgentNames: getDeveloperAgentNamesValue(parsed),
      defaultLlmAgentName: getStringValue(parsed, 'defaultLlmAgentName'),
      maximumPreparingIssuesCount: getNumberValue(
        parsed,
        'maximumPreparingIssuesCount',
      ),
      utilizationPercentageThreshold: getNumberValue(
        parsed,
        'utilizationPercentageThreshold',
      ),
      thresholdForAutoReject: getNumberValue(parsed, 'thresholdForAutoReject'),
      awLogStaleThresholdMinutes: getNumberValue(
        parsed,
        'awLogStaleThresholdMinutes',
      ),
      labelsAsLlmAgentName: getStringArrayValue(parsed, 'labelsAsLlmAgentName'),
      labelsNotRequiringPullRequest: getStringArrayValue(
        parsed,
        'labelsNotRequiringPullRequest',
      ),
      agentDesignationLabelsToKeep: getStringArrayValue(
        parsed,
        'agentDesignationLabelsToKeep',
      ),
      changeTargetPathAliases: getStringRecordValue(
        parsed,
        'changeTargetPathAliases',
      ),
    };
  } catch (error) {
    throw createProjectReadmeConfigParseError(error, projectUrl);
  }
};

export const mergeConfigs = (
  configFile: ConfigFile,
  cliOverrides: ConfigFile,
  readmeOverrides: ProjectReadmeConfig,
): ConfigFile => ({
  projectUrl: cliOverrides.projectUrl ?? configFile.projectUrl,
  manager: cliOverrides.manager ?? configFile.manager,
  defaultAgentName:
    cliOverrides.defaultAgentName ?? configFile.defaultAgentName,
  developerAgentNames:
    readmeOverrides.developerAgentNames ??
    cliOverrides.developerAgentNames ??
    configFile.developerAgentNames,
  defaultLlmModelName:
    cliOverrides.defaultLlmModelName ?? configFile.defaultLlmModelName,
  defaultLlmAgentName:
    readmeOverrides.defaultLlmAgentName ??
    cliOverrides.defaultLlmAgentName ??
    configFile.defaultLlmAgentName,
  maximumPreparingIssuesCount:
    readmeOverrides.maximumPreparingIssuesCount ??
    cliOverrides.maximumPreparingIssuesCount ??
    configFile.maximumPreparingIssuesCount,
  utilizationPercentageThreshold:
    readmeOverrides.utilizationPercentageThreshold ??
    cliOverrides.utilizationPercentageThreshold ??
    configFile.utilizationPercentageThreshold,
  allowedIssueAuthors:
    cliOverrides.allowedIssueAuthors ?? configFile.allowedIssueAuthors,
  autoAssignManagerAuthors:
    cliOverrides.autoAssignManagerAuthors ??
    configFile.autoAssignManagerAuthors,
  thresholdForAutoReject:
    readmeOverrides.thresholdForAutoReject ??
    cliOverrides.thresholdForAutoReject ??
    configFile.thresholdForAutoReject,
  workflowBlockerResolvedWebhookUrl:
    cliOverrides.workflowBlockerResolvedWebhookUrl ??
    configFile.workflowBlockerResolvedWebhookUrl,
  projectName: configFile.projectName,
  preparationProcessCheckCommand:
    cliOverrides.preparationProcessCheckCommand ??
    configFile.preparationProcessCheckCommand,
  codexHomeCandidates:
    cliOverrides.codexHomeCandidates ?? configFile.codexHomeCandidates,
  claudeCodeOauthTokenListJsonPath:
    cliOverrides.claudeCodeOauthTokenListJsonPath ??
    configFile.claudeCodeOauthTokenListJsonPath,
  awLogDirectoryPath:
    cliOverrides.awLogDirectoryPath ?? configFile.awLogDirectoryPath,
  agentDefinitionsDirectoryPath:
    cliOverrides.agentDefinitionsDirectoryPath ??
    configFile.agentDefinitionsDirectoryPath,
  awLogStaleThresholdMinutes:
    readmeOverrides.awLogStaleThresholdMinutes ??
    cliOverrides.awLogStaleThresholdMinutes ??
    configFile.awLogStaleThresholdMinutes,
  labelsAsLlmAgentName:
    readmeOverrides.labelsAsLlmAgentName ??
    cliOverrides.labelsAsLlmAgentName ??
    configFile.labelsAsLlmAgentName,
  labelsNotRequiringPullRequest:
    readmeOverrides.labelsNotRequiringPullRequest ??
    cliOverrides.labelsNotRequiringPullRequest ??
    configFile.labelsNotRequiringPullRequest,
  agentDesignationLabelsToKeep:
    readmeOverrides.agentDesignationLabelsToKeep ??
    cliOverrides.agentDesignationLabelsToKeep ??
    configFile.agentDesignationLabelsToKeep,
  changeTargetPathAliases:
    readmeOverrides.changeTargetPathAliases ??
    cliOverrides.changeTargetPathAliases ??
    configFile.changeTargetPathAliases,
  agents: cliOverrides.agents ?? configFile.agents,
  consoleVisibleAssigneeLogins:
    cliOverrides.consoleVisibleAssigneeLogins ??
    configFile.consoleVisibleAssigneeLogins,
  consoleDataOutputDir:
    cliOverrides.consoleDataOutputDir ?? configFile.consoleDataOutputDir,
  workerHostsPath: cliOverrides.workerHostsPath ?? configFile.workerHostsPath,
  localHostName: cliOverrides.localHostName ?? configFile.localHostName,
  consoleAccessToken:
    cliOverrides.consoleAccessToken ?? configFile.consoleAccessToken,
  consoleWebPushEnabled:
    cliOverrides.consoleWebPushEnabled ?? configFile.consoleWebPushEnabled,
  consoleWebPushVapidPublicKey:
    cliOverrides.consoleWebPushVapidPublicKey ??
    configFile.consoleWebPushVapidPublicKey,
  consoleWebPushVapidPrivateKey:
    cliOverrides.consoleWebPushVapidPrivateKey ??
    configFile.consoleWebPushVapidPrivateKey,
  consoleWebPushVapidSubject:
    cliOverrides.consoleWebPushVapidSubject ??
    configFile.consoleWebPushVapidSubject,
  consoleTimeTrackingSelection:
    cliOverrides.consoleTimeTrackingSelection ??
    configFile.consoleTimeTrackingSelection,
  consoleProjects: cliOverrides.consoleProjects ?? configFile.consoleProjects,
  consoleGithubTokens:
    cliOverrides.consoleGithubTokens ?? configFile.consoleGithubTokens,
  consoleGithubTokenFileDir:
    cliOverrides.consoleGithubTokenFileDir ??
    configFile.consoleGithubTokenFileDir,
  consoleProjectConfigDirectory:
    cliOverrides.consoleProjectConfigDirectory ??
    configFile.consoleProjectConfigDirectory,
  githubAppPrivateKeyPaths:
    cliOverrides.githubAppPrivateKeyPaths ??
    configFile.githubAppPrivateKeyPaths,
  disks: cliOverrides.disks ?? configFile.disks,
  errorReportingRepository:
    cliOverrides.errorReportingRepository ??
    configFile.errorReportingRepository,
});

type GraphqlProjectV2ReadmeResponse = {
  data?: {
    organization?: { projectV2?: { readme?: string | null } | null } | null;
    user?: { projectV2?: { readme?: string | null } | null } | null;
  } | null;
  errors?: unknown;
};

const isGraphqlProjectV2ReadmeResponse = (
  value: unknown,
): value is GraphqlProjectV2ReadmeResponse => {
  if (!isRecord(value)) return false;
  const data = value['data'];
  return data === undefined || data === null || isRecord(data);
};

const describeGraphqlErrors = (errors: unknown): string => {
  if (!Array.isArray(errors)) return '';
  const descriptions: string[] = [];
  for (const error of errors) {
    if (!isRecord(error)) continue;
    const type: unknown = error['type'];
    const message: unknown = error['message'];
    const description = [type, message]
      .filter(
        (part): part is string => typeof part === 'string' && part.length > 0,
      )
      .join(': ');
    if (description.length > 0) descriptions.push(description);
  }
  return descriptions.length > 0 ? `: ${descriptions.join('; ')}` : '';
};

const isExpectedProjectReadmeError = (value: unknown): boolean => {
  if (!isRecord(value) || value['type'] !== 'NOT_FOUND') return false;
  const path = value['path'];
  return (
    Array.isArray(path) &&
    path.length === 1 &&
    (path[0] === 'organization' || path[0] === 'user')
  );
};

const graphqlUnexpectedProjectReadmeErrorsOf = (errors: unknown): unknown[] =>
  Array.isArray(errors)
    ? errors.filter((error: unknown) => !isExpectedProjectReadmeError(error))
    : [];

const FAILED_RESPONSE_BODY_MAX_LENGTH = 200;

const parseJsonText = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const describeFailedResponseBody = async (
  response: Response,
): Promise<string> => {
  const body = await response.text().catch((): null => null);
  if (!body) return '';
  const parsedBody = parseJsonText(body);
  if (isRecord(parsedBody)) {
    const errorsDescription = describeGraphqlErrors(parsedBody['errors']);
    if (errorsDescription.length > 0) return errorsDescription;
  }
  return `: ${body.slice(0, FAILED_RESPONSE_BODY_MAX_LENGTH)}`;
};

const rateLimitResetAtOf = (response: Response): string | null => {
  const reset = response.headers.get('x-ratelimit-reset');
  if (reset !== null && /^\d+$/.test(reset)) {
    return new Date(Number.parseInt(reset, 10) * 1000).toISOString();
  }
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter !== null && /^\d+$/.test(retryAfter)) {
    return new Date(
      Date.now() + Number.parseInt(retryAfter, 10) * 1000,
    ).toISOString();
  }
  return null;
};

const throwIfProjectReadmeRateLimited = (
  response: Response,
  bodyText: string,
): void => {
  if (hasRateLimitSignals(response.status, response.headers, bodyText)) {
    throw new GitHubRateLimitError(
      `GraphQL request failed: HTTP ${response.status}${bodyText ? `: ${bodyText.slice(0, FAILED_RESPONSE_BODY_MAX_LENGTH)}` : ''}`,
      rateLimitResetAtOf(response),
    );
  }
};

export const fetchProjectReadme = async (
  projectUrl: string,
  token: string,
): Promise<string | null> => {
  const urlParts = projectUrl.split('/');
  const projectNumber = parseInt(urlParts[urlParts.length - 1], 10);
  const owner = urlParts[urlParts.length - 3];

  const query = `
    query ProjectReadme($owner: String!, $number: Int!) {
      organization(login: $owner) {
        projectV2(number: $number) {
          readme
        }
      }
      user(login: $owner) {
        projectV2(number: $number) {
          readme
        }
      }
    }
  `;

  const response = await fetchGithubGraphql({
    ghToken: token,
    query,
    variables: { owner, number: projectNumber },
  });

  if (!response.ok) {
    const bodyText = await response
      .clone()
      .text()
      .catch(() => '');
    throwIfProjectReadmeRateLimited(response, bodyText);
    const bodyDescription = await describeFailedResponseBody(response);
    throw new Error(
      `GraphQL request failed: HTTP ${response.status}${bodyDescription}`,
    );
  }

  const responseData: unknown = await response.json();

  if (isRecord(responseData) && Array.isArray(responseData['errors'])) {
    const rateLimitErrors = responseData['errors'].filter(
      (error: unknown) => isRecord(error) && error['type'] === 'RATE_LIMITED',
    );
    if (rateLimitErrors.length > 0) {
      throw new GitHubRateLimitError(
        `GitHub GraphQL response has errors for the project README${describeGraphqlErrors(rateLimitErrors)}`,
      );
    }
  }

  if (!isGraphqlProjectV2ReadmeResponse(responseData)) {
    throw new Error('GitHub GraphQL response has an unexpected shape');
  }

  const errorsDescription = describeGraphqlErrors(responseData.errors);
  const data = responseData.data;
  if (!data) {
    throw new Error(
      `GitHub GraphQL response has no data for the project README${errorsDescription}`,
    );
  }

  const organizationProject = data.organization?.projectV2;
  const userProject = data.user?.projectV2;
  if (!organizationProject && !userProject) {
    throw new Error(
      `GitHub GraphQL response did not resolve the project README${errorsDescription}`,
    );
  }

  const organizationReadme = organizationProject?.readme;
  const userReadme = userProject?.readme;
  if (typeof organizationReadme === 'string') {
    return organizationReadme;
  }
  if (typeof userReadme === 'string') {
    return userReadme;
  }
  if (organizationReadme !== null && userReadme !== null) {
    throw new Error(
      `GitHub GraphQL response has an invalid README for the project${errorsDescription}`,
    );
  }
  const unexpectedErrors = graphqlUnexpectedProjectReadmeErrorsOf(
    responseData.errors,
  );
  if (unexpectedErrors.length > 0) {
    throw new Error(
      `GitHub GraphQL response has errors for the project README${describeGraphqlErrors(unexpectedErrors)}`,
    );
  }
  return null;
};

const CONFIG_DETAILS_REGEX =
  /(<details>\s*<summary>config<\/summary>)([\s\S]*?)(<\/details>)/i;

export const setProjectReadmeMaxPreparingIssuesCount = (
  readme: string,
  count: number,
): string => {
  const match = CONFIG_DETAILS_REGEX.exec(readme);
  if (!match) {
    const block = `\n<details>\n<summary>config</summary>\nmaximumPreparingIssuesCount: ${count}\n</details>\n`;
    return readme + block;
  }
  const openTag = match[1];
  const yamlContent = match[2].trim();
  const closeTag = match[3];
  let parsed: Record<string, unknown> = {};
  if (yamlContent.length > 0) {
    try {
      const result: unknown = YAML.parse(yamlContent);
      if (isRecord(result)) {
        parsed = result;
      }
    } catch (error) {
      throw createProjectReadmeConfigParseError(error);
    }
  }
  parsed['maximumPreparingIssuesCount'] = count;
  const newYaml = YAML.stringify(parsed).trimEnd();
  return readme.replace(
    CONFIG_DETAILS_REGEX,
    `${openTag}\n${newYaml}\n${closeTag}`,
  );
};

export const updateProjectV2Readme = async (
  projectId: string,
  readme: string,
  token: string,
): Promise<void> => {
  const mutation = `
    mutation UpdateProjectV2Readme($projectId: ID!, $readme: String!) {
      updateProjectV2(input: { projectId: $projectId, readme: $readme }) {
        projectV2 {
          id
        }
      }
    }
  `;
  const response = await fetchGithubGraphql({
    ghToken: token,
    query: mutation,
    variables: { projectId, readme },
  });
  if (!response.ok) {
    const bodyText = await response
      .clone()
      .text()
      .catch(() => '');
    throwIfProjectReadmeRateLimited(response, bodyText);
    throw new Error(`Failed to update project README: HTTP ${response.status}`);
  }
  const data: unknown = await response.json();
  if (isRecord(data)) {
    const errorsValue = data['errors'];
    if (Array.isArray(errorsValue) && errorsValue.length > 0) {
      const rateLimitErrors = errorsValue.filter(
        (error: unknown) => isRecord(error) && error['type'] === 'RATE_LIMITED',
      );
      if (rateLimitErrors.length > 0) {
        throw new GitHubRateLimitError(
          `Failed to update project README${describeGraphqlErrors(rateLimitErrors)}`,
        );
      }
      const firstError: unknown = errorsValue[0];
      const message =
        isRecord(firstError) && typeof firstError['message'] === 'string'
          ? firstError['message']
          : 'unknown GraphQL error';
      throw new Error(`Failed to update project README: ${message}`);
    }
  }
};

export const PROJECT_README_CACHE_TTL_MS = 10 * 60 * 1000;

type ProjectReadmeDiskCache = {
  fetchedAtMs: number;
  readme: string | null;
};

export const isProjectReadmeDiskCache = (
  value: unknown,
): value is ProjectReadmeDiskCache => {
  if (!isRecord(value)) return false;
  return (
    'fetchedAtMs' in value &&
    typeof value['fetchedAtMs'] === 'number' &&
    'readme' in value &&
    (typeof value['readme'] === 'string' || value['readme'] === null)
  );
};

type ReadmeCacheRepository = {
  getSingle: (key: string) => Promise<unknown>;
  setSingle: <T>(key: string, value: T) => Promise<void>;
};

const projectReadmeInMemoryCache = new Map<
  string,
  { fetchedAtMs: number; readme: string | null }
>();

export const resetProjectReadmeInMemoryCacheForTesting = (): void => {
  projectReadmeInMemoryCache.clear();
};

export const projectReadmeDiskCacheKey = (projectUrl: string): string => {
  const urlParts = projectUrl.split('/');
  const projectNumber = urlParts[urlParts.length - 1];
  const owner = urlParts[urlParts.length - 3];
  return `projectReadme/v3/${owner}/${projectNumber}`;
};

export const fetchProjectReadmeWithCache = async (
  projectUrl: string,
  token: string,
  cacheRepository: ReadmeCacheRepository,
  nowMs: number = Date.now(),
): Promise<string | null> => {
  const inMemoryCached = projectReadmeInMemoryCache.get(projectUrl);
  if (
    inMemoryCached !== undefined &&
    nowMs - inMemoryCached.fetchedAtMs < PROJECT_README_CACHE_TTL_MS
  ) {
    return inMemoryCached.readme;
  }

  const diskCacheKey = projectReadmeDiskCacheKey(projectUrl);
  const diskCacheRaw = await cacheRepository.getSingle(diskCacheKey);
  if (isProjectReadmeDiskCache(diskCacheRaw)) {
    if (nowMs - diskCacheRaw.fetchedAtMs < PROJECT_README_CACHE_TTL_MS) {
      projectReadmeInMemoryCache.set(projectUrl, {
        fetchedAtMs: diskCacheRaw.fetchedAtMs,
        readme: diskCacheRaw.readme,
      });
      return diskCacheRaw.readme;
    }
  }

  const readme = await fetchProjectReadme(projectUrl, token);
  const cacheEntry = { fetchedAtMs: nowMs, readme };

  try {
    await cacheRepository.setSingle(diskCacheKey, cacheEntry);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Failed to write project README disk cache: ${message}`);
  }

  projectReadmeInMemoryCache.set(projectUrl, cacheEntry);

  return readme;
};
