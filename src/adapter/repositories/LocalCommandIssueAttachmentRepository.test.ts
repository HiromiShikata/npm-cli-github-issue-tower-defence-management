import { mkdtemp, readdir } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  LocalCommandRunner,
  LocalCommandRunnerOptions,
} from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  LocalCommandIssueAttachmentRepository,
  relabelAttachmentMarkdown,
  resolveAttachmentExtension,
  sanitizeAttachmentFileName,
  UPLOAD_COMMAND,
} from './LocalCommandIssueAttachmentRepository';

describe('sanitizeAttachmentFileName', () => {
  it('should keep a safe file name unchanged', () => {
    expect(sanitizeAttachmentFileName('screenshot.png')).toBe('screenshot.png');
  });

  it('should drop directory components and replace unsafe characters', () => {
    expect(sanitizeAttachmentFileName('../../etc/pass wd;rm.png')).toBe(
      'pass_wd_rm.png',
    );
  });

  it('should fall back to a default name when nothing safe remains', () => {
    expect(sanitizeAttachmentFileName('')).toBe('attachment');
  });
});

describe('resolveAttachmentExtension', () => {
  it('should return the matching allowed extension', () => {
    expect(resolveAttachmentExtension('Screenshot 2026.PNG')).toBe('.png');
  });

  it('should return an empty extension for an unlisted one', () => {
    expect(resolveAttachmentExtension('payload.sh')).toBe('');
  });
});

describe('relabelAttachmentMarkdown', () => {
  it('should replace the label of an image markdown', () => {
    expect(
      relabelAttachmentMarkdown(
        '![attachment](https://example.com/a)',
        'shot.png',
      ),
    ).toBe('![shot.png](https://example.com/a)');
  });

  it('should replace the label of a link markdown', () => {
    expect(
      relabelAttachmentMarkdown(
        '[attachment](https://example.com/a)',
        'note.md',
      ),
    ).toBe('[note.md](https://example.com/a)');
  });

  it('should keep unexpected output unchanged', () => {
    expect(relabelAttachmentMarkdown('unexpected output', 'shot.png')).toBe(
      'unexpected output',
    );
  });
});

