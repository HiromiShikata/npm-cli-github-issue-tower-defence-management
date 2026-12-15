import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  GhCliInboundTaskRepository,
  searchTermOf,
} from './GhCliInboundTaskRepository';

const runnerReturning = (stdout: string, exitCode = 0) => {
  const runCommand = jest.fn(async (_program: string, _args: string[]) => ({
    stdout,
    stderr: '',
    exitCode,
  }));
  const runner: LocalCommandRunner = {
    runCommand,
    spawnInteractive: () => undefined,
  };
  return { runner, runCommand };
};

describe('searchTermOf', () => {
  it.each([
    { name: 'plain id is kept', input: 'thread-1', expected: 'thread-1' },
    {
      name: 'quotes and newlines are removed',
      input: 'a"b\nc',
      expected: 'a b c',
    },
  ])('$name', ({ input, expected }) => {
    expect(searchTermOf(input)).toBe(expected);
  });
});

describe('GhCliInboundTaskRepository', () => {
  const assigneeLogin = 'hs-test-login';

  it.each(['', '   '])('rejects an empty assignee login: %j', (login) => {
    const { runner } = runnerReturning('{}');
    expect(() => new GhCliInboundTaskRepository(runner, login)).toThrow(Error);
  });

  it('searches open issues of the task repository and returns their URLs and titles', async () => {
    const { runner, runCommand } = runnerReturning(
      JSON.stringify({
        total_count: 1,
        items: [
          { html_url: 'https://github.com/o/r/issues/7', title: 'Task 7' },
        ],
      }),
    );
    const tasks = await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
    ).searchOpenTasksMentioning('o/r', 'thread-1');
    expect(tasks).toEqual([
      { issueUrl: 'https://github.com/o/r/issues/7', title: 'Task 7' },
    ]);
    expect(runCommand.mock.calls[0][1]).toContain(
      'q=repo:o/r is:issue is:open "thread-1" in:body,comments',
    );
  });

  it('returns the most recently updated bounded candidates when many matches exist', async () => {
    const items = Array.from({ length: 10 }, (_unused, index) => ({
      html_url: `https://github.com/o/r/issues/${index + 1}`,
      title: `Task ${index + 1}`,
    }));
    const { runner, runCommand } = runnerReturning(
      JSON.stringify({ total_count: 500, items }),
    );
    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
      ).searchOpenTasksMentioning(
        'o/r',
        'x',
      ),
    ).resolves.toEqual(
      items.map(({ html_url: issueUrl, title }) => ({ issueUrl, title })),
    );
    expect(runCommand.mock.calls[0][1]).toEqual(
      expect.arrayContaining(['sort=updated', 'order=desc', 'per_page=10']),
    );
  });

  it('does not search for an empty term', async () => {
    const { runner, runCommand } = runnerReturning('{}');
    expect(
      await new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
      ).searchOpenTasksMentioning('o/r', '  '),
    ).toEqual([]);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('posts a comment to the issue number in the URL', async () => {
    const { runner, runCommand } = runnerReturning('{}');
    await new GhCliInboundTaskRepository(runner, assigneeLogin).commentOnTask(
      'https://github.com/o/r/issues/7',
      'hello',
    );
    expect(runCommand).toHaveBeenCalledWith('gh', [
      'api',
      '-X',
      'POST',
      'repos/o/r/issues/7/comments',
      '-f',
      'body=hello',
    ]);
  });

  it('rejects a URL that is not an issue URL', async () => {
    const { runner } = runnerReturning('{}');
    await expect(
      new GhCliInboundTaskRepository(runner, assigneeLogin).commentOnTask(
        'https://example.com/x',
        'b',
      ),
    ).rejects.toThrow('issue URL must be');
  });

  it('creates an issue with each label and returns the URL printed by gh', async () => {
    const { runner, runCommand } = runnerReturning(
      'https://github.com/o/r/issues/9\n',
    );
    const created = await new GhCliInboundTaskRepository(
      runner,
      assigneeLogin,
    ).createTask({
      taskRepository: 'o/r',
      title: 'T',
      body: 'B',
      labelNames: ['a', 'b'],
    });
    expect(created).toEqual({
      issueUrl: 'https://github.com/o/r/issues/9',
      title: 'T',
    });
    expect(runCommand.mock.calls[0][1]).toEqual([
      'issue',
      'create',
      '-R',
      'o/r',
      '--title',
      'T',
      '--body',
      'B',
      '--assignee',
      assigneeLogin,
      '--label',
      'a',
      '--label',
      'b',
    ]);
  });
});
