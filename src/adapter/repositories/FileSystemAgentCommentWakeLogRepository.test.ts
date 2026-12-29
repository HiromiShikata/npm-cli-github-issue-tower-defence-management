import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileSystemAgentCommentWakeLogRepository } from './FileSystemAgentCommentWakeLogRepository';

const MINUTE = 60_000;
const NOW = Date.parse('2026-12-29T12:00:00Z');
const ISSUE_URL = 'https://github.com/example-org/example-repo/issues/1';
const OTHER_ISSUE_URL = 'https://github.com/example-org/example-repo/issues/2';

describe('FileSystemAgentCommentWakeLogRepository', () => {
  let directory: string;
  let filePath: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-log-test-'));
    filePath = path.join(directory, 'agent-comment-wake-log.json');
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('returns no wakes when the file does not exist yet', async () => {
    const repository = new FileSystemAgentCommentWakeLogRepository(filePath);
    expect(
      await repository.recentWakeTimesMs(ISSUE_URL, NOW - 60 * MINUTE),
    ).toEqual([]);
  });

  it('keeps recorded wakes visible to a new instance, as a later process would see them', async () => {
    await new FileSystemAgentCommentWakeLogRepository(filePath).recordWake(
      ISSUE_URL,
      NOW - 20 * MINUTE,
    );
    await new FileSystemAgentCommentWakeLogRepository(filePath).recordWake(
      ISSUE_URL,
      NOW - 5 * MINUTE,
    );
    const later = new FileSystemAgentCommentWakeLogRepository(filePath);
    expect(await later.recentWakeTimesMs(ISSUE_URL, NOW - 60 * MINUTE)).toEqual(
      [NOW - 20 * MINUTE, NOW - 5 * MINUTE],
    );
    expect(
      await later.recentWakeTimesMs(OTHER_ISSUE_URL, NOW - 60 * MINUTE),
    ).toEqual([]);
  });

  it('filters out wakes before the requested time and drops them when recording', async () => {
    const repository = new FileSystemAgentCommentWakeLogRepository(filePath);
    await repository.recordWake(ISSUE_URL, NOW - 3 * 60 * MINUTE);
    await repository.recordWake(ISSUE_URL, NOW - 10 * MINUTE);
    expect(
      await repository.recentWakeTimesMs(ISSUE_URL, NOW - 60 * MINUTE),
    ).toEqual([NOW - 10 * MINUTE]);
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8'))).toEqual({
      wakes: { [ISSUE_URL]: [NOW - 10 * MINUTE] },
    });
  });
});
