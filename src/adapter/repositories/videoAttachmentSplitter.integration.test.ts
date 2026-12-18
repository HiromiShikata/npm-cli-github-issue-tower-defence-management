import { execFile } from 'child_process';
import { mkdtemp, readdir, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { NodeLocalCommandRunner } from './NodeLocalCommandRunner';
import {
  createFfmpegVideoSplitter,
  parseFfmpegDurationSeconds,
  videoPartMaxBytes,
} from './videoAttachmentSplitter';

const execFileAsync = promisify(execFile);

const LIMIT_BYTES = 40_000;
const PART_MAX_BYTES = videoPartMaxBytes(LIMIT_BYTES);
const SOURCE_FORMATS: {
  name: string;
  encodeArgs: string[];
  partExtension: string;
}[] = [
  {
    name: 'source.mp4',
    encodeArgs: ['-c:v', 'libx264', '-b:v', '120k', '-g', '25', '-c:a', 'aac'],
    partExtension: '.mp4',
  },
  {
    name: 'source.mov',
    encodeArgs: [
      '-c:v',
      'libx264',
      '-b:v',
      '120k',
      '-g',
      '25',
      '-c:a',
      'aac',
      '-timecode',
      '00:00:00:00',
    ],
    partExtension: '.mov',
  },
  {
    name: 'source-pcm.mov',
    encodeArgs: [
      '-c:v',
      'libx264',
      '-b:v',
      '120k',
      '-g',
      '25',
      '-ar',
      '8000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      '-timecode',
      '00:00:00:00',
    ],
    partExtension: '.mov',
  },
  {
    name: 'source.webm',
    encodeArgs: [
      '-c:v',
      'libvpx',
      '-b:v',
      '120k',
      '-g',
      '25',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-c:a',
      'libopus',
    ],
    partExtension: '.webm',
  },
];

describe('createFfmpegVideoSplitter with the real ffmpeg', () => {
  let root: string;
  const inputBytesByName = new Map<string, number>();

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'video-splitter-it-'));
    for (const format of SOURCE_FORMATS) {
      await execFileAsync('ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=duration=4:size=320x240:rate=25',
        '-f',
        'lavfi',
        '-i',
        'sine=duration=4',
        ...format.encodeArgs,
        '-y',
        join(root, format.name),
      ]);
      inputBytesByName.set(
        format.name,
        (await stat(join(root, format.name))).size,
      );
    }
  }, 300000);

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it.each(SOURCE_FORMATS)(
    'should split an oversized $name into parts that each fit the part budget, keep their container and keep the full duration',
    async ({ name, partExtension }) => {
      expect(inputBytesByName.get(name)).toBeGreaterThan(LIMIT_BYTES);
      const outputDirectory = await mkdtemp(join(root, 'parts-'));
      const splitter = createFfmpegVideoSplitter(new NodeLocalCommandRunner());

      const partPaths = await splitter({
        inputPath: join(root, name),
        outputDirectory,
        partMaxBytes: PART_MAX_BYTES,
      });

      expect(partPaths.length).toBeGreaterThanOrEqual(2);
      expect(await readdir(outputDirectory)).toHaveLength(partPaths.length);
      let totalSeconds = 0;
      for (const partPath of partPaths) {
        expect(partPath.endsWith(partExtension)).toBe(true);
        const partBytes = (await stat(partPath)).size;
        expect(partBytes).toBeGreaterThan(0);
        expect(partBytes).toBeLessThanOrEqual(PART_MAX_BYTES);
        const probe = await execFileAsync('ffmpeg', [
          '-hide_banner',
          '-i',
          partPath,
        ]).catch((error: { stderr: string }) => error);
        totalSeconds += parseFfmpegDurationSeconds(probe.stderr) ?? 0;
      }
      expect(totalSeconds).toBeGreaterThanOrEqual(3.5);
      expect(totalSeconds).toBeLessThanOrEqual(4.5);
    },
    120000,
  );

  it('should reject with the input path in the error when the input does not exist', async () => {
    const outputDirectory = await mkdtemp(join(root, 'missing-'));
    const splitter = createFfmpegVideoSplitter(new NodeLocalCommandRunner());

    await expect(
      splitter({
        inputPath: join(root, 'does-not-exist.mp4'),
        outputDirectory,
        partMaxBytes: PART_MAX_BYTES,
      }),
    ).rejects.toThrow(/does-not-exist\.mp4/);
  }, 120000);
});
