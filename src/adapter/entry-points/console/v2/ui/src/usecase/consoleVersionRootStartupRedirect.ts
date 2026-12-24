import { parseConsoleVersionPreference } from '../domain/ConsoleVersion';

export const decideConsoleVersionRootStartupRedirect = (
  storedValue: string | null,
): string | null =>
  parseConsoleVersionPreference(storedValue) === 'v1' ? '/' : null;
