import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundTriageOauthTokenProvider } from '../../domain/usecases/adapter-interfaces/InboundTriageOauthTokenProvider';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ClaudeCliInboundWorkNeedGateRepository } from './ClaudeCliInboundWorkNeedGateRepository';
import { NodeLocalCommandRunner } from './NodeLocalCommandRunner';

const token = 'TEST-OAUTH-TOKEN';
const request = {
  model: 'claude-haiku-5-5',
  systemPrompt: 'SYSTEM PROMPT',
  userPrompt: 'USER PROMPT',
};

const requireDirectory = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('cwd was not passed');
  return value;
};

const repositoryWith = (
  result: { stdout: string; stderr: string; exitCode: number },
  clock: () => number = () => 1000,
) => {
  const runCommand = jest.fn<
    ReturnType<LocalCommandRunner['runCommand']>,
    Parameters<LocalCommandRunner['runCommand']>
  >(async () => result);
  const runner: LocalCommandRunner = {
    runCommand,
    spawnInteractive: () => undefined,
  };
  const selectToken = jest.fn(() => token);
  const tokenProvider: InboundTriageOauthTokenProvider = { selectToken };
  return {
    repository: new ClaudeCliInboundWorkNeedGateRepository(
      runner,
      tokenProvider,
      clock,
    ),
    runCommand,
    selectToken,
  };
};

