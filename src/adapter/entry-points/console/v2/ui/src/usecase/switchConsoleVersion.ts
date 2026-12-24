import { buildV1ProjectTabPath } from '../domain/ConsoleRoutePath';
import type { ConsoleVersion } from '../domain/ConsoleVersion';
import type { ProjectTabName } from '../domain/ProjectTab';

export type ConsoleVersionSwitchDependencies = {
  writeStoredValue: (value: string) => void;
  navigateTo: (path: string) => void;
};

export const switchConsoleVersion = (
  dependencies: ConsoleVersionSwitchDependencies,
  input: { selected: ConsoleVersion; pjcode: string; tabName: ProjectTabName },
): void => {
  dependencies.writeStoredValue(input.selected);
  if (input.selected === 'v1') {
    dependencies.navigateTo(buildV1ProjectTabPath(input));
  }
};
