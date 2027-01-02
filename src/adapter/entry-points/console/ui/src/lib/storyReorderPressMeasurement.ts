export type StoryReorderPressEventEntry = {
  name: string;
  startTime: number;
  processingStart: number;
  processingEnd: number;
};

export const selectStoryReorderClickProcessingMs = (input: {
  entries: readonly StoryReorderPressEventEntry[];
  clickTimeStamp: number;
  paintMs: number;
}): number => {
  const nearestEntry = input.entries.reduce<
    StoryReorderPressEventEntry | undefined
  >(
    (nearest, entry) =>
      nearest === undefined ||
      Math.abs(entry.startTime - input.clickTimeStamp) <
        Math.abs(nearest.startTime - input.clickTimeStamp)
        ? entry
        : nearest,
    undefined,
  );
  return nearestEntry === undefined
    ? input.paintMs
    : nearestEntry.processingEnd - nearestEntry.processingStart;
};
