import { mkdtemp, readdir } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  LocalCommandRunner,
  LocalCommandRunnerOptions,
} from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  isPermanentAttachmentUploadFailure,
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
  it.each([
    ['Screenshot 2026.PNG', '.png'],
    ['payload.exe', ''],
    ['archive.zip', '.zip'],
    ['video.mp4', '.mp4'],
    ['video.mov', '.mov'],
    ['data.json', '.json'],
    ['notes.md', '.md'],
    ['readme.txt', '.txt'],
  ])('should preserve current behavior for %s', (fileName, expected) => {
    expect(resolveAttachmentExtension(fileName)).toBe(expected);
  });

  it.each([
    '.png',
    '.gif',
    '.jpg',
    '.jpeg',
    '.svg',
    '.mp4',
    '.mov',
    '.webm',
    '.pdf',
    '.docx',
    '.pptx',
    '.xlsx',
    '.xls',
    '.xlsm',
    '.odt',
    '.fodt',
    '.ods',
    '.fods',
    '.odp',
    '.fodp',
    '.odg',
    '.fodg',
    '.odf',
    '.rtf',
    '.doc',
    '.txt',
    '.md',
    '.copilotmd',
    '.csv',
    '.tsv',
    '.log',
    '.json',
    '.jsonc',
    '.c',
    '.cs',
    '.cpp',
    '.css',
    '.drawio',
    '.dmp',
    '.html',
    '.htm',
    '.java',
    '.js',
    '.ipynb',
    '.patch',
    '.php',
    '.cpuprofile',
    '.pdb',
    '.py',
    '.sh',
    '.sql',
    '.ts',
    '.tsx',
    '.xml',
    '.yaml',
    '.yml',
    '.debug',
    '.msg',
    '.eml',
    '.bmp',
    '.tif',
    '.tiff',
    '.mp3',
    '.wav',
    '.zip',
    '.gz',
    '.tgz',
  ])('should resolve GitHub-supported extension %s', (extension) => {
    expect(resolveAttachmentExtension(`file${extension}`)).toBe(extension);
  });

  it.each([
    ['archive.gz', '.gz'],
    ['archive.tgz', '.tgz'],
    ['backup.tar.gz', '.gz'],
    ['Archive.GZ', '.gz'],
  ])('should resolve compressed file %s to %s', (fileName, expected) => {
    expect(resolveAttachmentExtension(fileName)).toBe(expected);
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

  it('should stage a tarball with its supported gzip extension', async () => {
    const root = await mkdtemp(join(tmpdir(), 'attachment-test-root-'));
    const received: { program: string; args: string[] }[] = [];
    const runner: LocalCommandRunner = {
      runCommand: async (program, args) => {
        received.push({ program, args });
        return {
          stdout:
            '![build.tar.gz](https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555)\n',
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

    await repository.uploadAttachment({
      issueOrPullRequestUrl: 'https://github.com/owner/repo/issues/1',
      fileName: 'build.tar.gz',
      content: new Uint8Array([1, 2, 3]),
    });

    expect(received).toHaveLength(1);
    expect(received[0].program).toBe(UPLOAD_COMMAND);
    expect(received[0].args[0].endsWith('/attachment.gz')).toBe(true);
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
        {
          fileName: 'broken.png',
          status: 'failed',
          error: 'upload failed',
          permanent: false,
        },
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
        {
          fileName: 'missing.txt',
          status: 'failed',
          error: 'command stderr',
          permanent: false,
        },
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
          permanent: false,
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
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z console attachment upload failed: url=(\S+) file=(.+?) exitCode=(\d+) failureKind=(permanent|transient) error=(.*)$/;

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
      expect(match?.[5]).toBe(expectedError);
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
    expect(match?.[5]).toBe('json error');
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
        expect(match?.[5]).toBe(expectedError);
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
        /^\S+ console attachment upload failed: url=(\S+) file=(.+?) exitCode=(\S+) failureKind=(permanent|transient) error=(.*)$/.exec(
          line,
        ),
      );
      expect(matches.map((match) => match?.[2])).toEqual(expectedFiles);
      for (const match of matches) {
        expect(match?.[1]).toBe(ISSUE_URL);
        expect(match?.[3]).toBe('none');
        expect(match?.[5]).toBe('Command was killed with SIGTERM: timeout');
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

const POLICY_URL = 'https://github.com/upload/policies/assets';

const policyFailedText = (status: number): string =>
  `asset upload policy request to ${POLICY_URL} failed with HTTP ${status}`;

const classificationCases: {
  name: string;
  errorText: string;
  permanent: boolean;
}[] = [
  ...[400, 401, 403, 404, 413, 422].map((status) => ({
    name: `policy request failed with HTTP ${status}`,
    errorText: policyFailedText(status),
    permanent: true,
  })),
  {
    name: 'policy request failed with HTTP 499',
    errorText: policyFailedText(499),
    permanent: true,
  },
  {
    name: 'policy request variant sentence with HTTP status 422',
    errorText: `The asset upload policy request for ${POLICY_URL} failed with HTTP status 422.`,
    permanent: true,
  },
  {
    name: 'policy request variant sentence with HTTP status 429',
    errorText: `The asset upload policy request for ${POLICY_URL} failed with HTTP status 429.`,
    permanent: false,
  },
  {
    name: 'policy request variant sentence with HTTP status 500',
    errorText: `The asset upload policy request for ${POLICY_URL} failed with HTTP status 500.`,
    permanent: false,
  },
  {
    name: 'policy request rate-limited with HTTP 429',
    errorText: `asset upload policy request to ${POLICY_URL} was rate-limited (HTTP 429)`,
    permanent: false,
  },
  {
    name: 'policy request failed with HTTP 429 wording',
    errorText: policyFailedText(429),
    permanent: false,
  },
  {
    name: 'policy request failed with HTTP 408',
    errorText: policyFailedText(408),
    permanent: true,
  },
  {
    name: 'policy request failed with HTTP 500',
    errorText: policyFailedText(500),
    permanent: false,
  },
  {
    name: 'policy request failed with HTTP 502',
    errorText: policyFailedText(502),
    permanent: false,
  },
  {
    name: 'policy request failed with HTTP 503',
    errorText: policyFailedText(503),
    permanent: false,
  },
  {
    name: 'policy request failed with HTTP 399',
    errorText: policyFailedText(399),
    permanent: false,
  },
  {
    name: 'policy request failed with HTTP 600',
    errorText: policyFailedText(600),
    permanent: false,
  },
  {
    name: 'an attach-stage failure',
    errorText: 'attaching the file to the issue comment form failed',
    permanent: false,
  },
  {
    name: 'a timeout',
    errorText: 'Command was killed with SIGTERM: timeout',
    permanent: false,
  },
  {
    name: 'no per-file result',
    errorText:
      'no per-file result was reported by browser automation (node exit code 1)',
    permanent: false,
  },
  {
    name: 'a network change abort',
    errorText: 'page.goto: net::ERR_NETWORK_CHANGED at https://github.com/',
    permanent: false,
  },
  {
    name: 'an unrelated HTTP 422 text',
    errorText: 'comment request failed with HTTP 422',
    permanent: false,
  },
  { name: 'an empty text', errorText: '', permanent: false },
];

describe('isPermanentAttachmentUploadFailure', () => {
  it.each(classificationCases)(
    'classifies $name',
    ({ errorText, permanent }) => {
      expect(isPermanentAttachmentUploadFailure(errorText)).toBe(permanent);
    },
  );
});

describe('LocalCommandIssueAttachmentRepository failure classification', () => {
  const resolveGithubToken = (): string => 'default-token';
  const ISSUE_URL = 'https://github.com/acme/repo/issues/9';
  const CLASSIFIED_LOG_LINE_PATTERN =
    /^\S+ console attachment upload failed: url=(\S+) file=(.+?) exitCode=(\S+) failureKind=(permanent|transient) error=(.*)$/;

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

  it.each(classificationCases)(
    'marks a batch file failure for $name with its permanent flag and logs the failure kind',
    async ({ errorText, permanent }) => {
      const { repository, logLines } = await buildRepository({
        runCommand: async (_program, args) => ({
          stdout: JSON.stringify({
            filePath: args[1],
            status: 'failed',
            error: errorText,
          }),
          stderr: '',
          exitCode: 3,
        }),
        spawnInteractive: jest.fn(),
      });

      const results = await repository.uploadAttachment({
        issueOrPullRequestUrl: ISSUE_URL,
        files: [{ fileName: 'big.png', content: new Uint8Array([1]) }],
      });

      expect(results).toEqual([
        {
          fileName: 'big.png',
          status: 'failed',
          error: errorText.trim(),
          permanent,
          ...(errorText.includes('HTTP 429') ? { rateLimited: true } : {}),
        },
      ]);
      expect(logLines).toHaveLength(1);
      const match = CLASSIFIED_LOG_LINE_PATTERN.exec(logLines[0]);
      expect(match?.[2]).toBe('big.png');
      expect(match?.[3]).toBe('3');
      expect(match?.[4]).toBe(permanent ? 'permanent' : 'transient');
    },
  );

  it('classifies each file of one batch on its own and logs one classified line per failed file', async () => {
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
            {
              filePath: paths[1],
              status: 'failed',
              error: policyFailedText(422),
            },
            {
              filePath: paths[2],
              status: 'failed',
              error: `asset upload policy request to ${POLICY_URL} was rate-limited (HTTP 429)`,
            },
          ]
            .map((line) => JSON.stringify(line))
            .join('\n'),
          stderr: '',
          exitCode: 2,
        };
      },
      spawnInteractive: jest.fn(),
    });

    const results = await repository.uploadAttachment({
      issueOrPullRequestUrl: ISSUE_URL,
      files: [
        { fileName: 'ok.png', content: new Uint8Array([1]) },
        { fileName: 'huge.png', content: new Uint8Array([2]) },
        { fileName: 'limited.png', content: new Uint8Array([3]) },
      ],
    });

    expect(results).toEqual([
      {
        fileName: 'ok.png',
        status: 'uploaded',
        markdown: '![ok.png](https://github.com/user-attachments/a)',
      },
      {
        fileName: 'huge.png',
        status: 'failed',
        error: policyFailedText(422),
        permanent: true,
      },
      {
        fileName: 'limited.png',
        status: 'failed',
        error: `asset upload policy request to ${POLICY_URL} was rate-limited (HTTP 429)`,
        permanent: false,
        rateLimited: true,
      },
    ]);
    expect(
      logLines.map((line) => {
        const match = CLASSIFIED_LOG_LINE_PATTERN.exec(line);
        return [match?.[2], match?.[4]];
      }),
    ).toEqual([
      ['huge.png', 'permanent'],
      ['limited.png', 'transient'],
    ]);
  });

  it.each([
    {
      name: 'a permanent policy failure text on the stderr of a file without a record',
      stderr: `${policyFailedText(413)}\n`,
      permanent: false,
    },
    {
      name: 'a transient text on the stderr of a file without a record',
      stderr: 'something transient\n',
      permanent: false,
    },
  ])(
    'classifies the stderr fallback for $name',
    async ({ stderr, permanent }) => {
      const { repository, logLines } = await buildRepository({
        runCommand: async () => ({ stdout: '', stderr, exitCode: 1 }),
        spawnInteractive: jest.fn(),
      });

      const results = await repository.uploadAttachment({
        issueOrPullRequestUrl: ISSUE_URL,
        files: [{ fileName: 'a.png', content: new Uint8Array([1]) }],
      });

      expect(results).toEqual([
        {
          fileName: 'a.png',
          status: 'failed',
          error: stderr.trim(),
          permanent,
        },
      ]);
      expect(CLASSIFIED_LOG_LINE_PATTERN.exec(logLines[0])?.[4]).toBe(
        permanent ? 'permanent' : 'transient',
      );
    },
  );

  it('keeps a file without a record of its own transient when the stderr carries the policy failure text of another file', async () => {
    const { repository, logLines } = await buildRepository({
      runCommand: async (_program, args) => ({
        stdout: JSON.stringify({
          filePath: args[1],
          status: 'failed',
          error: policyFailedText(422),
        }),
        stderr: `${policyFailedText(422)}\n`,
        exitCode: 3,
      }),
      spawnInteractive: jest.fn(),
    });

    const results = await repository.uploadAttachment({
      issueOrPullRequestUrl: ISSUE_URL,
      files: [
        { fileName: 'a.png', content: new Uint8Array([1]) },
        { fileName: 'b.png', content: new Uint8Array([2]) },
      ],
    });

    expect(results).toEqual([
      {
        fileName: 'a.png',
        status: 'failed',
        error: policyFailedText(422),
        permanent: true,
      },
      {
        fileName: 'b.png',
        status: 'failed',
        error: policyFailedText(422),
        permanent: false,
      },
    ]);
    expect(
      logLines.map((line) => {
        const match = CLASSIFIED_LOG_LINE_PATTERN.exec(line);
        return [match?.[2], match?.[4]];
      }),
    ).toEqual([
      ['a.png', 'permanent'],
      ['b.png', 'transient'],
    ]);
  });

  it('classifies every file transient when no file has a record and the stderr carries a policy failure text', async () => {
    const { repository, logLines } = await buildRepository({
      runCommand: async () => ({
        stdout: '',
        stderr: `${policyFailedText(422)}\n`,
        exitCode: 3,
      }),
      spawnInteractive: jest.fn(),
    });

    const results = await repository.uploadAttachment({
      issueOrPullRequestUrl: ISSUE_URL,
      files: [
        { fileName: 'a.png', content: new Uint8Array([1]) },
        { fileName: 'b.png', content: new Uint8Array([2]) },
      ],
    });

    expect(results).toEqual([
      {
        fileName: 'a.png',
        status: 'failed',
        error: policyFailedText(422),
        permanent: false,
      },
      {
        fileName: 'b.png',
        status: 'failed',
        error: policyFailedText(422),
        permanent: false,
      },
    ]);
    expect(
      logLines.map((line) => CLASSIFIED_LOG_LINE_PATTERN.exec(line)?.[4]),
    ).toEqual(['transient', 'transient']);
  });

  it.each([
    {
      name: 'a permanent policy failure',
      stderr: policyFailedText(422),
      kind: 'permanent',
    },
    {
      name: 'a rate limit',
      stderr: `asset upload policy request to ${POLICY_URL} was rate-limited (HTTP 429)`,
      kind: 'transient',
    },
  ])(
    'logs the failure kind for the single path with $name',
    async ({ stderr, kind }) => {
      const { repository, logLines } = await buildRepository({
        runCommand: async () => ({ stdout: '', stderr, exitCode: 1 }),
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
      expect(CLASSIFIED_LOG_LINE_PATTERN.exec(logLines[0])?.[4]).toBe(kind);
      expect(CLASSIFIED_LOG_LINE_PATTERN.exec(logLines[0])?.[5]).toBe(stderr);
    },
  );

  it('logs a transient failure kind for the empty markdown output of the single path', async () => {
    const { repository, logLines } = await buildRepository({
      runCommand: async () => ({ stdout: '\n', stderr: '', exitCode: 0 }),
      spawnInteractive: jest.fn(),
    });

    await expect(
      repository.uploadAttachment({
        issueOrPullRequestUrl: ISSUE_URL,
        fileName: 'a.png',
        content: new Uint8Array([1]),
      }),
    ).rejects.toThrow(`${UPLOAD_COMMAND} returned no markdown`);

    expect(CLASSIFIED_LOG_LINE_PATTERN.exec(logLines[0])?.[4]).toBe(
      'transient',
    );
  });

  it('logs a transient failure kind for every file when the command runner rejects with a text that mentions a permanent policy failure only in a timeout', async () => {
    const { repository, logLines } = await buildRepository({
      runCommand: async () => {
        throw new Error('Command was killed with SIGTERM: timeout');
      },
      spawnInteractive: jest.fn(),
    });

    await expect(
      repository.uploadAttachment({
        issueOrPullRequestUrl: ISSUE_URL,
        files: [
          { fileName: 'a.png', content: new Uint8Array([1]) },
          { fileName: 'b.png', content: new Uint8Array([2]) },
        ],
      }),
    ).rejects.toThrow('timeout');

    expect(
      logLines.map((line) => CLASSIFIED_LOG_LINE_PATTERN.exec(line)?.[4]),
    ).toEqual(['transient', 'transient']);
  });

  it('logs the permanent failure kind for every file when the command runner rejects with a permanent policy failure text', async () => {
    const { repository, logLines } = await buildRepository({
      runCommand: async () => {
        throw new Error(policyFailedText(422));
      },
      spawnInteractive: jest.fn(),
    });

    await expect(
      repository.uploadAttachment({
        issueOrPullRequestUrl: ISSUE_URL,
        files: [
          { fileName: 'a.png', content: new Uint8Array([1]) },
          { fileName: 'b.png', content: new Uint8Array([2]) },
        ],
      }),
    ).rejects.toThrow('HTTP 422');

    expect(
      logLines.map((line) => CLASSIFIED_LOG_LINE_PATTERN.exec(line)?.[4]),
    ).toEqual(['permanent', 'permanent']);
  });
});

describe('LocalCommandIssueAttachmentRepository behavior kept by the failure classification', () => {
  const ISSUE_URL = 'https://github.com/acme/repo/issues/9';

  const runBatch = async (
    stdoutFor: (paths: string[]) => string,
    stderr: string,
    exitCode: number,
  ): Promise<{ results: unknown; logLines: string[] }> => {
    const root = await mkdtemp(join(tmpdir(), 'attachment-test-root-'));
    const logLines: string[] = [];
    const repository = new LocalCommandIssueAttachmentRepository(
      {
        runCommand: async (_program, args) => ({
          stdout: stdoutFor(args.slice(1, -1)),
          stderr,
          exitCode,
        }),
        spawnInteractive: jest.fn(),
      },
      () => 'default-token',
      root,
      (line) => logLines.push(line),
    );
    const results = await repository.uploadAttachment({
      issueOrPullRequestUrl: ISSUE_URL,
      files: [
        { fileName: 'first.png', content: new Uint8Array([1]) },
        { fileName: 'broken.png', content: new Uint8Array([2]) },
      ],
    });
    return { results, logLines };
  };

  it('keeps the file name, status and error text of each batch result and the markdown of an uploaded file', async () => {
    const { results } = await runBatch(
      (paths) =>
        [
          {
            filePath: paths[0],
            status: 'uploaded',
            markdown: '![attachment](https://github.com/user-attachments/a)',
          },
          { filePath: paths[1], status: 'failed', error: 'pinned reason' },
        ]
          .map((line) => JSON.stringify(line))
          .join('\n'),
      '',
      2,
    );

    expect(results).toMatchObject([
      {
        fileName: 'first.png',
        status: 'uploaded',
        markdown: '![first.png](https://github.com/user-attachments/a)',
      },
      { fileName: 'broken.png', status: 'failed', error: 'pinned reason' },
    ]);
  });

  it('keeps logging the time, url, file name, exit code and single line error text of a failed file', async () => {
    const { logLines } = await runBatch(
      () => '',
      'first line\nsecond line\n',
      4,
    );

    expect(logLines).toHaveLength(2);
    expect(logLines[1]).toMatch(
      new RegExp(
        `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z console attachment upload failed: url=${ISSUE_URL} file=broken\\.png exitCode=4 .*error=first line second line$`,
      ),
    );
  });

  it('keeps a rate-limited failed file transient with its error text and skips a non-JSON stdout line', async () => {
    const { results } = await runBatch(
      (paths) =>
        [
          'UPLOAD_RATE_LIMIT_RETRY_AFTER\t120',
          JSON.stringify({
            filePath: paths[0],
            status: 'uploaded',
            markdown: '![attachment](https://github.com/user-attachments/a)',
          }),
          JSON.stringify({
            filePath: paths[1],
            status: 'failed',
            error: 'rate-limited (HTTP 429)',
          }),
        ].join('\n'),
      'rate-limited (HTTP 429)',
      3,
    );

    expect(results).toMatchObject([
      { fileName: 'first.png', status: 'uploaded' },
      {
        fileName: 'broken.png',
        status: 'failed',
        error: 'rate-limited (HTTP 429)',
        permanent: false,
      },
    ]);
  });
});
