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

describe('createFfmpegVideoSplitter with the real ffmpeg', () => {
  const limitBytes = 40_000;
  const partMaxBytes = videoPartMaxBytes(limitBytes);
  let root: string;
  let inputPath: string;
  let inputBytes: number;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'video-splitter-it-'));
    inputPath = join(root, 'source.mp4');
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
      '-c:v',
      'libx264',
      '-b:v',
      '120k',
      '-g',
      '25',
      '-c:a',
      'aac',
      '-y',
      inputPath,
    ]);
    inputBytes = (await stat(inputPath)).size;
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('should split an oversized video into parts that each fit the part budget and keep the full duration', async () => {
    expect(inputBytes).toBeGreaterThan(limitBytes);
    const outputDirectory = await mkdtemp(join(root, 'parts-'));
    const splitter = createFfmpegVideoSplitter(new NodeLocalCommandRunner());

    const partPaths = await splitter({
      inputPath,
      outputDirectory,
      partMaxBytes,
    });

    expect(partPaths.length).toBeGreaterThanOrEqual(2);
    expect(await readdir(outputDirectory)).toHaveLength(partPaths.length);
    let totalSeconds = 0;
    for (const partPath of partPaths) {
      const partBytes = (await stat(partPath)).size;
      expect(partBytes).toBeGreaterThan(0);
      expect(partBytes).toBeLessThanOrEqual(partMaxBytes);
      const probe = await execFileAsync('ffmpeg', [
        '-hide_banner',
        '-i',
        partPath,
      ]).catch((error: { stderr: string }) => error);
      const seconds = parseFfmpegDurationSeconds(probe.stderr);
      expect(seconds).not.toBeNull();
      totalSeconds += seconds ?? 0;
    }
    expect(totalSeconds).toBeGreaterThanOrEqual(3.5);
    expect(totalSeconds).toBeLessThanOrEqual(4.5);
  }, 120000);

  it('should reject with the ffmpeg error when the input does not exist', async () => {
    const outputDirectory = await mkdtemp(join(root, 'missing-'));
    const splitter = createFfmpegVideoSplitter(new NodeLocalCommandRunner());

    await expect(
      splitter({
        inputPath: join(root, 'does-not-exist.mp4'),
        outputDirectory,
        partMaxBytes,
      }),
    ).rejects.toThrow(/does-not-exist\.mp4/);
  }, 120000);
});
