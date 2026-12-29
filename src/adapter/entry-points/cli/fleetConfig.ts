import * as fs from 'fs';
import YAML from 'yaml';
import {
  DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS,
  type LiveSessionOauthTokenSelectionSettings,
} from '../../../domain/usecases/LiveSessionOauthTokenSelectUseCase';
import { NORMAL_CONCURRENT_LIMIT } from '../../../domain/usecases/StartPreparationUseCase';
import { DEFAULT_MAX_CONCURRENT_WORKERS } from './scheduleMaxConcurrentWorkers';
export { DEFAULT_MAX_CONCURRENT_WORKERS } from './scheduleMaxConcurrentWorkers';

export type WorkflowIssueReporterSettings = {
  owner: string;
  repo: string;
  projectUrl?: string | null;
};

export const FLEET_CONFIG_FILE_PATH_ENVIRONMENT_VARIABLE = 'TDPM_FLEET_CONFIG';

export const LIVE_SESSION_OAUTH_TOKEN_SELECTION_SECTION_KEY =
  'liveSessionOauthTokenSelection';
export const PREPARATION_WORKER_SECTION_KEY = 'preparationWorker';
export const START_PREPARATION_SECTION_KEY = 'startPreparation';
export const WORKFLOW_IMPROVEMENT_ISSUE_URL_KEY = 'workflowImprovementIssueUrl';
export const WORKFLOW_ISSUE_REPORTER_SECTION_KEY = 'workflowIssueReporter';
export const SILENT_NOTIFICATION_ENABLED_KEY = 'silentNotificationEnabled';

export const DEFAULT_FLEET_MAXIMUM_PREPARING_ISSUES_COUNT = 80;

export const DEFAULT_GRAPHQL_RATE_LIMIT_FLOOR = 500;

export type PreparationWorkerSettings = {
  normalConcurrentLimit: number;
  maxConcurrentWorkers: number;
  graphqlRateLimitFloor: number;
};

export const DEFAULT_PREPARATION_WORKER_SETTINGS: PreparationWorkerSettings = {
  normalConcurrentLimit: NORMAL_CONCURRENT_LIMIT,
  maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
  graphqlRateLimitFloor: DEFAULT_GRAPHQL_RATE_LIMIT_FLOOR,
};

export type StartPreparationFleetSettings = {
  maximumPreparingIssuesCount: number;
  llmModelNameByAgentName?: Record<string, string> | null;
};

export const DEFAULT_START_PREPARATION_FLEET_SETTINGS: StartPreparationFleetSettings =
  {
    maximumPreparingIssuesCount: DEFAULT_FLEET_MAXIMUM_PREPARING_ISSUES_COUNT,
    llmModelNameByAgentName: null,
  };

export const resolveFleetConfigFilePath = (
  cliValue: string | null,
): string | null => {
  if (cliValue !== null && cliValue !== '') {
    return cliValue;
  }
  const fromEnvironment =
    process.env[FLEET_CONFIG_FILE_PATH_ENVIRONMENT_VARIABLE];
  if (fromEnvironment !== undefined && fromEnvironment !== '') {
    return fromEnvironment;
  }
  return null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseFleetConfigTopLevel = (
  fleetConfigFilePath: string,
): Record<string, unknown> | null => {
  const parsed: unknown = YAML.parse(
    fs.readFileSync(fleetConfigFilePath, 'utf8'),
  );
  if (parsed === null || parsed === undefined) {
    return null;
  }
  if (!isRecord(parsed)) {
    throw new Error(
      `${fleetConfigFilePath} does not hold a mapping at its top level.`,
    );
  }
  return parsed;
};

const readFleetConfigSection = (
  fleetConfigFilePath: string,
  sectionKey: string,
): Record<string, unknown> | null => {
  const top = parseFleetConfigTopLevel(fleetConfigFilePath);
  if (top === null) {
    return null;
  }
  const section = top[sectionKey];
  if (section === undefined || section === null) {
    return null;
  }
  if (!isRecord(section)) {
    throw new Error(
      `${sectionKey} in ${fleetConfigFilePath} must be a mapping.`,
    );
  }
  return section;
};

const readBoundedNumber = (
  section: Record<string, unknown>,
  sectionKey: string,
  key: string,
  fleetConfigFilePath: string,
  fallback: number,
  isAccepted: (value: number) => boolean,
  requirement: string,
): number => {
  const value = section[key];
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(
      `${sectionKey}.${key} in ${fleetConfigFilePath} must be a number ${requirement}.`,
    );
  }
  if (!isAccepted(value)) {
    throw new Error(
      `${sectionKey}.${key} in ${fleetConfigFilePath} must be a number ${requirement}, but it is ${value}.`,
    );
  }
  return value;
};

