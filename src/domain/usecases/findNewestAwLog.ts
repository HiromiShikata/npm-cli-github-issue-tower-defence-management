import { Issue } from '../entities/Issue';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';

export const findNewestAwLog = async (
  issue: Pick<Issue, 'org' | 'repo' | 'number'>,
  localCommandRunner: LocalCommandRunner,
  awLogDirectoryPath: string | null,
): Promise<string | null> => {
  if (!awLogDirectoryPath) return null;
  const logPattern = `${issue.org}_${issue.repo}_${issue.number}_*`;
  const commandResult = await localCommandRunner.runCommand('sh', [
    '-c',
    'find "$1/" -maxdepth 1 -name "$2"',
    '--',
    awLogDirectoryPath,
    logPattern,
  ]);
  if (!commandResult) return null;
  const { stdout, stderr, exitCode } = commandResult;
  if (exitCode !== 0) {
    throw new Error(
      `could not list aw logs in ${awLogDirectoryPath}: ${stderr.trim()}`,
    );
  }
  const logPaths = stdout
    .split('\n')
    .filter((path) => path !== '')
    .sort();
  return logPaths.at(-1) ?? null;
};
