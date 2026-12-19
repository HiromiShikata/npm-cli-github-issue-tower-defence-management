import {
  GITHUB_VIDEO_ATTACHMENT_LIMIT_BYTES,
  createFfmpegVideoSplitter,
  isOversizedVideoAttachment,
  parseFfmpegDurationSeconds,
  planFirstSegmentSeconds,
  videoPartFileName,
  videoPartMaxBytes,
} from './videoAttachmentSplitter';
import { mkdtemp, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join, basename } from 'path';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';

describe('GitHub video attachment limit', () => {
  it('should be 100 megabytes as GitHub documents for paid plans', () => {
    expect(GITHUB_VIDEO_ATTACHMENT_LIMIT_BYTES).toBe(100_000_000);
  });
});

describe('isOversizedVideoAttachment', () => {
  it.each([
    ['clip.mp4', 100_000_001, 100_000_000, true],
    ['clip.mp4', 100_000_000, 100_000_000, false],
    ['clip.mp4', 35_487_752, 100_000_000, false],
    ['CLIP.MOV', 100_000_001, 100_000_000, true],
    ['CLIP.webm', 100_000_001, 100_000_000, true],
    ['PXL_20261216_043919060.mp4', 105_844_528, 100_000_000, true],
    ['shot.png', 100_000_001, 100_000_000, false],
    ['archive.zip', 100_000_001, 100_000_000, false],
  ])(
    'should decide %s of %i bytes against limit %i as %s',
    (fileName, sizeBytes, limitBytes, expected) => {
      expect(isOversizedVideoAttachment(fileName, sizeBytes, limitBytes)).toBe(
        expected,
      );
    },
  );
});

describe('videoPartMaxBytes', () => {
  it.each([
    [100_000_000, 95_000_000],
    [40_000, 38_000],
    [1, 0],
  ])(
    'should keep parts under the limit %i with headroom as %i',
    (limit, expected) => {
      expect(videoPartMaxBytes(limit)).toBe(expected);
    },
  );
});

describe('parseFfmpegDurationSeconds', () => {
  it.each([
    ['  Duration: 00:00:44.24, start: 0.000000, bitrate: 19200 kb/s', 44.24],
    ['  Duration: 01:02:03.50, start: 0.000000', 3723.5],
    ['  Duration: 00:00:03.02, start: 0.000000', 3.02],
    ['  Duration: N/A, start: 0.000000', null],
    ['Input #0, mov,mp4 with no duration line', null],
  ])('should parse %j as %s', (stderr, expected) => {
    expect(parseFfmpegDurationSeconds(stderr)).toBe(expected);
  });
});

describe('planFirstSegmentSeconds', () => {
  it.each([
    [44.24, 105_844_528, 95_000_000, 31],
    [10, 1000, 95_000_000, 760_000],
    [1, 10_000_000_000, 95_000_000, 1],
  ])(
    'should plan segments of %i s for duration %s s, %i bytes, budget %i bytes',
    (duration, sizeBytes, partMaxBytes, expected) => {
      expect(planFirstSegmentSeconds(duration, sizeBytes, partMaxBytes)).toBe(
        expected,
      );
    },
  );
});

describe('videoPartFileName', () => {
  it.each([
    ['PXL_20261216_043919060.mp4', 1, 'PXL_20261216_043919060-part-1.mp4'],
    ['clip.MOV', 12, 'clip-part-12.mov'],
    ['clip.webm', 2, 'clip-part-2.webm'],
    ['noext', 2, 'noext-part-2.mp4'],
  ])('should name part %i of %s as %s', (fileName, partNumber, expected) => {
    expect(videoPartFileName(fileName, partNumber)).toBe(expected);
  });
});

