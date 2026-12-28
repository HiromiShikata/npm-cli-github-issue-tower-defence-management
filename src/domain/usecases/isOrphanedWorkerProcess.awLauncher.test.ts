import { isOrphanedWorkerProcess } from './isOrphanedWorkerProcess';
import { LocalCommandRunner } from './adapter-interfaces/LocalCommandRunner';

const ISSUE_URL = 'https://github.com/o/r/issues/7';
const OTHER_ISSUE_URL = 'https://github.com/o/r/issues/8';
const CONFIGURED_CHECK = 'pgrep -fa "Take ownership of {URL}"';
const ISSUE = { url: ISSUE_URL, org: 'o', repo: 'r', number: 7 };

const runnerWithProcessTable = (
  processTable: string,
  configuredCheckExitCode: number,
): LocalCommandRunner => ({
  runCommand: jest.fn((program: string) =>
    Promise.resolve(
      program === 'ps'
        ? { stdout: processTable, stderr: '', exitCode: 0 }
        : { stdout: '', stderr: '', exitCode: configuredCheckExitCode },
    ),
  ),
  spawnInteractive: jest.fn(),
});

describe('isOrphanedWorkerProcess while the aw launcher for the issue is alive', () => {
  it.each<[string, string, boolean]>([
    [
      'an aw launcher carrying the issue URL is alive while it waits for admission, so it is not an orphan',
      `/bin/bash /home/hiromi/git/secretary/machine/sk/aw ${ISSUE_URL} general claude-opus-5-6 --configFilePath /x.yml\n`,
      false,
    ],
    [
      'an aw launcher for another issue does not keep this issue alive',
      `/bin/bash /home/hiromi/git/secretary/machine/sk/aw ${OTHER_ISSUE_URL} general claude-opus-5-6\n`,
      true,
    ],
    [
      'a process that only mentions the issue URL and is not an aw launcher does not keep the issue alive',
      `node /home/hiromi/.local/share/tdpm/bin notifyFinishedIssuePreparation --issueUrl ${ISSUE_URL}\n`,
      true,
    ],
    ['no process at all is an orphan', '', true],
  ])('%s', async (_label, processTable, expectedOrphaned) => {
    const runner = runnerWithProcessTable(processTable, 1);

    expect(
      await isOrphanedWorkerProcess(ISSUE, runner, {
        preparationProcessCheckCommand: CONFIGURED_CHECK,
      }),
    ).toBe(expectedOrphaned);
  });

  it('is an orphan when the process table cannot be read, because no aw launcher can be seen', async () => {
    const runner: LocalCommandRunner = {
      runCommand: jest.fn((program: string) =>
        Promise.resolve(
          program === 'ps'
            ? { stdout: '', stderr: 'ps: failed', exitCode: 1 }
            : { stdout: '', stderr: '', exitCode: 1 },
        ),
      ),
      spawnInteractive: jest.fn(),
    };
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    expect(
      await isOrphanedWorkerProcess(ISSUE, runner, {
        preparationProcessCheckCommand: CONFIGURED_CHECK,
      }),
    ).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ps failed'));
    warn.mockRestore();
  });

  it('is not an orphan when the configured worker check already matches, whatever the aw launcher table says', async () => {
    const runner = runnerWithProcessTable('', 0);

    expect(
      await isOrphanedWorkerProcess(ISSUE, runner, {
        preparationProcessCheckCommand: CONFIGURED_CHECK,
      }),
    ).toBe(false);
  });
});
