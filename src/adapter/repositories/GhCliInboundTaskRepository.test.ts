import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { InboundSearchRateLimitError } from '../../domain/services/inboundMessage/inboundSearchRateLimit';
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

  it('returns a compact body summary without the report prefix', async () => {
    const { runner } = runnerReturning(
      JSON.stringify({
        total_count: 1,
        items: [
          {
            html_url: 'https://github.com/o/r/issues/8',
            title: 'Task 8',
            body: 'From: :robot: general (test-model)\n\n  First   line\nsecond line',
          },
        ],
      }),
    );
    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
      ).searchOpenTasksMentioning('o/r', 'thread-1'),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/8',
        title: 'Task 8',
        summary: 'First line second line',
      },
    ]);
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
      ).searchOpenTasksMentioning('o/r', 'x'),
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

  it('returns no recording matches and runs no command for a blank conversation id', async () => {
    const { runner, runCommand } = runnerReturning('{}');
    await expect(
      new GhCliInboundTaskRepository(
        runner,
        assigneeLogin,
      ).searchOpenTasksRecordingConversation('o/r', '  \r\n'),
    ).resolves.toEqual([]);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('keeps only exact conversation record lines from issue bodies and comments', async () => {
    const bodyWithRecord = [
      'From: :robot: general (test-model)',
      'Conversation id: thread-1  \r',
      'other text',
    ].join('\n');
    const bodyWithoutRecord =
      'Conversation id: thread-1X\nquoted Conversation id: thread-1';
    const comments = [
      Buffer.from('table | thread-1\nConversation id: thread-1\r\n').toString(
        'base64',
      ),
      Buffer.from('Conversation id: other-thread').toString('base64'),
    ].join('\n');
    const runCommand = jest.fn(async (_program: string, args: string[]) => {
      if (args.includes('search/issues'))
        return {
          stdout: JSON.stringify({
            total_count: 3,
            items: [
              {
                html_url: 'https://github.com/o/r/issues/1',
                title: 'Body match',
                body: bodyWithRecord,
              },
              {
                html_url: 'https://github.com/o/r/issues/2',
                title: 'Comment match',
                body: bodyWithoutRecord,
                number: 2,
              },
              {
                html_url: 'https://github.com/o/r/issues/3',
                title: 'No match',
                body: 'Conversation id: different',
                number: 3,
              },
            ],
          }),
          stderr: '',
          exitCode: 0,
        };
      if (args.some((arg) => arg.endsWith('issues/2/comments')))
        return { stdout: comments, stderr: '', exitCode: 0 };
      if (args.some((arg) => arg.endsWith('issues/3/comments')))
        return {
          stdout: Buffer.from('Conversation id: thread-1X').toString('base64'),
          stderr: '',
          exitCode: 0,
        };
      throw new Error(`unexpected command: ${args.join(' ')}`);
    });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
    );
    await expect(
      repository.searchOpenTasksRecordingConversation('o/r', 'thread-1'),
    ).resolves.toEqual([
      {
        issueUrl: 'https://github.com/o/r/issues/1',
        title: 'Body match',
        summary: 'Conversation id: thread-1 other text',
      },
      {
        issueUrl: 'https://github.com/o/r/issues/2',
        title: 'Comment match',
        summary: 'Conversation id: thread-1X quoted Conversation id: thread-1',
      },
    ]);
    expect(runCommand).toHaveBeenNthCalledWith(1, 'gh', [
      'api',
      '-X',
      'GET',
      'search/issues',
      '-f',
      'q=repo:o/r is:issue is:open "thread-1" in:body,comments',
      '-f',
      'sort=updated',
      '-f',
      'order=desc',
      '-f',
      'per_page=100',
    ]);
    expect(runCommand).toHaveBeenNthCalledWith(2, 'gh', [
      'api',
      '--paginate',
      'repos/o/r/issues/2/comments',
      '--jq',
      '.[] | .body | @base64',
    ]);
    expect(runCommand).toHaveBeenCalledTimes(3);
  });

  it('applies recording search failures to search and comment requests', async () => {
    const searchRunCommand = jest.fn(async () => ({
      stdout: '',
      stderr:
        'gh: Validation Failed (HTTP 422) ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      exitCode: 1,
    }));
    const searchRepository = new GhCliInboundTaskRepository(
      { runCommand: searchRunCommand, spawnInteractive: () => undefined },
      assigneeLogin,
    );
    await expect(
      searchRepository.searchOpenTasksRecordingConversation('o/r', 'thread-1'),
    ).rejects.toThrow(
      'gh search failed with exit code 1: gh: Validation Failed (HTTP 422) <redacted>',
    );
    const commentRunCommand = jest.fn(
      async (_program: string, args: string[]) =>
        args.includes('search/issues')
          ? {
              stdout: JSON.stringify({
                total_count: 1,
                items: [
                  {
                    html_url: 'https://github.com/o/r/issues/4',
                    title: 'Task 4',
                    body: 'no record',
                    number: 4,
                  },
                ],
              }),
              stderr: '',
              exitCode: 0,
            }
          : {
              stdout: '',
              stderr: 'gh: Too Many Requests (HTTP 429)',
              exitCode: 1,
            },
    );
    const commentRepository = new GhCliInboundTaskRepository(
      { runCommand: commentRunCommand, spawnInteractive: () => undefined },
      assigneeLogin,
    );
    await expect(
      commentRepository.searchOpenTasksRecordingConversation('o/r', 'thread-1'),
    ).rejects.toBeInstanceOf(InboundSearchRateLimitError);
    expect(commentRunCommand).toHaveBeenCalledTimes(3);
    expect(commentRunCommand.mock.calls[0][1]).toContain('search/issues');
    expect(
      commentRunCommand.mock.calls[1][1].some((arg) =>
        arg.endsWith('issues/4/comments'),
      ),
    ).toBe(true);
    expect(
      commentRunCommand.mock.calls[2][1].some((arg) =>
        arg.includes('rate_limit'),
      ),
    ).toBe(true);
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

describe('GhCliInboundTaskRepository search failures', () => {
  const assigneeLogin = 'hs-test-login';

  const failingRunner = (
    searchStderr: string,
    rateLimitResult: { stdout: string; exitCode: number } = {
      stdout: '1765767600\n',
      exitCode: 0,
    },
  ) => {
    const runCommand = jest.fn(async (_program: string, args: string[]) =>
      args.includes('rate_limit')
        ? {
            stdout: rateLimitResult.stdout,
            stderr: '',
            exitCode: rateLimitResult.exitCode,
          }
        : { stdout: '', stderr: searchStderr, exitCode: 1 },
    );
    const runner: LocalCommandRunner = {
      runCommand,
      spawnInteractive: () => undefined,
    };
    return { runner, runCommand };
  };

  const searchRateLimitErrorOf = (
    error: unknown,
  ): InboundSearchRateLimitError => {
    if (!(error instanceof InboundSearchRateLimitError)) {
      throw new Error('expected an InboundSearchRateLimitError');
    }
    return error;
  };

  it('throws a search rate limit error carrying the stderr text and the search reset time', async () => {
    const { runner, runCommand } = failingRunner(
      'gh: API rate limit exceeded for installation ID 1. (HTTP 403)\n',
    );
    const error = await new GhCliInboundTaskRepository(runner, assigneeLogin)
      .searchOpenTasksMentioning('o/r', 'thread-1')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InboundSearchRateLimitError);
    expect(searchRateLimitErrorOf(error).message).toContain(
      'gh search failed with exit code 1: gh: API rate limit exceeded for installation ID 1. (HTTP 403)',
    );
    expect(searchRateLimitErrorOf(error).resetAtEpochSeconds).toBe(1765767600);
    expect(runCommand.mock.calls[1][1]).toEqual([
      'api',
      'rate_limit',
      '--jq',
      '.resources.search.reset',
    ]);
  });

  it('treats an HTTP 429 search failure as a rate limit and tolerates an unreadable reset time', async () => {
    const { runner } = failingRunner('gh: Too Many Requests (HTTP 429)', {
      stdout: '',
      exitCode: 1,
    });
    const error = await new GhCliInboundTaskRepository(runner, assigneeLogin)
      .searchOpenTasksMentioning('o/r', 'thread-1')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InboundSearchRateLimitError);
    expect(searchRateLimitErrorOf(error).resetAtEpochSeconds).toBeNull();
  });

  it('keeps other search failures as plain errors that include the redacted stderr', async () => {
    const { runner } = failingRunner(
      'gh: Validation Failed (HTTP 422) ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    );
    const error = await new GhCliInboundTaskRepository(runner, assigneeLogin)
      .searchOpenTasksMentioning('o/r', 'thread-1')
      .catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(InboundSearchRateLimitError);
    expect(String(error)).toContain(
      'gh search failed with exit code 1: gh: Validation Failed (HTTP 422) <redacted>',
    );
    expect(String(error)).not.toContain('ghp_');
  });

  it('includes the stderr text in the comment and issue creation failures', async () => {
    const runCommand = jest.fn(async () => ({
      stdout: '',
      stderr: 'gh: Not Found (HTTP 404)\n',
      exitCode: 1,
    }));
    const repository = new GhCliInboundTaskRepository(
      {
        runCommand,
        spawnInteractive: () => undefined,
      },
      assigneeLogin,
    );
    await expect(
      repository.commentOnTask('https://github.com/o/r/issues/1', 'body'),
    ).rejects.toThrow(
      'gh comment failed with exit code 1: gh: Not Found (HTTP 404)',
    );
    await expect(
      repository.createTask({
        taskRepository: 'o/r',
        title: 't',
        body: 'b',
        labelNames: [],
      }),
    ).rejects.toThrow(
      'gh issue create failed with exit code 1: gh: Not Found (HTTP 404)',
    );
  });

  const wrapperRefusal =
    "gh wrapper: GitHub REST core quota for the owner account has 611 left (< 1000 reserved for the owner's console); refusing until 2026-12-17T02:30:21Z. Wait until then.";
  const resetAtEpochSeconds = Date.parse('2026-12-17T02:30:21Z') / 1000;

  it.each([
    {
      name: 'comment posting',
      act: (repository: GhCliInboundTaskRepository) =>
        repository.commentOnTask('https://github.com/o/r/issues/1', 'body'),
      expectedMessage: `gh comment failed with exit code 1: ${wrapperRefusal}`,
    },
    {
      name: 'issue creation',
      act: (repository: GhCliInboundTaskRepository) =>
        repository.createTask({
          taskRepository: 'o/r',
          title: 'title',
          body: 'body',
          labelNames: [],
        }),
      expectedMessage: `gh issue create failed with exit code 1: ${wrapperRefusal}`,
    },
  ])(
    'classifies a wrapper quota refusal during $name as a rate limit without another gh call',
    async ({ act, expectedMessage }) => {
      const runCommand = jest.fn(async () => ({
        stdout: '',
        stderr: wrapperRefusal,
        exitCode: 1,
      }));
      const repository = new GhCliInboundTaskRepository(
        { runCommand, spawnInteractive: () => undefined },
        assigneeLogin,
      );
      const error = await act(repository).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(InboundSearchRateLimitError);
      expect(String(error)).toContain(expectedMessage);
      expect(searchRateLimitErrorOf(error).resetAtEpochSeconds).toBe(
        resetAtEpochSeconds,
      );
      expect(runCommand).toHaveBeenCalledTimes(1);
    },
  );

  it('uses the core reset fallback for a native GitHub API rate limit during comment posting', async () => {
    const runCommand = jest
      .fn()
      .mockResolvedValueOnce({
        stdout: '',
        stderr: 'gh: API rate limit exceeded (HTTP 403)',
        exitCode: 1,
      })
      .mockResolvedValueOnce({
        stdout: '1765767600\n',
        stderr: '',
        exitCode: 0,
      });
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
    );
    const error = await repository
      .commentOnTask('https://github.com/o/r/issues/1', 'body')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InboundSearchRateLimitError);
    expect(searchRateLimitErrorOf(error).resetAtEpochSeconds).toBe(1765767600);
    expect(runCommand).toHaveBeenNthCalledWith(2, 'gh', [
      'api',
      'rate_limit',
      '--jq',
      '.resources.core.reset',
    ]);
  });

  it('keeps a non-quota comment failure as a plain error', async () => {
    const runCommand = jest.fn(async () => ({
      stdout: '',
      stderr: 'Could not resolve to a Repository',
      exitCode: 1,
    }));
    const repository = new GhCliInboundTaskRepository(
      { runCommand, spawnInteractive: () => undefined },
      assigneeLogin,
    );
    const error = await repository
      .commentOnTask('https://github.com/o/r/issues/1', 'body')
      .catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(InboundSearchRateLimitError);
    expect(error).toEqual(
      new Error(
        'gh comment failed with exit code 1: Could not resolve to a Repository',
      ),
    );
    expect(runCommand).toHaveBeenCalledTimes(1);
  });
});
