import fs from 'fs';
import path from 'path';
import YAML from 'yaml';
import { loadConfigFile } from '../cli/projectConfig';
import { isRecord } from './consoleTabNames';

// The project settings that writeConsoleLists needs. Both the scheduled
// handler and the console story operations derive them here, from the same
// per-project config file, so the two writers cannot disagree.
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
): string => path.join(consoleProjectConfigDirectory, `${pjcode}.config.yaml`);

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
