import type { ConsoleV2ChangeEntryDto } from './consoleV2HttpDto';

export const consoleV2SsePatchFrame = (
  entry: ConsoleV2ChangeEntryDto,
): string =>
  `id: ${entry.revision}\nevent: patch\ndata: ${JSON.stringify(entry)}\n\n`;

export const consoleV2SseResyncFrame = (
  latestRevision: number,
  reason: string,
): string =>
  `event: resync\ndata: ${JSON.stringify({ latestRevision, reason })}\n\n`;

export const consoleV2SseGeneratedFrame = (generatedAt: string): string =>
  `event: generated\ndata: ${JSON.stringify({ generatedAt })}\n\n`;