describe('LocalCommandIssueAttachmentRepository', () => {
  const resolveGithubToken = (): string => 'default-token';

  it('should run the upload command with the github token resolved for the item url', async () => {
    const root = await mkdtemp(join(tmpdir(), 'attachment-test-root-'));
    const received: {
      args: string[];
      options: LocalCommandRunnerOptions | undefined;
    }[] = [];
    const runner: LocalCommandRunner = {
      runCommand: async (_program, args, options) => {
        received.push({ args, options });
        return {
          stdout:
            '![attachment](https://github.com/user-attachments/assets/66666666-7777-8888-9999-000000000000)\n',
          stderr: '',
          exitCode: 0,
        };
      },
      spawnInteractive: jest.fn(),
    };
    const repository = new LocalCommandIssueAttachmentRepository(
      runner,
      (issueOrPullRequestUrl) =>
        issueOrPullRequestUrl.startsWith('https://github.com/acme/')
          ? 'acme-token'
          : 'other-token',
      root,
    );

    await repository.uploadAttachment({
      issueOrPullRequestUrl: 'https://github.com/acme/repo/issues/7',
      fileName: 'screenshot.png',
      content: new Uint8Array([1]),
    });

    expect(received).toHaveLength(1);
    expect(received[0].options?.env).toEqual({
      GH_TOKEN: 'acme-token',
      GH_UPLOAD_SKIP_RECORDED_RATE_LIMIT_WAIT: '1',
    });
  });

  it('should upload the written file and return the markdown the command printed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'attachment-test-root-'));
    const received: { program: string; args: string[] }[] = [];
    const runner: LocalCommandRunner = {
      runCommand: async (program, args) => {
        received.push({ program, args });
        return {
          stdout:
            '![screenshot](https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555)\n',
          stderr: '',
          exitCode: 0,
        };
      },
      spawnInteractive: jest.fn(),
    };
    const repository = new LocalCommandIssueAttachmentRepository(
      runner,
      resolveGithubToken,
      root,
    );

    const markdown = await repository.uploadAttachment({
      issueOrPullRequestUrl: 'https://github.com/owner/repo/issues/1',
      fileName: 'screenshot.png',
      content: new Uint8Array([1, 2, 3]),
    });

    expect(markdown).toBe(
      '![screenshot.png](https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555)',
    );
    expect(received).toHaveLength(1);
    expect(received[0].program).toBe(UPLOAD_COMMAND);
    expect(received[0].args[0].endsWith('/attachment.png')).toBe(true);
    expect(received[0].args[1]).toBe('https://github.com/owner/repo/issues/1');
    expect(await readdir(root)).toEqual([]);
  });

  it('should run the batch upload command with the github token and the skip-recorded-rate-limit-wait flag in its env', async () => {
    const root = await mkdtemp(join(tmpdir(), 'attachment-test-root-'));
    let receivedOptions: LocalCommandRunnerOptions | undefined;
    const runner: LocalCommandRunner = {
      runCommand: async (_program, _args, options) => {
        receivedOptions = options;
        return { stdout: '', stderr: '', exitCode: 0 };
      },
      spawnInteractive: jest.fn(),
    };
    const repository = new LocalCommandIssueAttachmentRepository(
      runner,
      resolveGithubToken,
      root,
    );

    await repository.uploadAttachment({
      issueOrPullRequestUrl: 'https://github.com/owner/repo/issues/1',
      files: [
        { fileName: 'first.png', content: new Uint8Array([1]) },
        { fileName: 'second.png', content: new Uint8Array([2]) },
      ],
    });

    expect(receivedOptions?.env).toEqual({
      GH_TOKEN: 'default-token',
      GH_UPLOAD_SKIP_RECORDED_RATE_LIMIT_WAIT: '1',
    });
  });

  it('should give a batch upload a server backstop after the command deadline', async () => {
    const root = await mkdtemp(join(tmpdir(), 'attachment-test-root-'));
    let receivedOptions: LocalCommandRunnerOptions | undefined;
    const runner: LocalCommandRunner = {
      runCommand: async (_program, _args, options) => {
        receivedOptions = options;
        return { stdout: '', stderr: '', exitCode: 0 };
      },
      spawnInteractive: jest.fn(),
    };
    const repository = new LocalCommandIssueAttachmentRepository(
      runner,
      resolveGithubToken,
      root,
    );

    await repository.uploadAttachment({
      issueOrPullRequestUrl: 'https://github.com/owner/repo/issues/1',
      files: [
        { fileName: 'first.png', content: new Uint8Array([1]) },
        { fileName: 'second.png', content: new Uint8Array([2]) },
      ],
    });

    expect(receivedOptions?.timeout).toBe(330000);
    expect(receivedOptions?.timeout).toBeGreaterThan(300000);
  });

  it('should throw with the command stderr when the upload command fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'attachment-test-root-'));
    const runner: LocalCommandRunner = {
      runCommand: async () => ({
        stdout: '',
        stderr: 'Error: No GitHub web session is available\n',
        exitCode: 1,
      }),
      spawnInteractive: jest.fn(),
    };
    const repository = new LocalCommandIssueAttachmentRepository(
      runner,
      resolveGithubToken,
      root,
    );

    await expect(
      repository.uploadAttachment({
        issueOrPullRequestUrl: 'https://github.com/owner/repo/issues/1',
        fileName: 'screenshot.png',
        content: new Uint8Array([1]),
      }),
    ).rejects.toThrow(
      `${UPLOAD_COMMAND} failed with exit code 1: Error: No GitHub web session is available`,
    );
    expect(await readdir(root)).toEqual([]);
  });

  it('should throw when the upload command prints no markdown', async () => {
    const root = await mkdtemp(join(tmpdir(), 'attachment-test-root-'));
    const runner: LocalCommandRunner = {
      runCommand: async () => ({ stdout: '\n', stderr: '', exitCode: 0 }),
      spawnInteractive: jest.fn(),
    };
    const repository = new LocalCommandIssueAttachmentRepository(
      runner,
      resolveGithubToken,
      root,
    );

    await expect(
      repository.uploadAttachment({
        issueOrPullRequestUrl: 'https://github.com/owner/repo/issues/1',
        fileName: 'screenshot.png',
        content: new Uint8Array([1]),
      }),
    ).rejects.toThrow(`${UPLOAD_COMMAND} returned no markdown`);
  });

  it.each([
    {
      name: 'maps uploaded and failed JSONL records independently',
      fileNames: ['first.png', 'broken.png', 'last.txt'],
      exitCode: 0,
      output: (paths: string[]) =>
        [
          {
            filePath: paths[0],
            status: 'uploaded',
            url: 'https://github.com/user-attachments/first',
            markdown:
              '![attachment](https://github.com/user-attachments/first)',
          },
          {
            filePath: paths[1],
            status: 'failed',
            error: 'upload failed',
          },
          {
            filePath: paths[2],
            status: 'uploaded',
            url: 'https://github.com/user-attachments/last',
            markdown: '[attachment](https://github.com/user-attachments/last)',
          },
        ]
          .map((line) => JSON.stringify(line))
          .join('\n'),
      stderr: '',
      expected: [
        {
          fileName: 'first.png',
          status: 'uploaded',
          markdown: '![first.png](https://github.com/user-attachments/first)',
        },
        { fileName: 'broken.png', status: 'failed', error: 'upload failed' },
        {
          fileName: 'last.txt',
          status: 'uploaded',
          markdown: '[last.txt](https://github.com/user-attachments/last)',
        },
      ],
    },
    {
      name: 'uses command stderr for a file with no JSONL record',
      fileNames: ['first.png', 'missing.txt'],
      exitCode: 0,
      output: (paths: string[]) =>
        JSON.stringify({
          filePath: paths[0],
          status: 'uploaded',
          url: 'https://github.com/user-attachments/first',
          markdown: '![attachment](https://github.com/user-attachments/first)',
        }),
      stderr: 'command stderr\n',
      expected: [
        {
          fileName: 'first.png',
          status: 'uploaded',
          markdown: '![first.png](https://github.com/user-attachments/first)',
        },
        { fileName: 'missing.txt', status: 'failed', error: 'command stderr' },
      ],
    },
    {
      name: 'keeps reported successes when the command exits non-zero',
      fileNames: ['first.png', 'second.txt'],
      exitCode: 3,
      output: (paths: string[]) =>
        paths
          .map((filePath) =>
            JSON.stringify({
              filePath,
              status: 'uploaded',
              url: `https://github.com/user-attachments/${filePath}`,
              markdown:
                '![attachment](https://github.com/user-attachments/all)',
            }),
          )
          .join('\n'),
      stderr: 'policy failure\n',
      expected: [
        {
          fileName: 'first.png',
          status: 'uploaded',
          markdown: '![first.png](https://github.com/user-attachments/all)',
        },
        {
          fileName: 'second.txt',
          status: 'uploaded',
          markdown: '![second.png](https://github.com/user-attachments/all)',
        },
      ],
    },
    {
      name: 'keeps an uploaded file and the reported error after a partial non-zero exit',
      fileNames: ['first.png', 'broken.png'],
      exitCode: 1,
      output: (paths: string[]) =>
        [
          {
            filePath: paths[0],
            status: 'uploaded',
            markdown:
              '![attachment](https://github.com/user-attachments/first)',
          },
          {
            filePath: paths[1],
            status: 'failed',
            error: 'distinctive partial upload failure',
          },
        ]
          .map((line) => JSON.stringify(line))
          .join('\n'),
      stderr: 'command stopped after partial upload\n',
      expected: [
        {
          fileName: 'first.png',
          status: 'uploaded',
          markdown: '![first.png](https://github.com/user-attachments/first)',
        },
        {
          fileName: 'broken.png',
          status: 'failed',
          error: 'distinctive partial upload failure',
        },
      ],
    },
  ])('$name', async ({ exitCode, output, stderr, expected, fileNames }) => {
    const root = await mkdtemp(join(tmpdir(), 'attachment-test-root-'));
    const calls: { program: string; args: string[] }[] = [];
    const runner: LocalCommandRunner = {
      runCommand: async (program, args) => {
        calls.push({ program, args });
        return {
          stdout: output(args.slice(1, -1)),
          stderr,
          exitCode,
        };
      },
      spawnInteractive: jest.fn(),
    };
    const repository = new LocalCommandIssueAttachmentRepository(
      runner,
      resolveGithubToken,
      root,
    );

    const actual = await repository.uploadAttachment({
      issueOrPullRequestUrl: 'https://github.com/owner/repo/issues/1',
      files: fileNames.map((fileName, index) => ({
        fileName,
        content: new Uint8Array([index + 1]),
      })),
    });

    expect(actual).toEqual(expected);
    expect(calls).toHaveLength(1);
    expect(calls[0].program).toBe(UPLOAD_COMMAND);
    expect(calls[0].args[0]).toBe('--output-format=jsonl');
    expect(calls[0].args.at(-1)).toBe('https://github.com/owner/repo/issues/1');
    expect(calls[0].args.slice(1, -1)).toHaveLength(fileNames.length);
    expect(
      calls[0].args
        .slice(1, -1)
        .map((filePath) => (filePath.endsWith('.txt') ? '.txt' : '.png')),
    ).toEqual(
      fileNames.map((fileName) =>
        fileName.endsWith('.txt') ? '.txt' : '.png',
      ),
    );
  });
});

