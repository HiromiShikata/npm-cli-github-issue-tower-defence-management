import { mkdtemp, readdir } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, dirname, join } from 'path';
import {
  LocalCommandRunner,
  LocalCommandRunnerOptions,
} from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { IssueAttachmentUploadRequest } from '../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import {
  GithubUserAssetUploadPort,
  resolveGithubUserAssetContentType,
} from './GithubUserAssetUploader';
import {
  LocalCommandIssueAttachmentRepository,
  UPLOAD_RATE_LIMIT_RETRY_AFTER_MARKER,
} from './LocalCommandIssueAttachmentRepository';

const token = 'ghs_testtoken_value_0123456789';
const url = 'https://github.com/owner/repo/issues/7';
const bytes = (size: number): Uint8Array => new Uint8Array(size);

type RecordedCall = {
  program: string;
  args: string[];
  options?: LocalCommandRunnerOptions;
};

const createRunner = (result: {
  stdout: string;
  stderr: string;
  exitCode: number;
}) => {
  const calls: RecordedCall[] = [];
  const runner: LocalCommandRunner = {
    runCommand: async (program, args, options) => {
      calls.push({ program, args, options });
      if (args.includes('--output-format=jsonl') && result.exitCode === 0) {
        const filePaths = args
          .slice(0, -1)
          .filter((argument) => argument !== '--output-format=jsonl');
        return {
          ...result,
          stdout: filePaths
            .map((filePath) =>
              JSON.stringify({
                filePath,
                status: 'uploaded',
                markdown: `[${basename(filePath)}](https://assets/command)`,
              }),
            )
            .join('\n'),
        };
      }
      return result;
    },
    spawnInteractive: jest.fn(),
  };
  return { runner, calls };
};

const createRepository = async (
  runner: LocalCommandRunner,
  port: GithubUserAssetUploadPort | null = null,
  writeLogLine: (line: string) => void = jest.fn(),
  resolveToken: () => string = () => token,
) =>
  new LocalCommandIssueAttachmentRepository(
    runner,
    resolveToken,
    await mkdtemp(join(tmpdir(), 'official-attachment-test-')),
    writeLogLine,
    () => 1_000,
    100_000_000,
    port,
  );

const commandResult = (
  _filePath: string,
  markdown = '![attachment](https://assets/command)',
) => ({
  stdout: markdown,
  stderr: '',
  exitCode: 0,
});

const request = (
  fileName: string,
  content: Uint8Array,
): IssueAttachmentUploadRequest => ({
  issueOrPullRequestUrl: url,
  fileName,
  content,
});

