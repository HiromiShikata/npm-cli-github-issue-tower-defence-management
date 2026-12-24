import fs from 'fs';
import path from 'path';
import YAML from 'yaml';
import { loadConfigFile } from '../cli/projectConfig';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export type ConsoleListsProjectSettings = {
  manager: string | null;
  workflowBlockerStoryName: string | null;
  consoleVisibleAssigneeLogins: string[] | null;
  urlOfStoryView: string | null;
  defaultTaskNameWithOwner: string | null;
};

export const consoleListsProjectConfigPath = (
  consoleProjectConfigDirectory: string,
  pjcode: string,
): string => {
  const candidates = [
    path.join(consoleProjectConfigDirectory, `${pjcode}.config.yaml`),
    path.join(consoleProjectConfigDirectory, `${pjcode}.config.yml`),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (found === undefined) {
    throw new Error(
      `no project config file for ${pjcode}; tried ${candidates.join(' and ')}`,
    );
  }
  return found;
};

const readOptionalStringKey = (
  raw: Record<string, unknown>,
  key: string,
  configFilePath: string,
): string | null => {
  const value = raw[key];
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error(
      `config key "${key}" must be a string in ${configFilePath}`,
    );
  }
  return value;
};

export const readConsoleListsProjectSettings = (
  configFilePath: string,
): ConsoleListsProjectSettings => {
  const typed = loadConfigFile(configFilePath);
  const parsed: unknown = YAML.parse(fs.readFileSync(configFilePath, 'utf-8'));
  if (!isRecord(parsed)) {
    throw new Error(`config file is not a mapping: ${configFilePath}`);
  }
  return {
    manager: typed.manager ?? null,
    workflowBlockerStoryName: readOptionalStringKey(
      parsed,
      'workflowBlockerStoryName',
      configFilePath,
    ),
    consoleVisibleAssigneeLogins: typed.consoleVisibleAssigneeLogins ?? null,
    urlOfStoryView: readOptionalStringKey(
      parsed,
      'urlOfStoryView',
      configFilePath,
    ),
    defaultTaskNameWithOwner: readOptionalStringKey(
      parsed,
      'defaultTaskNameWithOwner',
      configFilePath,
    ),
  };
};