describe('LocalCommandIssueAttachmentRepository failure log', () => {
  const resolveGithubToken = (): string => 'default-token';
  const ISSUE_URL = 'https://github.com/acme/repo/issues/9';
  const LOG_LINE_PATTERN =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z console attachment upload failed: url=(\S+) file=(.+?) exitCode=(\d+) error=(.*)$/;

  const buildRepository = async (
    runner: LocalCommandRunner,
  ): Promise<{
    repository: LocalCommandIssueAttachmentRepository;
    logLines: string[];
  }> => {
    const root = await mkdtemp(join(tmpdir(), 'attachment-test-root-'));
    const logLines: string[] = [];
    return {
      repository: new LocalCommandIssueAttachmentRepository(
        runner,
        resolveGithubToken,
        root,
        (line) => logLines.push(line),
      ),
      logLines,
    };
  };

  it.each([
    {
      name: 'a non-zero exit code with stderr',
      result: {
        stdout: '',
        stderr:
          '  The asset upload policy request for https://github.com/acme/repo/issues/9 was rate-limited (HTTP 429)  \n',
        exitCode: 1,
      },
      expectedExitCode: '1',
      expectedError:
        'The asset upload policy request for https://github.com/acme/repo/issues/9 was rate-limited (HTTP 429)',
    },
    {
      name: 'an empty markdown output',
      result: { stdout: '\n', stderr: '', exitCode: 0 },
      expectedExitCode: '0',
      expectedError: `${UPLOAD_COMMAND} returned no markdown`,
    },
  ])(
    'should log one line and still throw for the single path with $name',
    async ({ result, expectedExitCode, expectedError }) => {
      const { repository, logLines } = await buildRepository({
        runCommand: async () => result,
        spawnInteractive: jest.fn(),
      });

      await expect(
        repository.uploadAttachment({
          issueOrPullRequestUrl: ISSUE_URL,
          fileName: 'Screen Shot.png',
          content: new Uint8Array([1]),
        }),
      ).rejects.toThrow(UPLOAD_COMMAND);

      expect(logLines).toHaveLength(1);
      const match = LOG_LINE_PATTERN.exec(logLines[0]);
      expect(match).not.toBeNull();
      expect(match?.[1]).toBe(ISSUE_URL);
      expect(match?.[2]).toBe('Screen Shot.png');
      expect(match?.[3]).toBe(expectedExitCode);
      expect(match?.[4]).toBe(expectedError);
    },
  );

  it('should not log anything when the single path uploads', async () => {
    const { repository, logLines } = await buildRepository({
      runCommand: async () => ({
        stdout: '![attachment](https://github.com/user-attachments/assets/a)\n',
        stderr: '',
        exitCode: 0,
      }),
      spawnInteractive: jest.fn(),
    });

    await repository.uploadAttachment({
      issueOrPullRequestUrl: ISSUE_URL,
      fileName: 'ok.png',
      content: new Uint8Array([1]),
    });

    expect(logLines).toEqual([]);
  });

  it('should log one line per failed file for the batch path and none for uploaded files', async () => {
    const { repository, logLines } = await buildRepository({
      runCommand: async (_program, args) => {
        const paths = args.slice(1, -1);
        return {
          stdout: [
            {
              filePath: paths[0],
              status: 'uploaded',
              markdown: '![attachment](https://github.com/user-attachments/a)',
            },
            { filePath: paths[1], status: 'failed', error: ' json error ' },
          ]
            .map((line) => JSON.stringify(line))
            .join('\n'),
          stderr: 'ignored stderr',
          exitCode: 2,
        };
      },
      spawnInteractive: jest.fn(),
    });

    await repository.uploadAttachment({
      issueOrPullRequestUrl: ISSUE_URL,
      files: [
        { fileName: 'first.png', content: new Uint8Array([1]) },
        { fileName: 'broken.png', content: new Uint8Array([2]) },
      ],
    });

    expect(logLines).toHaveLength(1);
    const match = LOG_LINE_PATTERN.exec(logLines[0]);
    expect(match?.[1]).toBe(ISSUE_URL);
    expect(match?.[2]).toBe('broken.png');
    expect(match?.[3]).toBe('2');
    expect(match?.[4]).toBe('json error');
  });

  it.each([
    {
      name: 'a file with no JSONL record falls back to the trimmed stderr',
      stdout: '',
      stderr: ' command stderr \n',
      exitCode: 1,
      expectedError: 'command stderr',
    },
    {
      name: 'a file with no JSONL record and no stderr falls back to the exit code text',
      stdout: '',
      stderr: '',
      exitCode: 3,
      expectedError: `${UPLOAD_COMMAND} failed with exit code 3`,
    },
  ])(
    'should log every file for the batch path when $name',
    async ({ stdout, stderr, exitCode, expectedError }) => {
      const { repository, logLines } = await buildRepository({
        runCommand: async () => ({ stdout, stderr, exitCode }),
        spawnInteractive: jest.fn(),
      });

      const results = await repository.uploadAttachment({
        issueOrPullRequestUrl: ISSUE_URL,
        files: [
          { fileName: 'a.png', content: new Uint8Array([1]) },
          { fileName: 'b.txt', content: new Uint8Array([2]) },
        ],
      });

      expect(Array.isArray(results)).toBe(true);
      expect(logLines).toHaveLength(2);
      const matches = logLines.map((line) => LOG_LINE_PATTERN.exec(line));
      expect(matches.map((match) => match?.[2])).toEqual(['a.png', 'b.txt']);
      for (const match of matches) {
        expect(match?.[1]).toBe(ISSUE_URL);
        expect(match?.[3]).toBe(String(exitCode));
        expect(match?.[4]).toBe(expectedError);
      }
    },
  );

  it.each([
    {
      name: 'the single path',
      request: {
        issueOrPullRequestUrl: ISSUE_URL,
        fileName: 'timeout.png',
        content: new Uint8Array([1]),
      },
      expectedFiles: ['timeout.png'],
    },
    {
      name: 'the batch path',
      request: {
        issueOrPullRequestUrl: ISSUE_URL,
        files: [
          { fileName: 'a.png', content: new Uint8Array([1]) },
          { fileName: 'b.png', content: new Uint8Array([2]) },
        ],
      },
      expectedFiles: ['a.png', 'b.png'],
    },
  ])(
    'should log every file and rethrow when the command runner rejects on $name',
    async ({ request, expectedFiles }) => {
      const { repository, logLines } = await buildRepository({
        runCommand: async () => {
          throw new Error('Command was killed with SIGTERM: timeout');
        },
        spawnInteractive: jest.fn(),
      });

      await expect(repository.uploadAttachment(request)).rejects.toThrow(
        'Command was killed with SIGTERM: timeout',
      );

      expect(logLines).toHaveLength(expectedFiles.length);
      const matches = logLines.map((line) =>
        /^\S+ console attachment upload failed: url=(\S+) file=(.+?) exitCode=(\S+) error=(.*)$/.exec(
          line,
        ),
      );
      expect(matches.map((match) => match?.[2])).toEqual(expectedFiles);
      for (const match of matches) {
        expect(match?.[1]).toBe(ISSUE_URL);
        expect(match?.[3]).toBe('none');
        expect(match?.[4]).toBe('Command was killed with SIGTERM: timeout');
      }
    },
  );

  it('should keep a multi-line error text on one log line', async () => {
    const { repository, logLines } = await buildRepository({
      runCommand: async () => ({
        stdout: '',
        stderr: 'first line\r\n  second line\nthird line\n',
        exitCode: 1,
      }),
      spawnInteractive: jest.fn(),
    });

    await expect(
      repository.uploadAttachment({
        issueOrPullRequestUrl: ISSUE_URL,
        fileName: 'a.png',
        content: new Uint8Array([1]),
      }),
    ).rejects.toThrow(UPLOAD_COMMAND);

    expect(logLines).toHaveLength(1);
    expect(logLines[0]).not.toMatch(/[\r\n]/);
    expect(logLines[0]).toContain('error=first line second line third line');
  });
});