describe('ClaudeCliInboundWorkNeedGateRepository', () => {
  it('passes the model and prompts to claude and maps the envelope', async () => {
    const { repository, runCommand } = repositoryWith(
      {
        stdout: JSON.stringify({
          result: '{"workNeeded":true,"duty":"Duty","reason":"Reason"}',
          usage: {
            input_tokens: 3,
            cache_creation_input_tokens: 4,
            cache_read_input_tokens: 5,
            output_tokens: 6,
          },
        }),
        stderr: '',
        exitCode: 0,
      },
      () => 1000,
    );
    const reply = await repository.judge(request);
    const [program, args, options] = runCommand.mock.calls[0];
    expect(program).toBe('claude');
    expect(args).toEqual(
      expect.arrayContaining([
        '-p',
        request.userPrompt,
        '--model',
        request.model,
        '--system-prompt',
        request.systemPrompt,
      ]),
    );
    expect(typeof options?.cwd).toBe('string');
    expect(options).toEqual({
      timeout: 120000,
      env: { CLAUDE_CODE_OAUTH_TOKEN: token },
      unsetEnvNames: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
      cwd: options?.cwd,
    });
    expect(reply).toEqual({
      text: '{"workNeeded":true,"duty":"Duty","reason":"Reason"}',
      inputTokens: 12,
      outputTokens: 6,
      latencyMs: 0,
    });
  });

  it('runs claude in a new empty directory and removes it after success', async () => {
    let commandDirectory: string | undefined;
    const runCommand = jest.fn(
      async (
        _program: string,
        _args: string[],
        options?: Parameters<LocalCommandRunner['runCommand']>[2],
      ) => {
        const cwd = Reflect.get(options ?? {}, 'cwd');
        const commandDirectoryPath = requireDirectory(cwd);
        commandDirectory = commandDirectoryPath;
        expect(commandDirectory).toBeDefined();
        expect(fs.existsSync(commandDirectoryPath)).toBe(true);
        expect(fs.readdirSync(commandDirectoryPath)).toEqual([]);
        return {
          stdout: JSON.stringify({ result: '{"workNeeded":false}' }),
          stderr: '',
          exitCode: 0,
        };
      },
    );
    const repository = new ClaudeCliInboundWorkNeedGateRepository(
      { runCommand, spawnInteractive: () => undefined },
      { selectToken: () => token },
      () => 1000,
    );

    await repository.judge(request);

    expect(commandDirectory).toBeDefined();
    if (commandDirectory === undefined) throw new Error('cwd was not passed');
    expect(fs.existsSync(commandDirectory)).toBe(false);
  });

  it('removes the claude directory when the runner throws', async () => {
    let commandDirectory: string | undefined;
    const runCommand = jest.fn(
      async (
        _program: string,
        _args: string[],
        options?: Parameters<LocalCommandRunner['runCommand']>[2],
      ) => {
        const cwd = Reflect.get(options ?? {}, 'cwd');
        const commandDirectoryPath = requireDirectory(cwd);
        commandDirectory = commandDirectoryPath;
        expect(commandDirectory).toBeDefined();
        expect(fs.existsSync(commandDirectoryPath)).toBe(true);
        expect(fs.readdirSync(commandDirectoryPath)).toEqual([]);
        throw new Error('runner failure');
      },
    );
    const runner: LocalCommandRunner = {
      runCommand,
      spawnInteractive: () => undefined,
    };
    const repository = new ClaudeCliInboundWorkNeedGateRepository(
      runner,
      { selectToken: () => token },
      () => 1000,
    );

    await expect(repository.judge(request)).rejects.toThrow(
      'claude print mode did not finish',
    );
    expect(commandDirectory).toBeDefined();
    if (commandDirectory === undefined) throw new Error('cwd was not passed');
    expect(fs.existsSync(commandDirectory)).toBe(false);
  });

  it('removes the claude directory after a non-zero exit', async () => {
    let commandDirectory: string | undefined;
    const runner: LocalCommandRunner = {
      runCommand: jest.fn(
        async (
          _program: string,
          _args: string[],
          options?: Parameters<LocalCommandRunner['runCommand']>[2],
        ) => {
          const cwd = Reflect.get(options ?? {}, 'cwd');
          const commandDirectoryPath = requireDirectory(cwd);
          commandDirectory = commandDirectoryPath;
          expect(commandDirectory).toBeDefined();
          expect(fs.existsSync(commandDirectoryPath)).toBe(true);
          return { stdout: '', stderr: 'failure', exitCode: 1 };
        },
      ),
      spawnInteractive: () => undefined,
    };
    const repository = new ClaudeCliInboundWorkNeedGateRepository(
      runner,
      { selectToken: () => token },
      () => 1000,
    );

    await expect(repository.judge(request)).rejects.toThrow(
      'claude print mode exited with 1',
    );
    expect(commandDirectory).toBeDefined();
    if (commandDirectory === undefined) throw new Error('cwd was not passed');
    expect(fs.existsSync(commandDirectory)).toBe(false);
  });

  it.each([
    {
      name: 'CLI error envelope',
      stdout: JSON.stringify({ is_error: true, result: 'failed' }),
      exitCode: 0,
    },
    { name: 'non-zero process exit', stdout: '', exitCode: 1 },
  ])('rejects a $name', async ({ stdout, exitCode }) => {
    const { repository } = repositoryWith({
      stdout,
      stderr: 'failure',
      exitCode,
    });
    await expect(repository.judge(request)).rejects.toThrow();
  });

  it('rejects a timeout', async () => {
    const runCommand = jest.fn(async () => {
      throw new Error('timed out');
    });
    const runner: LocalCommandRunner = {
      runCommand,
      spawnInteractive: () => undefined,
    };
    const tokenProvider: InboundTriageOauthTokenProvider = {
      selectToken: () => token,
    };
    const repository = new ClaudeCliInboundWorkNeedGateRepository(
      runner,
      tokenProvider,
      () => 1000,
    );
    await expect(repository.judge(request)).rejects.toThrow();
  });

  it('rejects an envelope with invalid JSON', async () => {
    const { repository } = repositoryWith({
      stdout: 'not json',
      stderr: '',
      exitCode: 0,
    });
    await expect(repository.judge(request)).rejects.toThrow();
  });

  it('uses the temporary working directory with the real command runner', async () => {
    const stubDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'claude-stub-'),
    );
    const recordDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'claude-stub-record-'),
    );
    const recordPath = path.join(recordDirectory, 'cwd');
    const stubPath = path.join(stubDirectory, 'claude');
    const originalPath = process.env.PATH;
    fs.writeFileSync(
      stubPath,
      String.raw`#!/bin/sh
pwd > "$STUB_CWD_RECORD"
printf '%s' '{"result":"{\"workNeeded\":true,\"duty\":\"Duty\",\"reason\":\"Reason\"}","usage":{"input_tokens":3,"cache_creation_input_tokens":4,"cache_read_input_tokens":5,"output_tokens":6}}'
`,
    );
    fs.chmodSync(stubPath, 0o755);
    process.env.PATH = `${stubDirectory}${path.delimiter}${originalPath ?? ''}`;
    process.env.STUB_CWD_RECORD = recordPath;
    try {
      const reply = await new ClaudeCliInboundWorkNeedGateRepository(
        new NodeLocalCommandRunner(),
        { selectToken: () => token },
        () => 1000,
      ).judge(request);
      const recordedDirectory = fs.readFileSync(recordPath, 'utf8').trim();
      expect(
        recordedDirectory.startsWith(
          path.join(os.tmpdir(), 'inbound-work-need-gate-'),
        ),
      ).toBe(true);
      expect(recordedDirectory).not.toBe(process.cwd());
      expect(fs.existsSync(recordedDirectory)).toBe(false);
      expect(reply).toEqual({
        text: '{"workNeeded":true,"duty":"Duty","reason":"Reason"}',
        inputTokens: 12,
        outputTokens: 6,
        latencyMs: 0,
      });
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      delete process.env.STUB_CWD_RECORD;
      fs.rmSync(stubDirectory, { recursive: true, force: true });
      fs.rmSync(recordDirectory, { recursive: true, force: true });
    }
  });
});
