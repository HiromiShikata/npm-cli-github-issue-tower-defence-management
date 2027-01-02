import type { ConsoleComment } from '../logic/types';
import { parseComments } from './consoleApi';

type ConsoleItemDetailMemory = {
  body?: string;
  comments?: ConsoleComment[];
};

const detailMemory = new Map<string, ConsoleItemDetailMemory>();
const detailMemoryAsOf = new Map<string, number | null>();
const DETAIL_MEMORY_MAX_ENTRIES = 200;

const storeDetailMemory = (
  itemUrl: string,
  value: ConsoleItemDetailMemory,
  asOf?: number,
): void => {
  if (detailMemory.has(itemUrl)) {
    const currentAsOf = detailMemoryAsOf.get(itemUrl) ?? null;
    if (
      (asOf === undefined && currentAsOf !== null) ||
      (asOf !== undefined && currentAsOf !== null && asOf <= currentAsOf)
    )
      return;
  }
  detailMemory.delete(itemUrl);
  detailMemory.set(itemUrl, value);
  detailMemoryAsOf.set(itemUrl, asOf ?? null);
  while (detailMemory.size > DETAIL_MEMORY_MAX_ENTRIES) {
    const oldestUrl = detailMemory.keys().next().value;
    if (oldestUrl === undefined) return;
    detailMemory.delete(oldestUrl);
    detailMemoryAsOf.delete(oldestUrl);
  }
};

export const seedConsoleItemDetailMemory = (
  itemUrl: string,
  body: string,
  comments: ConsoleComment[],
  asOf?: number,
): void => {
  storeDetailMemory(itemUrl, { body, comments }, asOf);
};

export const seedConsoleItemDetailBodyMemory = (
  itemUrl: string,
  body: string,
  asOf?: number,
): void => {
  storeDetailMemory(itemUrl, { ...detailMemory.get(itemUrl), body }, asOf);
};

export const seedConsoleItemDetailCommentsMemory = (
  itemUrl: string,
  comments: ConsoleComment[],
  asOf?: number,
): void => {
  storeDetailMemory(itemUrl, { ...detailMemory.get(itemUrl), comments }, asOf);
};

const consoleStoredPayloadKey = (endpointPath: string, url: string): string =>
  `${endpointPath}?url=${encodeURIComponent(url)}`;

export const updateConsoleItemDetailMemoryFromStoredDetail = (
  itemUrl: string,
  detail: object,
): void => {
  const record = detail as {
    sourceUpdatedAt?: unknown;
    payloads?: unknown;
  };
  const asOf =
    typeof record.sourceUpdatedAt === 'string'
      ? Date.parse(record.sourceUpdatedAt)
      : Number.NaN;
  const payloads = record.payloads;
  if (
    !Number.isFinite(asOf) ||
    payloads === null ||
    typeof payloads !== 'object'
  )
    return;
  const bodyPayload = (payloads as Record<string, unknown>)[
    consoleStoredPayloadKey('/api/itembody', itemUrl)
  ];
  const commentsPayload = (payloads as Record<string, unknown>)[
    consoleStoredPayloadKey('/api/comments', itemUrl)
  ];
  const current = detailMemory.get(itemUrl);
  const body =
    bodyPayload !== null && typeof bodyPayload === 'object'
      ? (bodyPayload as { body?: unknown }).body
      : undefined;
  const comments =
    commentsPayload === undefined ? undefined : parseComments(commentsPayload);
  if (typeof body !== 'string' && comments === undefined) return;
  storeDetailMemory(
    itemUrl,
    {
      ...current,
      ...(typeof body === 'string' ? { body } : {}),
      ...(comments === undefined ? {} : { comments }),
    },
    asOf,
  );
};

export const readConsoleItemDetailMemory = (
  itemUrl: string,
): ConsoleItemDetailMemory | undefined => {
  const memory = detailMemory.get(itemUrl);
  if (memory !== undefined) {
    detailMemory.delete(itemUrl);
    detailMemory.set(itemUrl, memory);
  }
  return memory;
};

export const getConsoleItemDetailMemoryAsOf = (
  itemUrl: string,
): number | undefined => {
  const asOf = detailMemoryAsOf.get(itemUrl);
  return asOf === null ? undefined : asOf;
};

type ConsoleDetailWriteListener = (
  pjcode: string,
  projectItemIds: string[],
) => void;

const detailWriteListeners = new Set<ConsoleDetailWriteListener>();

/** Calls the listener after each committed write of device detail copies. Returns the unsubscribe function. */
export const subscribeToConsoleDetailWrites = (
  listener: ConsoleDetailWriteListener,
): (() => void) => {
  detailWriteListeners.add(listener);
  return () => {
    detailWriteListeners.delete(listener);
  };
};

export const notifyConsoleDetailWrites = (
  pjcode: string,
  projectItemIds: string[],
): void => {
  for (const listener of detailWriteListeners) listener(pjcode, projectItemIds);
};
