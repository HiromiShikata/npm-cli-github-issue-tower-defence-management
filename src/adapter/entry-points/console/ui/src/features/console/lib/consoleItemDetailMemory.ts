import type { ConsoleComment } from '../logic/types';

type ConsoleItemDetailMemory = {
  body?: string;
  comments?: ConsoleComment[];
};

const detailMemory = new Map<string, ConsoleItemDetailMemory>();
const DETAIL_MEMORY_STORAGE_PREFIX = 'console-item-detail-memory-v1:';

export const seedConsoleItemDetailMemory = (
  itemUrl: string,
  body: string,
  comments: ConsoleComment[],
): void => {
  const value = { body, comments };
  detailMemory.set(itemUrl, value);
  try {
    localStorage.setItem(
      `${DETAIL_MEMORY_STORAGE_PREFIX}${itemUrl}`,
      JSON.stringify(value),
    );
  } catch {
    return;
  }
};

export const seedConsoleItemDetailBodyMemory = (
  itemUrl: string,
  body: string,
): void => {
  detailMemory.set(itemUrl, { ...detailMemory.get(itemUrl), body });
};

export const readConsoleItemDetailMemory = (
  itemUrl: string,
): ConsoleItemDetailMemory | undefined => {
  const memory = detailMemory.get(itemUrl);
  if (memory !== undefined) return memory;
  try {
    const raw = localStorage.getItem(
      `${DETAIL_MEMORY_STORAGE_PREFIX}${itemUrl}`,
    );
    if (raw === null) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const value = parsed as ConsoleItemDetailMemory;
    detailMemory.set(itemUrl, value);
    return value;
  } catch {
    return undefined;
  }
};