export const loadLiveSessionOauthTokenSelectionSettings = (
  fleetConfigFilePath: string | null,
): LiveSessionOauthTokenSelectionSettings => {
  if (fleetConfigFilePath === null) {
    return DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS;
  }
  const section = readFleetConfigSection(
    fleetConfigFilePath,
    LIVE_SESSION_OAUTH_TOKEN_SELECTION_SECTION_KEY,
  );
  if (section === null) {
    return DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS;
  }
  return {
    maxConcurrentSessionCount: readBoundedNumber(
      section,
      LIVE_SESSION_OAUTH_TOKEN_SELECTION_SECTION_KEY,
      'maxConcurrentSessionCount',
      fleetConfigFilePath,
      DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS.maxConcurrentSessionCount,
      (value) => Number.isInteger(value) && value >= 1,
      'integer of at least 1',
    ),
    fullSpeedFiveHourFreeRatio: readBoundedNumber(
      section,
      LIVE_SESSION_OAUTH_TOKEN_SELECTION_SECTION_KEY,
      'fullSpeedFiveHourFreeRatio',
      fleetConfigFilePath,
      DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS.fullSpeedFiveHourFreeRatio,
      (value) => value > 0 && value <= 1,
      'above 0 and at most 1',
    ),
    minFiveHourFreeRatio: readBoundedNumber(
      section,
      LIVE_SESSION_OAUTH_TOKEN_SELECTION_SECTION_KEY,
      'minFiveHourFreeRatio',
      fleetConfigFilePath,
      DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS.minFiveHourFreeRatio,
      (value) => value > 0 && value <= 1,
      'above 0 and at most 1',
    ),
    minSevenDayFreeRatio: readBoundedNumber(
      section,
      LIVE_SESSION_OAUTH_TOKEN_SELECTION_SECTION_KEY,
      'minSevenDayFreeRatio',
      fleetConfigFilePath,
      DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS.minSevenDayFreeRatio,
      (value) => value > 0 && value <= 1,
      'above 0 and at most 1',
    ),
    fiveHourShareConsumedPerSessionHour: readBoundedNumber(
      section,
      LIVE_SESSION_OAUTH_TOKEN_SELECTION_SECTION_KEY,
      'fiveHourShareConsumedPerSessionHour',
      fleetConfigFilePath,
      DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS.fiveHourShareConsumedPerSessionHour,
      (value) => value > 0 && value <= 1,
      'above 0 and at most 1',
    ),
    sevenDayShareConsumedPerSessionHour: readBoundedNumber(
      section,
      LIVE_SESSION_OAUTH_TOKEN_SELECTION_SECTION_KEY,
      'sevenDayShareConsumedPerSessionHour',
      fleetConfigFilePath,
      DEFAULT_LIVE_SESSION_OAUTH_TOKEN_SELECTION_SETTINGS.sevenDayShareConsumedPerSessionHour,
      (value) => value > 0 && value <= 1,
      'above 0 and at most 1',
    ),
  };
};

export const loadPreparationWorkerSettings = (
  fleetConfigFilePath: string | null,
): PreparationWorkerSettings => {
  if (fleetConfigFilePath === null) {
    return DEFAULT_PREPARATION_WORKER_SETTINGS;
  }
  const section = readFleetConfigSection(
    fleetConfigFilePath,
    PREPARATION_WORKER_SECTION_KEY,
  );
  if (section === null) {
    return DEFAULT_PREPARATION_WORKER_SETTINGS;
  }
  return {
    normalConcurrentLimit: readBoundedNumber(
      section,
      PREPARATION_WORKER_SECTION_KEY,
      'normalConcurrentLimit',
      fleetConfigFilePath,
      DEFAULT_PREPARATION_WORKER_SETTINGS.normalConcurrentLimit,
      (value) => Number.isInteger(value) && value >= 1,
      'integer of at least 1',
    ),
    maxConcurrentWorkers: readBoundedNumber(
      section,
      PREPARATION_WORKER_SECTION_KEY,
      'maxConcurrentWorkers',
      fleetConfigFilePath,
      DEFAULT_PREPARATION_WORKER_SETTINGS.maxConcurrentWorkers,
      (value) => Number.isInteger(value) && value >= 1,
      'integer of at least 1',
    ),
    graphqlRateLimitFloor: readBoundedNumber(
      section,
      PREPARATION_WORKER_SECTION_KEY,
      'graphqlRateLimitFloor',
      fleetConfigFilePath,
      DEFAULT_PREPARATION_WORKER_SETTINGS.graphqlRateLimitFloor,
      (value) => Number.isInteger(value) && value >= 0,
      'non-negative integer',
    ),
  };
};

