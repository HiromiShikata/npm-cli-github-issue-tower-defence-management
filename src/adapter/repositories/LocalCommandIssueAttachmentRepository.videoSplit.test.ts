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

const uploadedUrlOf = (onDiskName: string): string =>
  `https://github.com/user-attachments/assets/${onDiskName.replace(/[^a-z0-9]/gi, '-')}`;

const uploadedOutcome = (onDiskName: string): Outcome => ({
  status: 'uploaded',
  markdown: uploadedUrlOf(onDiskName),
});

const createHarness = async (options: {
  outcomeOf: (onDiskName: string) => Outcome;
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
      const filePaths = args.slice(1, -1);
      const lines = filePaths.map((filePath) => {
        const outcome = options.outcomeOf(basename(filePath));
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

const uploadedNamesOf = (
  uploadCall: { args: string[] } | undefined,
): string[] =>
  (uploadCall?.args ?? []).slice(1, -1).map((path) => basename(path));

describe('LocalCommandIssueAttachmentRepository oversized video split', () => {
  it('should split an oversized video, upload every part in order and return all part urls in the original result', async () => {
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
    expect(harness.uploadCalls).toHaveLength(1);
    expect(uploadedNamesOf(harness.uploadCalls[0])).toEqual([
      'attachment-0.mp4',
      'attachment-1.mp4',
    ]);
    expect(results).toEqual([
      {
        fileName: 'clip.mp4',
        status: 'uploaded',
        markdown: [
          uploadedUrlOf('attachment-0.mp4'),
          uploadedUrlOf('attachment-1.mp4'),
        ].join('\n'),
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

    expect(uploadedNamesOf(harness.uploadCalls[0])).toEqual([
      'attachment-0.png',
      'attachment-1.mp4',
      'attachment-2.mp4',
    ]);
    expect(results).toEqual([
      {
        fileName: 'shot.png',
        status: 'uploaded',
        markdown: uploadedUrlOf('attachment-0.png'),
      },
      {
        fileName: 'clip.mp4',
        status: 'uploaded',
        markdown: [
          uploadedUrlOf('attachment-1.mp4'),
          uploadedUrlOf('attachment-2.mp4'),
        ].join('\n'),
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
    expect(uploadedNamesOf(harness.uploadCalls[0])).toEqual([
      'attachment-0.mp4',
    ]);
    expect(results).toEqual([
      {
        fileName: 'small.mp4',
        status: 'uploaded',
        markdown: uploadedUrlOf('attachment-0.mp4'),
      },
    ]);
  });

  it('should report the failed part as a failed result of the original file and keep the other parts out of the markdown', async () => {
    const harness = await createHarness({
      outcomeOf: (onDiskName) =>
        onDiskName === 'attachment-1.mp4'
          ? { status: 'failed', error: PERMANENT_422 }
          : uploadedOutcome(onDiskName),
    });

    const results = await harness.repository.uploadAttachment({
      issueOrPullRequestUrl: URL_OF_ITEM,
      files: [oversizedClip],
    });

    expect(results).toEqual([
      {
        fileName: 'clip.mp4',
        status: 'failed',
        error: `part 2 of 2 failed: ${PERMANENT_422}`,
        permanent: true,
      },
    ]);
  });

  it('should carry the rate limit and its retry time of a failed part to the original file', async () => {
    const harness = await createHarness({
      stdoutPrefix: 'UPLOAD_RATE_LIMIT_RETRY_AFTER\t30\n',
      outcomeOf: (onDiskName) =>
        onDiskName === 'attachment-0.mp4'
          ? {
              status: 'failed',
              error: 'asset upload policy request failed with HTTP 429',
            }
          : uploadedOutcome(onDiskName),
    });

    const results = await harness.repository.uploadAttachment({
      issueOrPullRequestUrl: URL_OF_ITEM,
      files: [oversizedClip],
    });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      fileName: 'clip.mp4',
      status: 'failed',
      error:
        'part 1 of 2 failed: asset upload policy request failed with HTTP 429',
      permanent: false,
      rateLimited: true,
      retryNotBeforeEpochMs: 1_000_000 + 30_000,
    });
  });

  it('should return the joined part urls for the single file request', async () => {
    const harness = await createHarness({ outcomeOf: uploadedOutcome });

    const markdown = await harness.repository.uploadAttachment({
      issueOrPullRequestUrl: URL_OF_ITEM,
      fileName: oversizedClip.fileName,
      content: oversizedClip.content,
    });

    expect(markdown).toBe(
      [
        uploadedUrlOf('attachment-0.mp4'),
        uploadedUrlOf('attachment-1.mp4'),
      ].join('\n'),
    );
  });

  it('should throw with the failed part for the single file request', async () => {
    const harness = await createHarness({
      outcomeOf: (onDiskName) =>
        onDiskName === 'attachment-1.mp4'
          ? { status: 'failed', error: PERMANENT_422 }
          : uploadedOutcome(onDiskName),
    });

    await expect(
      harness.repository.uploadAttachment({
        issueOrPullRequestUrl: URL_OF_ITEM,
        fileName: oversizedClip.fileName,
        content: oversizedClip.content,
      }),
    ).rejects.toThrow(`part 2 of 2 failed: ${PERMANENT_422}`);
  });

  it('should reject with the split error and upload nothing when the split fails', async () => {
    const harness = await createHarness({
      outcomeOf: uploadedOutcome,
      splitError: new Error('ffmpeg split failed: no duration'),
    });

    await expect(
      harness.repository.uploadAttachment({
        issueOrPullRequestUrl: URL_OF_ITEM,
        files: [oversizedClip],
      }),
    ).rejects.toThrow('ffmpeg split failed: no duration');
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
