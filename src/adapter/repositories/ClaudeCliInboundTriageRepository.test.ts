import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import type { InboundTriageOauthTokenProvider } from '../../domain/usecases/adapter-interfaces/InboundTriageOauthTokenProvider';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('fs', () => {
  const actual = jest.requireActual<typeof import('fs')>('fs');
  return {
    ...actual,
    writeFileSync: jest.fn(actual.writeFileSync),
    appendFileSync: jest.fn(actual.appendFileSync),
  };
});

import {
  ClaudeCliInboundTriageRepository,
  parseClaudeCliJsonOutput,
} from './ClaudeCliInboundTriageRepository';
import { NodeLocalCommandRunner } from './NodeLocalCommandRunner';
import { hashToken } from '../proxy/RateLimitCache';
import { OauthTokenSelectForTriage } from './OauthTokenSelectForTriage';

afterEach(() => {
  jest.clearAllMocks();
});

const runnerReturning = (result: {
  stdout: string;
  stderr: string;
  exitCode: number;
}) => {
  const runCommand = jest.fn<
    ReturnType<LocalCommandRunner['runCommand']>,
    Parameters<LocalCommandRunner['runCommand']>
  >(async (_program, _args, _options) => result);
  const runner: LocalCommandRunner = {
    runCommand,
    spawnInteractive: () => undefined,
  };
  return { runner, runCommand };
};

const tokenProviderReturning = (token: string) => {
  const selectToken = jest.fn(() => token);
  const tokenProvider: InboundTriageOauthTokenProvider = { selectToken };
  return { tokenProvider, selectToken };
};

const requireDirectory = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('cwd was not passed');
  return value;
};