const LLM_MODEL_NAME_BY_AGENT_NAME_KEY = 'llmModelNameByAgentName';

const readLlmModelNameByAgentName = (
  section: Record<string, unknown>,
  fleetConfigFilePath: string,
): Record<string, string> | null => {
  const value = section[LLM_MODEL_NAME_BY_AGENT_NAME_KEY];
  if (value === undefined || value === null) {
    return null;
  }
  if (!isRecord(value)) {
    throw new Error(
      `${START_PREPARATION_SECTION_KEY}.${LLM_MODEL_NAME_BY_AGENT_NAME_KEY} in ${fleetConfigFilePath} must be a mapping.`,
    );
  }
  const entries: [string, string][] = [];
  for (const [agentName, modelName] of Object.entries(value)) {
    if (modelName === null) {
      continue;
    }
    if (typeof modelName !== 'string' || modelName === '') {
      throw new Error(
        `${START_PREPARATION_SECTION_KEY}.${LLM_MODEL_NAME_BY_AGENT_NAME_KEY}.${agentName} in ${fleetConfigFilePath} must be a non-empty string.`,
      );
    }
    entries.push([agentName, modelName]);
  }
  return Object.fromEntries(entries);
};

export const loadStartPreparationFleetSettings = (
  fleetConfigFilePath: string | null,
): StartPreparationFleetSettings => {
  if (fleetConfigFilePath === null) {
    return DEFAULT_START_PREPARATION_FLEET_SETTINGS;
  }
  const section = readFleetConfigSection(
    fleetConfigFilePath,
    START_PREPARATION_SECTION_KEY,
  );
  if (section === null) {
    return DEFAULT_START_PREPARATION_FLEET_SETTINGS;
  }
  return {
    maximumPreparingIssuesCount: readBoundedNumber(
      section,
      START_PREPARATION_SECTION_KEY,
      'maximumPreparingIssuesCount',
      fleetConfigFilePath,
      DEFAULT_START_PREPARATION_FLEET_SETTINGS.maximumPreparingIssuesCount,
      (value) => Number.isInteger(value) && value >= 1,
      'integer of at least 1',
    ),
    llmModelNameByAgentName: readLlmModelNameByAgentName(
      section,
      fleetConfigFilePath,
    ),
  };
};

export const WORKER_LAUNCH_SECTION_KEY = 'workerLaunch';
export const DISPATCH_REPEAT_INTERVAL_SECONDS_KEY =
  'dispatchRepeatIntervalSeconds';
export const DEFAULT_DISPATCH_REPEAT_INTERVAL_SECONDS = 60;

export const loadWorkerLaunchDispatchRepeatIntervalSeconds = (
  fleetConfigFilePath: string,
): number => {
  if (!fs.existsSync(fleetConfigFilePath)) {
    return DEFAULT_DISPATCH_REPEAT_INTERVAL_SECONDS;
  }
  const section = readFleetConfigSection(
    fleetConfigFilePath,
    WORKER_LAUNCH_SECTION_KEY,
  );
  if (section === null) {
    return DEFAULT_DISPATCH_REPEAT_INTERVAL_SECONDS;
  }
  return readBoundedNumber(
    section,
    WORKER_LAUNCH_SECTION_KEY,
    DISPATCH_REPEAT_INTERVAL_SECONDS_KEY,
    fleetConfigFilePath,
    DEFAULT_DISPATCH_REPEAT_INTERVAL_SECONDS,
    (value) => Number.isInteger(value) && value >= 1,
    'integer of at least 1',
  );
};

