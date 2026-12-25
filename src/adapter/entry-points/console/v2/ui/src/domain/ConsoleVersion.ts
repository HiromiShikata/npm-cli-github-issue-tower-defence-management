export const CONSOLE_VERSIONS = ['v1', 'v2'] as const;
export type ConsoleVersion = (typeof CONSOLE_VERSIONS)[number];
export const CONSOLE_VERSION_STORAGE_KEY = 'tdpm-console-version';

export const parseConsoleVersionPreference = (
  raw: string | null,
): ConsoleVersion => (raw === 'v2' ? 'v2' : 'v1');
