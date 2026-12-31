import { createHash } from 'node:crypto';
import { isConsoleOwnerActedOnTab } from '../../../../domain/usecases/ConsoleAutomaticProjectNavigationDecideUseCase';

export type ConsoleWebPushFingerprintReader = {
  readLists: (
    dataDirectory: string,
    projectCode: string,
    since: number | null,
  ) => { kind: string; body?: unknown };
};

export type ConsoleWebPushFingerprints = {
  ownerActed: string;
  other: string;
};

const IGNORED_KEYS: ReadonlySet<string> = new Set(['generatedAt', 'createdAt']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const canonicalJson = (value: unknown): string =>
  JSON.stringify(canonicalize(value));

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isRecord(value))
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => !IGNORED_KEYS.has(key))
        .sort()
        .map((key) => [key, canonicalize(value[key])]),
    );
  return value;
};

const tabsOf = (result: {
  kind: string;
  body?: unknown;
}): Array<[string, unknown]> => {
  if (result.kind !== 'ok' || !isRecord(result.body)) return [];
  const tabs = result.body.tabs;
  if (!isRecord(tabs)) return [];
  return Object.keys(tabs)
    .sort()
    .map((tabName): [string, unknown] => [tabName, tabs[tabName]]);
};

export const readConsoleWebPushFingerprints = (input: {
  reader: ConsoleWebPushFingerprintReader;
  dataDirectory: string;
  projectCodes: readonly string[];
}): ConsoleWebPushFingerprints => {
  const ownerActedHash = createHash('sha256');
  const otherHash = createHash('sha256');
  for (const projectCode of input.projectCodes) {
    for (const [tabName, tab] of tabsOf(
      input.reader.readLists(input.dataDirectory, projectCode, null),
    )) {
      const hash = isConsoleOwnerActedOnTab(tabName)
        ? ownerActedHash
        : otherHash;
      hash.update(canonicalJson({ projectCode, tabName, tab }));
      hash.update('\n');
    }
  }
  return {
    ownerActed: ownerActedHash.digest('hex'),
    other: otherHash.digest('hex'),
  };
};
