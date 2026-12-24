export type ConsoleV2CursorParseResult =
  { kind: 'parsed'; revision: number } | { kind: 'invalid' };

export const consoleV2CursorParse = (
  text: string | null | undefined,
): ConsoleV2CursorParseResult => {
  if (text === undefined || text === null || !/^(0|[1-9][0-9]*)$/.test(text)) {
    return { kind: 'invalid' };
  }
  const revision = Number(text);
  if (!Number.isSafeInteger(revision)) return { kind: 'invalid' };
  return { kind: 'parsed', revision };
};
