import { createHash } from 'node:crypto';
import { isConsoleOwnerActedOnTab } from '../../../../domain/usecases/ConsoleAutomaticProjectNavigationDecideUseCase';

export type ConsoleWebPushFingerprintReader = {
  readLists: (
    dataDirectory: string,
    projectCode: string,
    since: number | null,
  ) => { kind: string; body?: unknown };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const sortKeysDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (isRecord(value))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeysDeep(value[key])]),
    );
  return value;
};

const ownerActedTabsOf = (result: {
  kind: string;
  body?: unknown;
}): Array<[string, unknown]> => {
  if (result.kind !== 'ok' || !isRecord(result.body)) return [];
  const tabs = result.body.tabs;
  if (!isRecord(tabs)) return [];
  return Object.keys(tabs)
    .filter(isConsoleOwnerActedOnTab)
    .sort()
    .map((tabName): [string, unknown] => [tabName, tabs[tabName]]);
};

export const readConsoleWebPushOwnerActedFingerprint = (input: {
  reader: ConsoleWebPushFingerprintReader;
  dataDirectory: string;
  projectCodes: readonly string[];
}): string => {
  const hash = createHash('sha256');
  for (const projectCode of input.projectCodes) {
    const ownerActedTabs = ownerActedTabsOf(
      input.reader.readLists(input.dataDirectory, projectCode, null),
    );
    hash.update(JSON.stringify(sortKeysDeep({ projectCode, ownerActedTabs })));
    hash.update('\n');
  }
  return hash.digest('hex');
};