describe('LocalCommandIssueAttachmentRepository official upload', () => {
  it.each([
    ['image.png', 10 * 1024 * 1024, true],
    ['image.png', 10 * 1024 * 1024 + 1, false],
    ['image.jpg', 1, true],
    ['image.jpeg', 1, true],
    ['image.gif', 1, true],
    ['image.webp', 1, true],
    ['image.svg', 1, true],
    ['video.mp4', 100 * 1000 * 1000, true],
    ['video.mov', 100 * 1000 * 1000, true],
    ['video.webm', 100 * 1000 * 1000, true],
    ['video.mp4', 100 * 1000 * 1000 + 1, true],
    ['file.pdf', 1, false],
    ['file.zip', 1, false],
    ['file.exe', 1, false],
  ])(
    'uses the official port exactly when the contract accepts %s at %s bytes',
    async (fileName, size, expectedOfficial) => {
      const command = createRunner(commandResult('/tmp/attachment.png'));
      const uploads: string[] = [];
      const port: GithubUserAssetUploadPort = {
        upload: async (value) => {
          uploads.push(value.fileName);
          return { status: 'uploaded', assetUrl: 'https://assets/official' };
        },
      };
      const repository = await createRepository(command.runner, port);
      await repository.uploadAttachment(request(fileName, bytes(size)));
      expect(uploads).toHaveLength(expectedOfficial ? 1 : 0);
      expect(command.calls).toHaveLength(expectedOfficial ? 0 : 1);
    },
  );

  it('returns image markdown from official success without running the command', async () => {
    const command = createRunner({ stdout: '', stderr: '', exitCode: 0 });
    const port: GithubUserAssetUploadPort = {
      upload: async () => ({
        status: 'uploaded',
        assetUrl: 'https://assets/image',
      }),
    };
    const repository = await createRepository(command.runner, port);
    expect(
      await repository.uploadAttachment(
        request('../../unsafe name.png', bytes(1)),
      ),
    ).toBe('![unsafe_name.png](https://assets/image)');
    expect(command.calls).toHaveLength(0);
  });

  it('returns video markdown from official success without running the command', async () => {
    const command = createRunner({ stdout: '', stderr: '', exitCode: 0 });
    const port: GithubUserAssetUploadPort = {
      upload: async () => ({
        status: 'uploaded',
        assetUrl: 'https://assets/video',
      }),
    };
    const repository = await createRepository(command.runner, port);
    expect(
      await repository.uploadAttachment(request('clip.mp4', bytes(1))),
    ).toBe('[clip.mp4](https://assets/video)');
    expect(command.calls).toHaveLength(0);
  });

  it('uses the unchanged command result when official upload is unavailable', async () => {
    const commandResponse = commandResult(
      '/tmp/attachment.png',
      '![attachment](https://assets/command)',
    );
    const officialRunner = createRunner(commandResponse);
    const commandOnlyRunner = createRunner(commandResponse);
    const port: GithubUserAssetUploadPort = {
      upload: async () => ({
        status: 'unavailable',
        reason: 'official down',
        retryNotBeforeEpochMs: null,
      }),
    };
    const officialRepository = await createRepository(
      officialRunner.runner,
      port,
    );
    const commandOnlyRepository = await createRepository(
      commandOnlyRunner.runner,
    );
    const input = request('photo.png', bytes(1));
    await expect(officialRepository.uploadAttachment(input)).resolves.toEqual(
      await commandOnlyRepository.uploadAttachment(input),
    );
    expect(officialRunner.calls).toHaveLength(1);
  });

  it('asks the port again after an unavailable outcome because the port owns the hold', async () => {
    const command = createRunner(commandResult('/tmp/attachment.png'));
    let calls = 0;
    const port: GithubUserAssetUploadPort = {
      upload: async () => {
        calls += 1;
        return {
          status: 'unavailable',
          reason: 'held',
          retryNotBeforeEpochMs: 9_000,
        };
      },
    };
    const repository = await createRepository(command.runner, port);
    await repository.uploadAttachment(request('photo.png', bytes(1)));
    await repository.uploadAttachment(request('photo.png', bytes(1)));
    expect(calls).toBe(2);
    expect(command.calls).toHaveLength(2);
  });

  it('does not let command rate limiting stop the official port for the next file', async () => {
    const command = createRunner({
      stdout: `${UPLOAD_RATE_LIMIT_RETRY_AFTER_MARKER}\t60`,
      stderr: 'HTTP 429',
      exitCode: 1,
    });
    const uploads: string[] = [];
    const port: GithubUserAssetUploadPort = {
      upload: async (value) => {
        uploads.push(value.fileName);
        return {
          status: 'unavailable',
          reason: 'official',
          retryNotBeforeEpochMs: null,
        };
      },
    };
    const repository = await createRepository(command.runner, port);
    await repository.uploadAttachment({
      issueOrPullRequestUrl: url,
      files: [
        { fileName: 'one.pdf', content: bytes(1) },
        { fileName: 'two.png', content: bytes(1) },
      ],
    });
    expect(uploads).toEqual(['two.png']);
  });

  it('keeps the command-only rate-limited result when both paths are unavailable', async () => {
    const commandResponse = {
      stdout: `${UPLOAD_RATE_LIMIT_RETRY_AFTER_MARKER}\t60`,
      stderr: 'HTTP 429',
      exitCode: 1,
    };
    const officialRunner = createRunner(commandResponse);
    const commandOnlyRunner = createRunner(commandResponse);
    const port: GithubUserAssetUploadPort = {
      upload: async () => ({
        status: 'unavailable',
        reason: 'official',
        retryNotBeforeEpochMs: 9_000,
      }),
    };
    const input: IssueAttachmentUploadRequest = {
      issueOrPullRequestUrl: url,
      files: [{ fileName: 'photo.png', content: bytes(1) }],
    };
    const officialRepository = await createRepository(
      officialRunner.runner,
      port,
    );
    const commandOnlyRepository = await createRepository(
      commandOnlyRunner.runner,
    );
    const officialResult = await officialRepository.uploadAttachment(input);
    const commandOnlyResult =
      await commandOnlyRepository.uploadAttachment(input);
    expect(officialResult).toEqual(commandOnlyResult);
    expect(officialResult).toEqual([
      expect.objectContaining({
        status: 'failed',
        rateLimited: true,
        retryNotBeforeEpochMs: 61_000,
      }),
    ]);
  });

  it('keeps mixed official and command results in request order', async () => {
    const command = createRunner(
      commandResult(
        '/tmp/attachment-0.txt',
        '[attachment](https://assets/command)',
      ),
    );
    const port: GithubUserAssetUploadPort = {
      upload: async () => ({
        status: 'uploaded',
        assetUrl: 'https://assets/official',
      }),
    };
    const repository = await createRepository(command.runner, port);
    const result = await repository.uploadAttachment({
      issueOrPullRequestUrl: url,
      files: [
        { fileName: 'photo.png', content: bytes(1) },
        { fileName: 'note.pdf', content: bytes(1) },
      ],
    });
    expect(result).toEqual([
      {
        fileName: 'photo.png',
        status: 'uploaded',
        markdown: '![photo.png](https://assets/official)',
      },
      {
        fileName: 'note.pdf',
        status: 'uploaded',
        markdown: '[note.pdf](https://assets/command)',
      },
    ]);
  });

  it('never writes the token in official or command failure logs', async () => {
    const lines: string[] = [];
    const command = createRunner({
      stdout: '',
      stderr: 'command failure',
      exitCode: 1,
    });
    const port: GithubUserAssetUploadPort = {
      upload: async () => ({
        status: 'unavailable',
        reason: `official ${token}`,
        retryNotBeforeEpochMs: null,
      }),
    };
    const repository = await createRepository(command.runner, port, (line) =>
      lines.push(line),
    );
    await expect(
      repository.uploadAttachment(request('photo.png', bytes(1))),
    ).rejects.toThrow();
    expect(lines.join('\n')).not.toContain(token);

    const commandOnly = createRunner({
      stdout: '',
      stderr: `command failure ${token}`,
      exitCode: 1,
    });
    const repositoryWithoutPort = await createRepository(
      commandOnly.runner,
      null,
      (line) => lines.push(line),
    );
    await expect(
      repositoryWithoutPort.uploadAttachment(request('note.pdf', bytes(1))),
    ).rejects.toThrow();
    expect(lines.join('\n')).not.toContain(token);
  });

  it('keeps the original runner error when token redaction fails', async () => {
    let tokenResolutionCount = 0;
    const runner: LocalCommandRunner = {
      runCommand: async () => {
        throw new Error('spawn failed');
      },
      spawnInteractive: jest.fn(),
    };
    const repository = await createRepository(runner, null, jest.fn(), () => {
      tokenResolutionCount += 1;
      if (tokenResolutionCount > 1) throw new Error('no token configured');
      return token;
    });

    const upload = repository.uploadAttachment(request('note.pdf', bytes(1)));
    await expect(upload).rejects.toThrow('spawn failed');
    await expect(upload).rejects.not.toThrow('no token configured');
  });

  it('does not insert redaction markers when the resolved token is empty', async () => {
    const command = createRunner({
      stdout: '',
      stderr: 'command failure',
      exitCode: 1,
    });
    const repository = await createRepository(
      command.runner,
      null,
      jest.fn(),
      () => '',
    );

    const upload = repository.uploadAttachment(request('note.pdf', bytes(1)));
    await expect(upload).rejects.toThrow(
      new Error(
        'upload-file-to-gh-issue failed with exit code 1: command failure',
      ),
    );
    await expect(upload).rejects.not.toThrow('[redacted]');
  });

  it('does not expose the token in the rethrown error, its cause, or its stack', async () => {
    const command = createRunner({
      stdout: '',
      stderr: `command failure ${token}`,
      exitCode: 1,
    });
    const repository = await createRepository(command.runner, null);

    const thrown: unknown = await repository
      .uploadAttachment(request('note.pdf', bytes(1)))
      .then(
        () => null,
        (error: unknown) => error,
      );

    if (!(thrown instanceof Error)) {
      throw new Error('expected the upload to reject with an Error');
    }
    expect(thrown.message).not.toContain(token);
    expect(String(thrown.cause)).not.toContain(token);
    expect(String(thrown.stack)).not.toContain(token);
  });

  it('keeps command-only behavior with the default null port', async () => {
    const commandResponse = commandResult('/tmp/attachment.png');
    const first = createRunner(commandResponse);
    const second = createRunner(commandResponse);
    const input = request('photo.png', bytes(1));
    const withDefault = await createRepository(first.runner);
    const commandOnly = await createRepository(second.runner);
    await expect(withDefault.uploadAttachment(input)).resolves.toEqual(
      await commandOnly.uploadAttachment(input),
    );
    const normalizeArgs = (args: string[]) => {
      const directory = dirname(args[0]);
      return args.map((argument) =>
        argument.startsWith(`${directory}/`)
          ? argument.replace(directory, '<dir>')
          : argument,
      );
    };
    expect(
      first.calls.map(({ program, args }) => ({
        program,
        args: normalizeArgs(args),
      })),
    ).toEqual(
      second.calls.map(({ program, args }) => ({
        program,
        args: normalizeArgs(args),
      })),
    );
    expect(
      await readdir(await mkdtemp(join(tmpdir(), 'official-cleanup-'))),
    ).toEqual([]);
  });

  it('passes sanitized name, token, content type, and bytes to the official port', async () => {
    const command = createRunner({ stdout: '', stderr: '', exitCode: 0 });
    let received:
      | {
          fileName: string;
          token: string;
          contentType: string;
          content: Uint8Array;
        }
      | undefined;
    const port: GithubUserAssetUploadPort = {
      upload: async (value) => {
        received = value;
        return { status: 'uploaded', assetUrl: 'https://assets/a' };
      },
    };
    const repository = await createRepository(command.runner, port);
    const content = new Uint8Array([3, 4]);
    await repository.uploadAttachment(request('../unsafe file.JPG', content));
    expect(received).toEqual({
      fileName: 'unsafe_file.JPG',
      token,
      contentType: 'image/jpeg',
      content,
    });
    expect(
      resolveGithubUserAssetContentType(
        received?.fileName ?? '',
        content.byteLength,
      ),
    ).toEqual({ contentType: 'image/jpeg', kind: 'image' });
  });
});
