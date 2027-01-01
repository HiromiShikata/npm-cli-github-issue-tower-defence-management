import { setImmediate } from 'node:timers';
import type { CachedProjectIssues } from './ProjectIssuesCacheRepository';

type ToJsonValue = { toJSON: () => unknown };

type StoredValue =
  | null
  | boolean
  | number
  | string
  | StoredValue[]
  | {
      [key: string]: StoredValue;
    };

const CONVERSION_CHUNK_ISSUES = 50;

const isToJsonValue = (value: object): value is ToJsonValue =>
  'toJSON' in value && typeof value.toJSON === 'function';

const convertValue = (
  value: unknown,
  inArray: boolean,
): StoredValue | undefined => {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (
    typeof value === 'undefined' ||
    typeof value === 'function' ||
    typeof value === 'symbol'
  )
    return inArray ? null : undefined;
  if (typeof value === 'bigint')
    throw new TypeError('Cannot serialize a bigint');
  if (typeof value !== 'object') return undefined;

  if (isToJsonValue(value)) return convertValue(value.toJSON(), inArray);
  if (Array.isArray(value)) {
    const result: StoredValue[] = [];
    for (const item of value) result.push(convertValue(item, true) ?? null);
    return result;
  }
  const result: { [key: string]: StoredValue } = {};
  for (const [key, entry] of Object.entries(value)) {
    const converted = convertValue(entry, false);
    if (converted !== undefined) result[key] = converted;
  }
  return result;
};

export const convertCachedProjectIssuesToStoredValue = async (
  cached: CachedProjectIssues,
  takenInPendingFileNames: string[] | undefined,
  storedValues: Record<string, unknown>,
): Promise<object> => {
  const metadata: { [key: string]: StoredValue } = {};
  for (const [key, value] of Object.entries(cached)) {
    if (key === 'issues') continue;
    const storedValue = key in storedValues ? storedValues[key] : value;
    const converted = convertValue(storedValue, false);
    if (converted !== undefined) metadata[key] = converted;
  }
  if (takenInPendingFileNames !== undefined)
    metadata.takenInPendingFileNames = takenInPendingFileNames;
  const issues: StoredValue[] = [];
  for (
    let offset = 0;
    offset < cached.issues.length;
    offset += CONVERSION_CHUNK_ISSUES
  ) {
    for (const issue of cached.issues.slice(
      offset,
      offset + CONVERSION_CHUNK_ISSUES,
    ))
      issues.push(convertValue(issue, false) ?? {});
    if (offset + CONVERSION_CHUNK_ISSUES < cached.issues.length)
      await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return { ...metadata, issues };
};
