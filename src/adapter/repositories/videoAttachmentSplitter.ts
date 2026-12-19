import { readdir, rm, stat } from 'fs/promises';
import { join } from 'path';
import { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';

export const GITHUB_VIDEO_ATTACHMENT_LIMIT_BYTES = 100_000_000;

const PART_BUDGET_RATIO = 0.95;
const SEGMENT_BYTE_BUDGET_RATIO = 0.8;
const SPLIT_ATTEMPT_LIMIT = 6;
const FFMPEG_COMMAND_TIMEOUT_MS = 600000;
const SPLITTABLE_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.webm'];
const PART_FILE_NAME_PATTERN = /^part-(\d+)\.(mp4|mov|webm)$/;
const DURATION_PATTERN = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/;

export type VideoSplitRequest = {
  inputPath: string;
  outputDirectory: string;
  partMaxBytes: number;
};

export type VideoSplitter = (request: VideoSplitRequest) => Promise<string[]>;

export const isOversizedVideoAttachment = (
  fileName: string,
  sizeBytes: number,
  limitBytes: number,
): boolean =>
  sizeBytes > limitBytes &&
  SPLITTABLE_VIDEO_EXTENSIONS.some((extension) =>
    fileName.toLowerCase().endsWith(extension),
  );

export const videoPartMaxBytes = (limitBytes: number): number =>
  Math.floor(limitBytes * PART_BUDGET_RATIO);

export const parseFfmpegDurationSeconds = (
  ffmpegStderr: string,
): number | null => {
  const match = DURATION_PATTERN.exec(ffmpegStderr);
  if (match === null) {
    return null;
  }
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
};

export const planFirstSegmentSeconds = (
  durationSeconds: number,
  sizeBytes: number,
  partMaxBytes: number,
): number => {
  const bytesPerSecond = sizeBytes / durationSeconds;
  return Math.max(
    1,
    Math.floor((partMaxBytes / bytesPerSecond) * SEGMENT_BYTE_BUDGET_RATIO),
  );
};

export const partExtensionOf = (
  fileName: string,
): '.mp4' | '.mov' | '.webm' => {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.webm')) {
    return '.webm';
  }
  return lower.endsWith('.mov') ? '.mov' : '.mp4';
};

export const videoPartFileName = (
  fileName: string,
  partNumber: number,
): string =>
  `${fileName.replace(/\.[^.]*$/, '')}-part-${partNumber}${partExtensionOf(fileName)}`;

const removeParts = async (outputDirectory: string): Promise<void> => {
  for (const fileName of await readdir(outputDirectory)) {
    if (PART_FILE_NAME_PATTERN.test(fileName)) {
      await rm(join(outputDirectory, fileName));
    }
  }
};

const listParts = async (outputDirectory: string): Promise<string[]> =>
  (await readdir(outputDirectory))
    .filter((fileName) => PART_FILE_NAME_PATTERN.test(fileName))
    .sort(
      (left, right) =>
        Number(PART_FILE_NAME_PATTERN.exec(left)?.[1]) -
        Number(PART_FILE_NAME_PATTERN.exec(right)?.[1]),
    )
    .map((fileName) => join(outputDirectory, fileName));

const assertContiguousParts = (partPaths: string[]): void => {
  const firstPartNumber = Number(
    PART_FILE_NAME_PATTERN.exec(partPaths[0]?.split('/').pop() ?? '')?.[1],
  );
  for (const [index, partPath] of partPaths.entries()) {
    const partNumber = Number(
      PART_FILE_NAME_PATTERN.exec(partPath.split('/').pop() ?? '')?.[1],
    );
    const expectedPartNumber = firstPartNumber + index;
    if (partNumber !== expectedPartNumber)
      throw new Error(`missing video part ${expectedPartNumber}`);
  }
};

export const createFfmpegVideoSplitter =
  (
    runner: LocalCommandRunner,
    ffmpegProgram: string = 'ffmpeg',
  ): VideoSplitter =>
  async ({ inputPath, outputDirectory, partMaxBytes }) => {
    const probe = await runner.runCommand(
      ffmpegProgram,
      ['-hide_banner', '-i', inputPath],
      {
        timeout: FFMPEG_COMMAND_TIMEOUT_MS,
        killSignal: 'SIGTERM',
        killProcessGroup: true,
      },
    );
    const durationSeconds = parseFfmpegDurationSeconds(probe.stderr);
    if (durationSeconds === null || durationSeconds <= 0) {
      throw new Error(
        `cannot read the duration of ${inputPath}: ${probe.stderr.trim()}`,
      );
    }
    const sizeBytes = (await stat(inputPath)).size;
    const partExtension = partExtensionOf(inputPath);
    let segmentSeconds = planFirstSegmentSeconds(
      durationSeconds,
      sizeBytes,
      partMaxBytes,
    );
    for (let attempt = 1; attempt <= SPLIT_ATTEMPT_LIMIT; attempt++) {
      if (attempt > 1) await removeParts(outputDirectory);
      const split = await runner.runCommand(
        ffmpegProgram,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-i',
          inputPath,
          '-map',
          '0:v',
          '-map',
          '0:a?',
          '-c',
          'copy',
          '-f',
          'segment',
          '-segment_time',
          String(segmentSeconds),
          '-reset_timestamps',
          '1',
          '-segment_format',
          partExtension.slice(1),
          join(outputDirectory, `part-%03d${partExtension}`),
        ],
        {
          timeout: FFMPEG_COMMAND_TIMEOUT_MS,
          killSignal: 'SIGTERM',
          killProcessGroup: true,
        },
      );
      if (split.exitCode !== 0) {
        throw new Error(
          `ffmpeg split failed for ${inputPath} with exit code ${split.exitCode}: ${split.stderr.trim()}`,
        );
      }
      const parts = await listParts(outputDirectory);
      assertContiguousParts(parts);
      const partSizes = await Promise.all(
        parts.map(async (partPath) => (await stat(partPath)).size),
      );
      if (
        parts.length > 0 &&
        partSizes.every((partBytes) => partBytes <= partMaxBytes)
      ) {
        return parts;
      }
      if (segmentSeconds === 1) {
        break;
      }
      segmentSeconds = Math.max(1, Math.floor(segmentSeconds / 2));
    }
    throw new Error(
      `cannot split ${inputPath} into parts of at most ${partMaxBytes} bytes`,
    );
  };