export const loadWorkflowIssueReporterSettings = (
  fleetConfigFilePath: string | null,
): WorkflowIssueReporterSettings | null => {
  if (fleetConfigFilePath === null) {
    return null;
  }
  const section = readFleetConfigSection(
    fleetConfigFilePath,
    WORKFLOW_ISSUE_REPORTER_SECTION_KEY,
  );
  if (section === null) {
    return null;
  }
  const owner = section['owner'];
  const repo = section['repo'];
  if (typeof owner !== 'string' || owner === '') {
    throw new Error(
      `${WORKFLOW_ISSUE_REPORTER_SECTION_KEY}.owner in ${fleetConfigFilePath} must be a non-empty string.`,
    );
  }
  if (typeof repo !== 'string' || repo === '') {
    throw new Error(
      `${WORKFLOW_ISSUE_REPORTER_SECTION_KEY}.repo in ${fleetConfigFilePath} must be a non-empty string.`,
    );
  }
  const projectUrl = section['projectUrl'];
  if (
    projectUrl !== undefined &&
    projectUrl !== null &&
    typeof projectUrl !== 'string'
  ) {
    throw new Error(
      `${WORKFLOW_ISSUE_REPORTER_SECTION_KEY}.projectUrl in ${fleetConfigFilePath} must be a string URL when set.`,
    );
  }
  return {
    owner,
    repo,
    projectUrl: typeof projectUrl === 'string' ? projectUrl : null,
  };
};

export const loadSilentNotificationEnabled = (
  fleetConfigFilePath: string | null,
): boolean | null => {
  if (fleetConfigFilePath === null) {
    return null;
  }
  const top = parseFleetConfigTopLevel(fleetConfigFilePath);
  if (top === null) {
    return null;
  }
  const value = top[SILENT_NOTIFICATION_ENABLED_KEY];
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'boolean') {
    throw new Error(
      `${SILENT_NOTIFICATION_ENABLED_KEY} in ${fleetConfigFilePath} must be a boolean.`,
    );
  }
  return value;
};

export const loadWorkflowImprovementIssueUrl = (
  fleetConfigFilePath: string | null,
): string | null => {
  if (fleetConfigFilePath === null) {
    return null;
  }
  const top = parseFleetConfigTopLevel(fleetConfigFilePath);
  if (top === null) {
    return null;
  }
  const value = top[WORKFLOW_IMPROVEMENT_ISSUE_URL_KEY];
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error(
      `${WORKFLOW_IMPROVEMENT_ISSUE_URL_KEY} in ${fleetConfigFilePath} must be a string URL.`,
    );
  }
  return value;
};

const extractGitHubProjectParam = (projectUrl: string): string | null => {
  const match =
    /^https:\/\/github\.com\/(?:orgs|users)\/([^/]+)\/projects\/(\d+)/.exec(
      projectUrl,
    );
  if (match === null) {
    return null;
  }
  return `${match[1]}/${match[2]}`;
};

export const loadFleetTaskCreateUrl = (
  fleetConfigFilePath: string | null,
): string | null => {
  const settings = loadWorkflowIssueReporterSettings(fleetConfigFilePath);
  if (settings === null) {
    return null;
  }
  const base = `https://github.com/${settings.owner}/${settings.repo}/issues/new`;
  const queryParts: string[] = [];
  if (settings.projectUrl != null) {
    const projectParam = extractGitHubProjectParam(settings.projectUrl);
    if (projectParam !== null) {
      queryParts.push(`projects=${projectParam}`);
    }
  }
  queryParts.push(`assignees=${settings.owner}`);
  return `${base}?${queryParts.join('&')}`;
};

export const ERROR_REPORTING_REPOSITORY_KEY = 'errorReportingRepository';

export const loadErrorReportingRepository = (
  fleetConfigFilePath: string | null,
): string | null => {
  if (fleetConfigFilePath === null) {
    return null;
  }
  const top = parseFleetConfigTopLevel(fleetConfigFilePath);
  if (top === null) {
    return null;
  }
  const value = top[ERROR_REPORTING_REPOSITORY_KEY];
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error(
      `${ERROR_REPORTING_REPOSITORY_KEY} in ${fleetConfigFilePath} must be a string.`,
    );
  }
  return value;
};

export { loadWorkerLaunchFleetConfig } from './workerLaunchHostWiring';
