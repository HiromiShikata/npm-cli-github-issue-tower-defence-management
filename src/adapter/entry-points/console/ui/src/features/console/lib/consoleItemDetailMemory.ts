import type { ConsoleComment } from '../logic/types';

type ConsoleItemDetailMemory = {
  body?: string;
  comments?: ConsoleComment[];
};

const detailMemory = new Map<string, ConsoleItemDetailMemory>();
const DETAIL_MEMORY_MAX_ENTRIES = 200;

const storeDetailMemory = (
  itemUrl: string,
  value: ConsoleItemDetailMemory,
): void => {
  detailMemory.delete(itemUrl);
  detailMemory.set(itemUrl, value);
  while (detailMemory.size > DETAIL_MEMORY_MAX_ENTRIES) {
    const oldestUrl = detailMemory.keys().next().value;
    if (oldestUrl === undefined) return;
    detailMemory.delete(oldestUrl);
  }
};

export const seedConsoleItemDetailMemory = (
  itemUrl: string,
  body: string,
  comments: ConsoleComment[],
): void => {
  storeDetailMemory(itemUrl, { body, comments });
};

export const seedConsoleItemDetailBodyMemory = (
  itemUrl: string,
  body: string,
): void => {
  storeDetailMemory(itemUrl, { ...detailMemory.get(itemUrl), body });
};

export const seedConsoleItemDetailCommentsMemory = (
  itemUrl: string,
  comments: ConsoleComment[],
): void => {
  storeDetailMemory(itemUrl, { ...detailMemory.get(itemUrl), comments });
};

export const readConsoleItemDetailMemory = (
  itemUrl: string,
): ConsoleItemDetailMemory | undefined => {
  const memory = detailMemory.get(itemUrl);
  if (memory !== undefined) storeDetailMemory(itemUrl, memory);
  return memory;
};
