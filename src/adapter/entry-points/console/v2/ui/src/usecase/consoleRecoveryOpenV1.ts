import { decideConsoleRecoveryV1Path } from '../domain/ConsoleRecoveryV1Path';
import type { ConsoleVersion } from '../domain/ConsoleVersion';

export type ConsoleRecoveryOpenV1Dependencies = {
  writeStoredValue: (value: ConsoleVersion) => void;
  navigateTo: (path: string) => void;
};

export const openV1FromConsoleRecovery = (
  dependencies: ConsoleRecoveryOpenV1Dependencies,
  pathname: string,
): void => {
  try {
    dependencies.writeStoredValue('v1');
  } catch (error) {
    console.error(error);
  }
  dependencies.navigateTo(decideConsoleRecoveryV1Path(pathname));
};
