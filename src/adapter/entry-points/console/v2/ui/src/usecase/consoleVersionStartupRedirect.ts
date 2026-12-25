import { buildV1ProjectTabPath } from '../domain/ConsoleRoutePath';
import { parseConsoleVersionPreference } from '../domain/ConsoleVersion';
import type { ProjectTabName } from '../domain/ProjectTab';

export const decideConsoleVersionStartupRedirect = (input: {
  storedValue: string | null;
  pjcode: string;
  tabName: ProjectTabName;
}): string | null =>
  parseConsoleVersionPreference(input.storedValue) === 'v1'
    ? buildV1ProjectTabPath(input)
    : null;
