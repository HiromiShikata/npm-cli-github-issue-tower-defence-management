import path from 'path';
import {
  markConsoleListsWriteLockHeld,
  unmarkConsoleListsWriteLockHeld,
  writeConsoleLists,
} from '../handlers/consoleListsWriter';
import { deferConsoleWriteUntilLockIsFree } from '../handlers/consoleDeferredWriteQueue';
import {
  consoleListsProjectConfigPath,
  readConsoleListsProjectSettings,
} from './consoleListsProjectSettings';
import type { ConsoleListsSyncWriter } from './consoleStatusLabelSync';

export const createConsoleListsSyncWriter =
  (params: {
    consoleDataOutputDir: string;
    projectConfigDirectory: string | null;
  }): ConsoleListsSyncWriter =>
  ({ pjcode, project, issues, generatedAt }): boolean => {
    if (params.projectConfigDirectory === null) return false;
    const settings = readConsoleListsProjectSettings(
      consoleListsProjectConfigPath(params.projectConfigDirectory, pjcode),
    );
    if (settings.manager === null) return false;
    let written = false;
    const lockPath = path.join(
      params.consoleDataOutputDir,
      pjcode,
      '.console-list-write.lock',
    );
    const outcome = deferConsoleWriteUntilLockIsFree({
      queueKey: JSON.stringify([params.consoleDataOutputDir, pjcode]),
      lockPath,
      write: () => {
        written = writeConsoleLists({
          consoleDataOutputDir: params.consoleDataOutputDir,
          pjcode,
          assigneeLogin: settings.manager,
          project,
          issues,
          generatedAt,
          workflowBlockerStoryName: settings.workflowBlockerStoryName,
          consoleVisibleAssigneeLogins: settings.consoleVisibleAssigneeLogins,
          urlOfStoryView: settings.urlOfStoryView,
          defaultTaskNameWithOwner: settings.defaultTaskNameWithOwner,
          waitForLock: true,
        });
      },
      onError: (error) =>
        console.error(`Failed to write console lists for ${pjcode}:`, error),
      onLockAcquired: () => markConsoleListsWriteLockHeld(lockPath),
      onLockReleased: () => unmarkConsoleListsWriteLockHeld(lockPath),
    });
    return outcome === 'written' && written;
  };
