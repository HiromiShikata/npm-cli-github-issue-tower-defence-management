import fs from 'fs';
import path from 'path';
import YAML from 'yaml';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const readStringArray = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) return null;
  const strings: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    strings.push(item);
  }
  return strings;
};

export type ConsoleProjectSettings = {
  manager: string | null;
  workflowBlockerStoryName: string | null;
  consoleVisibleAssigneeLogins: string[] | null;
  defaultTaskNameWithOwner?: string;
};

export const consoleProjectConfigPath = (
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
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new Error(
      `config key "${key}" must be a string in ${configFilePath}`,
    );
  }
  return value;
};

export const readConsoleProjectSettings = (
  configFilePath: string,
): ConsoleProjectSettings => {
  const parsed: unknown = YAML.parse(fs.readFileSync(configFilePath, 'utf-8'));
  if (!isRecord(parsed)) {
    throw new Error(`config file is not a mapping: ${configFilePath}`);
  }
  const manager = parsed.manager;
  const visibleAssigneeLogins = parsed.consoleVisibleAssigneeLogins;
  const defaultTaskNameWithOwner = readOptionalStringKey(
    parsed,
    'defaultTaskNameWithOwner',
    configFilePath,
  );
  return {
    manager: typeof manager === 'string' ? manager : null,
    workflowBlockerStoryName: readOptionalStringKey(
      parsed,
      'workflowBlockerStoryName',
      configFilePath,
    ),
    consoleVisibleAssigneeLogins: readStringArray(visibleAssigneeLogins),
    ...(defaultTaskNameWithOwner === null ? {} : { defaultTaskNameWithOwner }),
  };
};