describe('createFfmpegVideoSplitter part discovery', () => {
  it('lists ffmpeg parts in numeric order from zero', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'video-parts-'));
    try {
      await writeFile(join(directory, 'input.mp4'), Buffer.alloc(1));
      await writeFile(join(directory, 'part-001.mp4'), Buffer.alloc(1));
      await writeFile(join(directory, 'part-000.mp4'), Buffer.alloc(1));
      const runner: LocalCommandRunner = {
        runCommand: jest.fn(async (_program, args) => {
          if (args.includes('-i'))
            return { stdout: '', stderr: 'Duration: 00:01:00.00', exitCode: 0 };
          return { stdout: '', stderr: '', exitCode: 0 };
        }),
        spawnInteractive: jest.fn(),
      };
      const splitter = createFfmpegVideoSplitter(runner);
      await expect(
        splitter({
          inputPath: join(directory, 'input.mp4'),
          outputDirectory: directory,
          partMaxBytes: 2,
        }),
      ).resolves.toEqual([
        join(directory, 'part-000.mp4'),
        join(directory, 'part-001.mp4'),
      ]);
      expect(basename(join(directory, 'part-001.mp4'))).toBe('part-001.mp4');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects a split result with a missing numbered part', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'video-parts-missing-'));
    try {
      await writeFile(join(directory, 'input.mp4'), Buffer.alloc(1));
      await writeFile(join(directory, 'part-000.mp4'), Buffer.alloc(1));
      await writeFile(join(directory, 'part-002.mp4'), Buffer.alloc(1));
      const runner: LocalCommandRunner = {
        runCommand: jest.fn(async (_program, args) =>
          args.includes('-i')
            ? { stdout: '', stderr: 'Duration: 00:01:00.00', exitCode: 0 }
            : { stdout: '', stderr: '', exitCode: 0 },
        ),
        spawnInteractive: jest.fn(),
      };
      await expect(
        createFfmpegVideoSplitter(runner)({
          inputPath: join(directory, 'input.mp4'),
          outputDirectory: directory,
          partMaxBytes: 2,
        }),
      ).rejects.toThrow(/missing|part/i);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects split results that start at part 001 instead of part 000', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'video-parts-no-zero-'));
    try {
      await writeFile(join(directory, 'input.mp4'), Buffer.alloc(1));
      await writeFile(join(directory, 'part-001.mp4'), Buffer.alloc(1));
      await writeFile(join(directory, 'part-002.mp4'), Buffer.alloc(1));
      const runner: LocalCommandRunner = {
        runCommand: jest.fn(async (_program, args) =>
          args.includes('-i')
            ? { stdout: '', stderr: 'Duration: 00:01:00.00', exitCode: 0 }
            : { stdout: '', stderr: '', exitCode: 0 },
        ),
        spawnInteractive: jest.fn(),
      };
      await expect(
        createFfmpegVideoSplitter(runner)({
          inputPath: join(directory, 'input.mp4'),
          outputDirectory: directory,
          partMaxBytes: 2,
        }),
      ).rejects.toThrow('missing video part 0');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('returns contiguous ffmpeg parts numbered from zero in numeric order', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'video-parts-zero-'));
    try {
      await writeFile(join(directory, 'input.mp4'), Buffer.alloc(1));
      await writeFile(join(directory, 'part-000.mp4'), Buffer.alloc(1));
      await writeFile(join(directory, 'part-001.mp4'), Buffer.alloc(1));
      await writeFile(join(directory, 'part-002.mp4'), Buffer.alloc(1));
      const runner: LocalCommandRunner = {
        runCommand: jest.fn(async (_program, args) =>
          args.includes('-i')
            ? { stdout: '', stderr: 'Duration: 00:01:00.00', exitCode: 0 }
            : { stdout: '', stderr: '', exitCode: 0 },
        ),
        spawnInteractive: jest.fn(),
      };
      await expect(
        createFfmpegVideoSplitter(runner)({
          inputPath: join(directory, 'input.mp4'),
          outputDirectory: directory,
          partMaxBytes: 2,
        }),
      ).resolves.toEqual([
        join(directory, 'part-000.mp4'),
        join(directory, 'part-001.mp4'),
        join(directory, 'part-002.mp4'),
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects zero-numbered ffmpeg parts when a number is missing', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'video-parts-zero-missing-'),
    );
    try {
      await writeFile(join(directory, 'input.mp4'), Buffer.alloc(1));
      await writeFile(join(directory, 'part-000.mp4'), Buffer.alloc(1));
      await writeFile(join(directory, 'part-002.mp4'), Buffer.alloc(1));
      const runner: LocalCommandRunner = {
        runCommand: jest.fn(async (_program, args) =>
          args.includes('-i')
            ? { stdout: '', stderr: 'Duration: 00:01:00.00', exitCode: 0 }
            : { stdout: '', stderr: '', exitCode: 0 },
        ),
        spawnInteractive: jest.fn(),
      };
      await expect(
        createFfmpegVideoSplitter(runner)({
          inputPath: join(directory, 'input.mp4'),
          outputDirectory: directory,
          partMaxBytes: 2,
        }),
      ).rejects.toThrow('missing video part 1');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
