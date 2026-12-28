import { Issue } from '../entities/Issue';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';

const REFUSED_LAUNCH_LAST_LINE_PATTERN = /; exiting without starting a worker$/;

export const isRefusedLaunchAttempt = async (
  issue: Pick<Issue, 'org' | 'repo' | 'number'>,
  localCommandRunner: LocalCommandRunner,
  awLogDirectoryPath: string | undefined,
): Promise<boolean> => {
  if (!awLogDirectoryPath) return false;
  const logPattern = `${issue.org}_${issue.repo}_${issue.number}_*`;
  const { stdout, stderr, exitCode } = await localCommandRunner.runCommand(
    'sh',
    [
      '-c',
      'find "$1" -maxdepth 1 -name "$2"',
      '--',
      awLogDirectoryPath,
      logPattern,
    ],
  );
  if (exitCode !== 0) {
    console.warn(
      `isRefusedLaunchAttempt: could not list aw logs in ${awLogDirectoryPath}: ${stderr.trim()}`,
    );
    return false;
  }
  const logPaths = stdout
    .split('\n')
    .filter((path) => path !== '')
    .sort();
  const newestLogPath = logPaths[logPaths.length - 1];
  if (newestLogPath === undefined) return false;
  const tail = await localCommandRunner.runCommand('tail', [
    '-n',
    '1',
    newestLogPath,
  ]);
  if (tail.exitCode !== 0) {
    console.warn(
      `isRefusedLaunchAttempt: could not read the last line of ${newestLogPath}: ${tail.stderr.trim()}`,
    );
    return false;
  }
  return REFUSED_LAUNCH_LAST_LINE_PATTERN.test(tail.stdout.trim());
};
