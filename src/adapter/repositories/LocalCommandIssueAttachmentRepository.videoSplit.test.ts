import { mkdtemp, readdir, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import {
  LocalCommandRunner,
  LocalCommandRunnerOptions,
} from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import { LocalCommandIssueAttachmentRepository } from './LocalCommandIssueAttachmentRepository';
import { VideoSplitter } from './videoAttachmentSplitter';

const URL_OF_ITEM = 'https://github.com/HiromiShikata/example/issues/1';
const LIMIT_BYTES = 100;
const PART_MAX_BYTES = 95;
const PERMANENT_422 =
  'asset upload policy request to https://github.com/upload/policies/assets failed with HTTP 422';

type Outcome =
  | { status: 'uploaded'; markdown: string }
  | { status: 'failed'; error: string };

const uploadedUrlOfCall = (callNumber: number): string =>
  `https://github.com/user-attachments/assets/call-${callNumber}`;

const uploadedOutcome = (callNumber: number): Outcome => ({
  status: 'uploaded',
  markdown: uploadedUrlOfCall(callNumber),
});

const createHarness = async (options: {
  outcomeOf: (callNumber: number) => Outcome;
  stdoutPrefix?: string;
  splitError?: Error;
  partSizes?: number[];
}) => {
  const root = await mkdtemp(join(tmpdir(), 'video-split-repo-'));
  const uploadCalls: { args: string[]; options?: LocalCommandRunnerOptions }[] =
    [];
  const splitCalls: { inputPath: string; partMaxBytes: number }[] = [];
  const runner: LocalCommandRunner = {
    runCommand: async (_program, args, commandOptions) => {
      uploadCalls.push({ args, options: commandOptions });
      const callNumber = uploadCalls.length;
      const filePaths = args.slice(1, -1);
      const lines = filePaths.map((filePath) => {
        const outcome = options.outcomeOf(callNumber);
        return outcome.status === 'uploaded'
          ? JSON.stringify({
              filePath,
              status: 'uploaded',
              markdown: outcome.markdown,
            })
          : JSON.stringify({
              filePath,
              status: 'failed',
              error: outcome.error,
            });
      });
      return {
        stdout: `${options.stdoutPrefix ?? ''}${lines.join('\n')}\n`,
        stderr: '',
        exitCode: 0,
      };
    },
    spawnInteractive: jest.fn(),
  };
  const splitVideo: VideoSplitter = async ({
    inputPath,
    outputDirectory,
    partMaxBytes,
  }) => {
    splitCalls.push({ inputPath, partMaxBytes });
    if (options.splitError !== undefined) {
      throw options.splitError;
    }
    const sizes = options.partSizes ?? [60, 60];
    const paths: string[] = [];
    for (const [index, size] of sizes.entries()) {
      const partPath = join(outputDirectory, `part-${index + 1}.mp4`);
      await writeFile(partPath, Buffer.alloc(size, index + 1));
      paths.push(partPath);
    }
    return paths;
  };
  const repository = new LocalCommandIssueAttachmentRepository(
    runner,
    () => 'token',
    root,
    () => undefined,
    () => 1_000_000,
    LIMIT_BYTES,
    splitVideo,
  );
  return { root, repository, uploadCalls, splitCalls };
};

const oversizedClip = {
  fileName: 'clip.mp4',
  content: Buffer.alloc(150, 7),
};

const uploadedNamesOf = (uploadCall: { args: string[] }): string[] =>
  uploadCall.args.slice(1, -1).map((path) => basename(path));

describe('LocalCommandIssueAttachmentRepository oversized video split', () => {
  it('returns a per-video failure for a missing part and continues with later videos', async () => {
    const root = await mkdtemp(join(tmpdir(), 'video-split-missing-part-'));
    let splitCount = 0;
    const runner: LocalCommandRunner = {
      runCommand: async (_program, args) => ({
        stdout: `${JSON.stringify({ filePath: args[1], status: 'uploaded', markdown: 'uploaded' })}\n`,
        stderr: '',
        exitCode: 0,
      }),
      spawnInteractive: jest.fn(),
    };
    const repository = new LocalCommandIssueAttachmentRepository(
      runner,
      () => 'token',
      root,
      () => undefined,
      () => 1_000_000,
      LIMIT_BYTES,
      async ({ outputDirectory }) => {
        splitCount += 1;
        if (splitCount === 1) return [join(outputDirectory, 'missing.mp4')];
        const part = join(outputDirectory, 'part-1.mp4');
        await writeFile(part, Buffer.alloc(1));
        return [part];
      },
    );

    await expect(
      repository.uploadAttachment({
        issueOrPullRequestUrl: URL_OF_ITEM,
        files: [
          oversizedClip,
          { fileName: 'later.mp4', content: Buffer.alloc(150, 8) },
        ],
      }),
    ).resolves.toEqual([
      expect.objectContaining({ fileName: 'clip.mp4', status: 'failed' }),
      expect.objectContaining({ fileName: 'later.mp4', status: 'uploaded' }),
    ]);
  });
  it('should split an oversized video and upload each part in its own invocation, returning every part url in order', async () => {
    const harness = await createHarness({ outcomeOf: uploadedOutcome });

    const results = await harness.repository.uploadAttachment({
      issueOrPullRequestUrl: URL_OF_ITEM,
      files: [oversizedClip],
    });

    expect(
      harness.splitCalls.map((call) => ({
        inputName: basename(call.inputPath),
        partMaxBytes: call.partMaxBytes,
      })),
    ).toEqual([{ inputName: 'source-0.mp4', partMaxBytes: PART_MAX_BYTES }]);
    expect(harness.uploadCalls.map(uploadedNamesOf)).toEqual([
      ['attachment-0.mp4'],
      ['attachment-0.mp4'],
    ]);
    expect(results).toEqual([
      {
        fileName: 'clip.mp4',
        status: 'uploaded',
        markdown: [uploadedUrlOfCall(1), uploadedUrlOfCall(2)].join('\n'),
      },
    ]);
  });

  it('should keep the result of a small file in the same batch beside the split video', async () => {
    const harness = await createHarness({ outcomeOf: uploadedOutcome });

    const results = await harness.repository.uploadAttachment({
      issueOrPullRequestUrl: URL_OF_ITEM,
      files: [
        { fileName: 'shot.png', content: Buffer.alloc(10, 1) },
        oversizedClip,
      ],
    });

    expect(harness.uploadCalls.map(uploadedNamesOf)).toEqual([
      ['attachment-0.png'],
      ['attachment-0.mp4'],
      ['attachment-0.mp4'],
    ]);
    expect(results).toEqual([
      {
        fileName: 'shot.png',
        status: 'uploaded',
        markdown: uploadedUrlOfCall(1),
      },
      {
        fileName: 'clip.mp4',
        status: 'uploaded',
        markdown: [uploadedUrlOfCall(2), uploadedUrlOfCall(3)].join('\n'),
      },
    ]);
  });

  it('should not split a video at or under the limit', async () => {
    const harness = await createHarness({ outcomeOf: uploadedOutcome });

    const results = await harness.repository.uploadAttachment({
      issueOrPullRequestUrl: URL_OF_ITEM,
      files: [{ fileName: 'small.mp4', content: Buffer.alloc(LIMIT_BYTES, 3) }],
    });

    expect(harness.splitCalls).toEqual([]);
    expect(harness.uploadCalls.map(uploadedNamesOf)).toEqual([
      ['attachment-0.mp4'],
    ]);
    expect(results).toEqual([
      {
        fileName: 'small.mp4',
        status: 'uploaded',
        markdown: uploadedUrlOfCall(1),
      },
    ]);
  });

  it('should fail the original file at the first failed part and not upload the parts after it', async () => {
    const harness = await createHarness({
      partSizes: [60, 60, 60],
      outcomeOf: (callNumber) =>
        callNumber === 2
          ? { status: 'failed', error: PERMANENT_422 }
          : uploadedOutcome(callNumber),
    });

    const results = await harness.repository.uploadAttachment({
      issueOrPullRequestUrl: URL_OF_ITEM,
      files: [oversizedClip],
    });

    expect(harness.uploadCalls).toHaveLength(2);
    expect(results).toEqual([
      {
        fileName: 'clip.mp4',
        status: 'failed',
        error: `part 2 of 3 failed: ${PERMANENT_422}`,
        permanent: true,
      },
    ]);
  });

  it('should carry the rate limit and its retry time of a failed part to the original file', async () => {
    const harness = await createHarness({
      stdoutPrefix: 'UPLOAD_RATE_LIMIT_RETRY_AFTER\t30\n',
      outcomeOf: (callNumber) =>
        callNumber === 1
          ? {
              status: 'failed',
              error: 'asset upload policy request failed with HTTP 429',
            }
          : uploadedOutcome(callNumber),
    });

    const results = await harness.repository.uploadAttachment({
      issueOrPullRequestUrl: URL_OF_ITEM,
      files: [oversizedClip],
    });

    expect(results).toEqual([
      {
        fileName: 'clip.mp4',
        status: 'failed',
        error:
          'part 1 of 2 failed: asset upload policy request failed with HTTP 429',
        permanent: false,
        rateLimited: true,
        retryNotBeforeEpochMs: 1_000_000 + 30_000,
      },
    ]);
  });

  it('should return the joined part urls for the single file request', async () => {
    const harness = await createHarness({ outcomeOf: uploadedOutcome });

    const markdown = await harness.repository.uploadAttachment({
      issueOrPullRequestUrl: URL_OF_ITEM,
      fileName: oversizedClip.fileName,
      content: oversizedClip.content,
    });

    expect(markdown).toBe(
      [uploadedUrlOfCall(1), uploadedUrlOfCall(2)].join('\n'),
    );
  });

  it('should throw with the failed part for the single file request', async () => {
    const harness = await createHarness({
      outcomeOf: (callNumber) =>
        callNumber === 2
          ? { status: 'failed', error: PERMANENT_422 }
          : uploadedOutcome(callNumber),
    });

    await expect(
      harness.repository.uploadAttachment({
        issueOrPullRequestUrl: URL_OF_ITEM,
        fileName: oversizedClip.fileName,
        content: oversizedClip.content,
      }),
    ).rejects.toThrow(`part 2 of 2 failed: ${PERMANENT_422}`);
  });

  it('should fail only the video whose split failed and still upload the other files of the batch', async () => {
    const harness = await createHarness({
      outcomeOf: uploadedOutcome,
      splitError: new Error('ffmpeg split failed: no duration'),
    });

    const results = await harness.repository.uploadAttachment({
      issueOrPullRequestUrl: URL_OF_ITEM,
      files: [
        { fileName: 'shot.png', content: Buffer.alloc(10, 1) },
        oversizedClip,
      ],
    });

    expect(harness.uploadCalls.map(uploadedNamesOf)).toEqual([
      ['attachment-0.png'],
    ]);
    expect(results).toEqual([
      {
        fileName: 'shot.png',
        status: 'uploaded',
        markdown: uploadedUrlOfCall(1),
      },
      {
        fileName: 'clip.mp4',
        status: 'failed',
        error: 'video split failed: ffmpeg split failed: no duration',
        permanent: false,
      },
    ]);
  });

  it('should throw with the split error for the single file request when the split fails', async () => {
    const harness = await createHarness({
      outcomeOf: uploadedOutcome,
      splitError: new Error('ffmpeg split failed: no duration'),
    });

    await expect(
      harness.repository.uploadAttachment({
        issueOrPullRequestUrl: URL_OF_ITEM,
        fileName: oversizedClip.fileName,
        content: oversizedClip.content,
      }),
    ).rejects.toThrow('video split failed: ffmpeg split failed: no duration');
    expect(harness.uploadCalls).toEqual([]);
  });

  it('should remove the split working directory after the upload', async () => {
    const harness = await createHarness({ outcomeOf: uploadedOutcome });

    await harness.repository.uploadAttachment({
      issueOrPullRequestUrl: URL_OF_ITEM,
      files: [oversizedClip],
    });

    expect(await readdir(harness.root)).toEqual([]);
  });
});