const repositoryWithToken = (
  runner: LocalCommandRunner,
  token = 'TEST-OAUTH-TOKEN',
) =>
  new ClaudeCliInboundTriageRepository(
    runner,
    tokenProviderReturning(token).tokenProvider,
  );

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
    const { tokenProvider } = tokenProviderReturning('TEST-OAUTH-TOKEN');
    const repository = new ClaudeCliInboundTriageRepository(
      runner,
      tokenProvider,
    );
    const run = await repository.runTriage({
      model: 'claude-haiku-5-5',
      prompt: 'PROMPT',
    });
    const [program, args, options] = runCommand.mock.calls[0];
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
    expect(typeof options?.cwd).toBe('string');
    expect(options).toEqual({
      timeout: 120000,
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'TEST-OAUTH-TOKEN' },
      unsetEnvNames: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
      cwd: options?.cwd,
    });
    expect(run).toEqual({
      rawText: '{"judgements":[]}',
      inputTokens: 12,
      outputTokens: 6,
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
          stdout: JSON.stringify({ result: '{"judgements":[]}' }),
          stderr: '',
          exitCode: 0,
        };
      },
    );
    const runner: LocalCommandRunner = {
      runCommand,
      spawnInteractive: () => undefined,
    };

    await repositoryWithToken(runner).runTriage({ model: 'm', prompt: 'p' });

    expect(commandDirectory).toBeDefined();
    if (commandDirectory === undefined) throw new Error('cwd was not passed');
    expect(fs.existsSync(commandDirectory)).toBe(false);
  });

  it('removes the claude directory when the runner throws', async () => {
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
          expect(fs.readdirSync(commandDirectoryPath)).toEqual([]);
          throw new Error('runner failure');
        },
      ),
      spawnInteractive: () => undefined,
    };

    await expect(
      repositoryWithToken(runner).runTriage({ model: 'm', prompt: 'p' }),
    ).rejects.toThrow('claude print mode did not finish');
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

    await expect(
      repositoryWithToken(runner).runTriage({ model: 'm', prompt: 'p' }),
    ).rejects.toThrow('claude print mode exited with 1');
    expect(commandDirectory).toBeDefined();
    if (commandDirectory === undefined) throw new Error('cwd was not passed');
    expect(fs.existsSync(commandDirectory)).toBe(false);
  });

  it('throws without echoing the prompt when the process exits non-zero', async () => {
    const { runner } = runnerReturning({
      stdout: '',
      stderr: 'SECRET PROMPT TEXT',
      exitCode: 1,
    });
    await expect(
      repositoryWithToken(runner).runTriage({ model: 'm', prompt: 'p' }),
    ).rejects.toThrow('claude print mode exited with 1');
  });

  it('selects the provider token once and removes Anthropic API keys from the child env', async () => {
    const originalApiKey = process.env.ANTHROPIC_API_KEY;
    const originalAuthToken = process.env.ANTHROPIC_AUTH_TOKEN;
    process.env.ANTHROPIC_API_KEY = 'api-key-secret';
    process.env.ANTHROPIC_AUTH_TOKEN = 'auth-token-secret';
    try {
      const { runner, runCommand } = runnerReturning({
        stdout: JSON.stringify({ result: '{"judgements":[]}' }),
        stderr: '',
        exitCode: 0,
      });
      const { tokenProvider, selectToken } =
        tokenProviderReturning('TEST-OAUTH-TOKEN');
      await new ClaudeCliInboundTriageRepository(
        runner,
        tokenProvider,
      ).runTriage({ model: 'm', prompt: 'p' });
      expect(selectToken).toHaveBeenCalledTimes(1);
      const options = runCommand.mock.calls[0][2];
      expect(options?.env).not.toHaveProperty('ANTHROPIC_API_KEY');
      expect(options?.env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
      expect(options?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe('TEST-OAUTH-TOKEN');
      expect(options?.unsetEnvNames).toEqual([
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_AUTH_TOKEN',
      ]);
    } finally {
      if (originalApiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = originalApiKey;
      if (originalAuthToken === undefined)
        delete process.env.ANTHROPIC_AUTH_TOKEN;
      else process.env.ANTHROPIC_AUTH_TOKEN = originalAuthToken;
    }
  });

  it('withholds the token from process errors, provider errors, and console output', async () => {
    const token = 'TEST-OAUTH-TOKEN';
    const consoleSpies = [
      jest.spyOn(console, 'log').mockImplementation(() => undefined),
      jest.spyOn(console, 'error').mockImplementation(() => undefined),
      jest.spyOn(console, 'warn').mockImplementation(() => undefined),
    ];
    try {
      const { runner } = runnerReturning({
        stdout: '',
        stderr: `failed with ${token}`,
        exitCode: 1,
      });
      const { tokenProvider } = tokenProviderReturning(token);
      await expect(
        new ClaudeCliInboundTriageRepository(runner, tokenProvider).runTriage({
          model: 'm',
          prompt: 'p',
        }),
      ).rejects.not.toThrow(token);
      const throwingProvider: InboundTriageOauthTokenProvider = {
        selectToken: () => {
          throw new Error(`provider leaked ${token}`);
        },
      };
      await expect(
        new ClaudeCliInboundTriageRepository(
          runner,
          throwingProvider,
        ).runTriage({ model: 'm', prompt: 'p' }),
      ).rejects.not.toThrow(token);
      for (const spy of consoleSpies)
        expect(spy.mock.calls.flat().map(String).join(' ')).not.toContain(
          token,
        );
    } finally {
      for (const spy of consoleSpies) spy.mockRestore();
    }
  });

  it('does not write the selected token to disk', async () => {
    const writeFile = jest.spyOn(fs.promises, 'writeFile');
    try {
      const { runner } = runnerReturning({
        stdout: JSON.stringify({ result: '{"judgements":[]}' }),
        stderr: '',
        exitCode: 0,
      });
      await repositoryWithToken(runner).runTriage({ model: 'm', prompt: 'p' });
      expect(writeFile).not.toHaveBeenCalled();
      expect(fs.writeFileSync).not.toHaveBeenCalled();
      expect(fs.appendFileSync).not.toHaveBeenCalled();
    } finally {
      writeFile.mockRestore();
    }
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
printf '%s' '{"result":"{\"judgements\":[]}", "usage":{"input_tokens":3,"cache_creation_input_tokens":4,"cache_read_input_tokens":5,"output_tokens":6}}'
`,
    );
    fs.chmodSync(stubPath, 0o755);
    process.env.PATH = `${stubDirectory}${path.delimiter}${originalPath ?? ''}`;
    process.env.STUB_CWD_RECORD = recordPath;
    try {
      const reply = await new ClaudeCliInboundTriageRepository(
        new NodeLocalCommandRunner(),
        tokenProviderReturning('TEST-OAUTH-TOKEN').tokenProvider,
      ).runTriage({ model: 'claude-haiku-5-5', prompt: 'PROMPT' });
      const recordedDirectory = fs.readFileSync(recordPath, 'utf8').trim();
      expect(
        recordedDirectory.startsWith(path.join(os.tmpdir(), 'inbound-triage-')),
      ).toBe(true);
      expect(recordedDirectory).not.toBe(process.cwd());
      expect(fs.existsSync(recordedDirectory)).toBe(false);
      expect(reply).toEqual({
        rawText: '{"judgements":[]}',
        inputTokens: 12,
        outputTokens: 6,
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
  const errorDetailCases: Array<{
    name: string;
    cause: unknown;
    expectedMessage: string;
    tokenLike?: string;
  }> = [
    {
      name: 'Error cause',
      cause: new Error('selection failed'),
      expectedMessage:
        'inbound triage OAuth token could not be selected: selection failed',
    },
    {
      name: 'non-Error cause',
      cause: 'selection failed',
      expectedMessage:
        'inbound triage OAuth token could not be selected: unknown cause',
    },
    {
      name: 'Error cause with a token-like message',
      cause: new Error(
        'failed to read DISTINCTIVE-SECRET-TOKEN-VALUE-0123456789',
      ),
      expectedMessage:
        'inbound triage OAuth token could not be selected: failed to read [redacted]',
      tokenLike: 'DISTINCTIVE-SECRET-TOKEN-VALUE-0123456789',
    },
  ];

  it.each(errorDetailCases)(
    'preserves the $name message without exposing a token',
    async ({ cause, expectedMessage, tokenLike }) => {
      const tokenProvider: InboundTriageOauthTokenProvider = {
        selectToken: () => {
          throw cause;
        },
      };
      const attempt = new ClaudeCliInboundTriageRepository(
        runnerReturning({ stdout: '', stderr: '', exitCode: 0 }).runner,
        tokenProvider,
      ).runTriage({ model: 'm', prompt: 'p' });

      await expect(attempt).rejects.toThrow(expectedMessage);
      if (tokenLike) await expect(attempt).rejects.not.toThrow(tokenLike);
    },
  );

  it('does not expose a token when real triage selection rejects every token', async () => {
    const temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'triage-repository-'),
    );
    const token = 'DISTINCTIVE-TRIAGE-OAUTH-TOKEN';
    const tokenListPath = path.join(temporaryDirectory, 'tokens.json');
    const cacheDirectory = path.join(temporaryDirectory, 'cache');
    fs.mkdirSync(cacheDirectory);
    fs.writeFileSync(
      tokenListPath,
      JSON.stringify([{ name: 'rejected', token }]),
    );
    fs.writeFileSync(
      path.join(cacheDirectory, `${hashToken(token)}.json`),
      JSON.stringify({
        headers: {
          'anthropic-ratelimit-unified-status': 'allowed',
          'anthropic-ratelimit-unified-5h-status': 'rejected',
          'anthropic-ratelimit-unified-5h-reset': '1800003600',
          'anthropic-ratelimit-unified-7d-status': 'allowed',
          'anthropic-ratelimit-unified-7d-reset': '1800604800',
        },
      }),
    );
    const originalCacheDirectory = process.env.TDPM_RATELIMIT_CACHE_DIR;
    process.env.TDPM_RATELIMIT_CACHE_DIR = cacheDirectory;
    try {
      const repository = new ClaudeCliInboundTriageRepository(
        runnerReturning({ stdout: '', stderr: '', exitCode: 0 }).runner,
        new OauthTokenSelectForTriage(tokenListPath, () => 1_800_000_000),
      );
      await expect(
        repository.runTriage({ model: 'm', prompt: 'p' }),
      ).rejects.not.toThrow(token);
    } finally {
      if (originalCacheDirectory === undefined)
        delete process.env.TDPM_RATELIMIT_CACHE_DIR;
      else process.env.TDPM_RATELIMIT_CACHE_DIR = originalCacheDirectory;
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it('does not expose token-list contents when real triage selection cannot parse the list', async () => {
    const temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'triage-invalid-list-'),
    );
    const token = 'DISTINCTIVE-INVALID-LIST-TOKEN';
    const tokenListPath = path.join(temporaryDirectory, 'tokens.json');
    fs.writeFileSync(tokenListPath, `not-json-${token}`);
    try {
      const repository = new ClaudeCliInboundTriageRepository(
        runnerReturning({ stdout: '', stderr: '', exitCode: 0 }).runner,
        new OauthTokenSelectForTriage(tokenListPath, () => 1_800_000_000),
      );
      await expect(
        repository.runTriage({ model: 'm', prompt: 'p' }),
      ).rejects.not.toThrow(token);
    } finally {
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it('does not carry the prompt text from a failed process into the thrown error', async () => {
    const runner: LocalCommandRunner = {
      runCommand: async () => {
        throw new Error('Command failed: claude -p PROMPT-SECRET-TEXT');
      },
      spawnInteractive: () => undefined,
    };
    const attempt = repositoryWithToken(runner).runTriage({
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
      repositoryWithToken(runner).runTriage({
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
    await repositoryWithToken(runner).runTriage({
      model: 'm',
      prompt: 'a'.repeat(120000),
    });
    expect(runCommand).toHaveBeenCalledTimes(1);
  });
});
