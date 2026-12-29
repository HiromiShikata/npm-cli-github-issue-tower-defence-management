import { Issue } from '../entities/Issue';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';
import {
  isAwLauncherAliveForIssue as isAwLauncherListedForIssue,
  WorkerProcessSnapshot,
} from './workerProcessSnapshot';

export const isOrphanedWorkerProcess = async (
  issue: Pick<Issue, 'url' | 'org' | 'repo' | 'number'>,
  localCommandRunner: LocalCommandRunner,
  params: {
    preparationProcessCheckCommand: string;
    awLogDirectoryPath?: string;
    awLogStaleThresholdMinutes?: number;
  },
  workerProcessSnapshot?: WorkerProcessSnapshot,
): Promise<boolean> => {
  if (workerProcessSnapshot) {
    const listingResult = await workerProcessSnapshot.findWorker(issue.url);
    if (listingResult === 'awLauncherListed') return false;
    if (listingResult === 'checkCommandMatched') {
      const { awLogDirectoryPath, awLogStaleThresholdMinutes } = params;
      if (!awLogDirectoryPath || !awLogStaleThresholdMinutes) return false;
      return isAwLogStale(
        issue,
        localCommandRunner,
        awLogDirectoryPath,
        awLogStaleThresholdMinutes,
      );
    }
  }
  const commandTemplate = params.preparationProcessCheckCommand.replace(
    '{URL}',
    '$1',
  );
  const { exitCode } = await localCommandRunner.runCommand('sh', [
    '-c',
    commandTemplate,
    '--',
    issue.url,
  ]);
  if (exitCode !== 0) {
    return !(await isAwLauncherAliveForIssue(issue.url, localCommandRunner));
  }
  const { awLogDirectoryPath, awLogStaleThresholdMinutes } = params;
  if (!awLogDirectoryPath || !awLogStaleThresholdMinutes) return false;
  return isAwLogStale(
    issue,
    localCommandRunner,
    awLogDirectoryPath,
    awLogStaleThresholdMinutes,
  );
};

const isAwLauncherAliveForIssue = async (
  issueUrl: string,
  localCommandRunner: LocalCommandRunner,
): Promise<boolean> => {
  const { stdout, stderr, exitCode } = await localCommandRunner.runCommand(
    'ps',
    ['-eo', 'args='],
  );
  if (exitCode !== 0) {
    throw new Error(
      `isOrphanedWorkerProcess: ps failed, so an aw launcher for ${issueUrl} cannot be seen: ${stderr.trim()}`,
    );
  }
  return isAwLauncherListedForIssue(stdout, issueUrl);
};

const isAwLogStale = async (
  issue: Pick<Issue, 'org' | 'repo' | 'number'>,
  localCommandRunner: LocalCommandRunner,
  awLogDirectoryPath: string,
  awLogStaleThresholdMinutes: number,
): Promise<boolean> => {
  const logPattern = `${issue.org}_${issue.repo}_${issue.number}_*`;

  const { stdout: anyFilesOutput, exitCode: anyFilesExitCode } =
    await localCommandRunner.runCommand('sh', [
      '-c',
      'find "$1" -name "$2"',
      '--',
      awLogDirectoryPath,
      logPattern,
    ]);

  if (anyFilesExitCode !== 0 || !anyFilesOutput.trim()) return false;

  const { stdout: recentFilesOutput, exitCode: recentFilesExitCode } =
    await localCommandRunner.runCommand('sh', [
      '-c',
      'find "$1" -name "$2" -mmin -$3',
      '--',
      awLogDirectoryPath,
      logPattern,
      String(awLogStaleThresholdMinutes),
    ]);

  if (recentFilesExitCode !== 0) return false;

  return !recentFilesOutput.trim();
};
