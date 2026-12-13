import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  ClaudeCliInboundTriageRepository,
  parseClaudeCliJsonOutput,
} from './ClaudeCliInboundTriageRepository';

const runnerReturning = (result: {
  stdout: string;
  stderr: string;
  exitCode: number;
}) => {
  const runCommand = jest.fn(
    async (_program: string, _args: string[]) => result,
  );
  const runner: LocalCommandRunner = {
    runCommand,
    spawnInteractive: () => undefined,
  };
  return { runner, runCommand };
};

describe('ClaudeCliInboundTriageRepository', () => {
  it('runs print mode with no tools and no session persistence', async () => {
    const stdout = JSON.stringify({
      result: '{"judgements":[]}',
      usage: {
        input_tokens: 3,
        cache_creation_input_tokens: 4,
        cache_read_input_tokens: 5,
        output_tokens: 6,
      },
    });
    const { runner, runCommand } = runnerReturning({
      stdout,
      stderr: '',
      exitCode: 0,
    });
    const repository = new ClaudeCliInboundTriageRepository(runner);
    const run = await repository.runTriage({
      model: 'claude-haiku-5-5',
      prompt: 'PROMPT',
    });
    const [program, args] = runCommand.mock.calls[0];
    expect(program).toBe('claude');
    expect(args).toEqual([
      '-p',
      'PROMPT',
      '--model',
      'claude-haiku-5-5',
      '--tools',
      '',
      '--no-session-persistence',
      '--output-format',
      'json',
      '--system-prompt',
      expect.any(String),
      '--setting-sources',
      '',
      '--disable-slash-commands',
      '--strict-mcp-config',
    ]);
    expect(args[args.indexOf('--system-prompt') + 1]).not.toBe('');
    expect(run).toEqual({
      rawText: '{"judgements":[]}',
      inputTokens: 12,
      outputTokens: 6,
    });
  });

  it('throws without echoing the prompt when the process exits non-zero', async () => {
    const { runner } = runnerReturning({
      stdout: '',
      stderr: 'SECRET PROMPT TEXT',
      exitCode: 1,
    });
    await expect(
      new ClaudeCliInboundTriageRepository(runner).runTriage({
        model: 'm',
        prompt: 'p',
      }),
    ).rejects.toThrow('claude print mode exited with 1');
  });
});

describe('parseClaudeCliJsonOutput', () => {
  it.each([
    {
      name: 'error result is rejected',
      stdout: JSON.stringify({ result: 'x', is_error: true }),
      message: 'claude print mode returned an error result',
    },
    {
      name: 'result without text is rejected',
      stdout: JSON.stringify({ usage: {} }),
      message: 'claude print mode result has no text',
    },
  ])('$name', ({ stdout, message }) => {
    expect(() => parseClaudeCliJsonOutput(stdout)).toThrow(message);
  });

  it('treats missing usage as zero tokens', () => {
    expect(parseClaudeCliJsonOutput(JSON.stringify({ result: 'r' }))).toEqual({
      rawText: 'r',
      inputTokens: 0,
      outputTokens: 0,
    });
  });
});

describe('ClaudeCliInboundTriageRepository error detail', () => {
  it('does not carry the prompt text from a failed process into the thrown error', async () => {
    const runner: LocalCommandRunner = {
      runCommand: async () => {
        throw new Error('Command failed: claude -p PROMPT-SECRET-TEXT');
      },
      spawnInteractive: () => undefined,
    };
    const attempt = new ClaudeCliInboundTriageRepository(runner).runTriage({
      model: 'm',
      prompt: 'PROMPT-SECRET-TEXT',
    });
    await expect(attempt).rejects.toThrow('claude print mode did not finish');
    await expect(attempt).rejects.not.toThrow('PROMPT-SECRET-TEXT');
  });
});

describe('ClaudeCliInboundTriageRepository prompt size guard', () => {
  const okOutput = JSON.stringify({ result: '{"judgements":[]}' });

  it('refuses a prompt over 120000 UTF-8 bytes without starting a process', async () => {
    const runCommand = jest.fn(async (_program: string, _args: string[]) => ({
      stdout: okOutput,
      stderr: '',
      exitCode: 0,
    }));
    const runner: LocalCommandRunner = {
      runCommand,
      spawnInteractive: () => undefined,
    };
    await expect(
      new ClaudeCliInboundTriageRepository(runner).runTriage({
        model: 'm',
        prompt: 'あ'.repeat(40001),
      }),
    ).rejects.toThrow('triage prompt exceeds the single-argument size limit');
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('starts the process for a prompt of exactly 120000 ASCII bytes', async () => {
    const runCommand = jest.fn(async (_program: string, _args: string[]) => ({
      stdout: okOutput,
      stderr: '',
      exitCode: 0,
    }));
    const runner: LocalCommandRunner = {
      runCommand,
      spawnInteractive: () => undefined,
    };
    await new ClaudeCliInboundTriageRepository(runner).runTriage({
      model: 'm',
      prompt: 'a'.repeat(120000),
    });
    expect(runCommand).toHaveBeenCalledTimes(1);
  });
});
