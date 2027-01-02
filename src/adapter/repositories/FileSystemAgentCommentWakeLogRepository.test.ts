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

  const claim = (commentKey: string, atMs: number, issueUrl = ISSUE_URL) =>
    new FileSystemAgentCommentWakeLogRepository(filePath).claimWake({
      issueUrl,
      commentKey,
      atMs,
    });

  it('returns alreadyClaimed to a later process claiming the same comment of the same issue', async () => {
    expect(await claim('comment-1', NOW)).toEqual({ kind: 'claimed' });
    expect(await claim('comment-1', NOW + MINUTE)).toEqual({
      kind: 'alreadyClaimed',
    });
    expect(await claim('comment-1', NOW + MINUTE, OTHER_ISSUE_URL)).toEqual({
      kind: 'claimed',
    });
  });

  it('gives exactly one claim to concurrent processes claiming the same comment', async () => {
    const results = await Promise.all([
      claim('comment-1', NOW),
      claim('comment-1', NOW),
    ]);
    expect(results.map((result) => result.kind).sort()).toEqual([
      'alreadyClaimed',
      'claimed',
    ]);
  });

  it('allows only two of three concurrent claims of one issue', async () => {
    const results = await Promise.all([
      claim('comment-1', NOW),
      claim('comment-2', NOW),
      claim('comment-3', NOW),
    ]);
    expect(results.map((result) => result.kind).sort()).toEqual([
      'claimed',
      'claimed',
      'rateLimited',
    ]);
  });

  it('stops a third wake within 60 minutes and allows it again from the returned retry time', async () => {
    expect(await claim('comment-1', NOW)).toEqual({ kind: 'claimed' });
    expect(await claim('comment-2', NOW + 10 * MINUTE)).toEqual({
      kind: 'claimed',
    });

    const third = await claim('comment-3', NOW + 20 * MINUTE);
    if (third.kind !== 'rateLimited') throw new Error(`got ${third.kind}`);
    expect(third.retryAtMs).toBeGreaterThanOrEqual(NOW + 60 * MINUTE);
    expect(third.retryAtMs).toBeLessThanOrEqual(NOW + 60 * MINUTE + 1);
    expect(await claim('comment-3', third.retryAtMs - 1)).toEqual(third);
    expect(await claim('comment-3', third.retryAtMs)).toEqual({
      kind: 'claimed',
    });
  });

  it('lets a released claim be claimed again without counting against the limit', async () => {
    const repository = new FileSystemAgentCommentWakeLogRepository(filePath);
    await claim('comment-1', NOW);
    await claim('comment-2', NOW + MINUTE);
    await repository.releaseWake({
      issueUrl: ISSUE_URL,
      commentKey: 'comment-2',
    });

    expect(await claim('comment-2', NOW + 2 * MINUTE)).toEqual({
      kind: 'claimed',
    });
  });

  it('throws on a wake log file with an unexpected shape and keeps the file', async () => {
    const content = JSON.stringify({ wakes: [] });
    fs.writeFileSync(filePath, content);

    await expect(claim('comment-1', NOW)).rejects.toThrow(
      `agent comment wake log has an unexpected shape: ${filePath}`,
    );
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(content);
  });
});

describe('FileSystemAgentCommentWakeLogRepository.hasWake', () => {
  let directory: string;
  let filePath: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-log-has-test-'));
    filePath = path.join(directory, 'agent-comment-wake-log.json');
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('reports a claimed wake to a later process and only for the same issue and comment', async () => {
    await new FileSystemAgentCommentWakeLogRepository(filePath).claimWake({
      issueUrl: ISSUE_URL,
      commentKey: 'message:msg-1',
      atMs: NOW,
    });
    const later = new FileSystemAgentCommentWakeLogRepository(filePath);

    expect(
      await later.hasWake({ issueUrl: ISSUE_URL, commentKey: 'message:msg-1' }),
    ).toBe(true);
    expect(
      await later.hasWake({ issueUrl: ISSUE_URL, commentKey: 'message:msg-2' }),
    ).toBe(false);
    expect(
      await later.hasWake({
        issueUrl: OTHER_ISSUE_URL,
        commentKey: 'message:msg-1',
      }),
    ).toBe(false);
  });

  it('keeps a message claim past the wake window, so a reservation due later still sees it', async () => {
    const repository = new FileSystemAgentCommentWakeLogRepository(filePath);
    await repository.claimWake({
      issueUrl: ISSUE_URL,
      commentKey: 'message:msg-1',
      atMs: NOW,
    });
    await repository.claimWake({
      issueUrl: OTHER_ISSUE_URL,
      commentKey: 'message:msg-9',
      atMs: NOW + 61 * MINUTE,
    });

    expect(
      await new FileSystemAgentCommentWakeLogRepository(filePath).hasWake({
        issueUrl: ISSUE_URL,
        commentKey: 'message:msg-1',
      }),
    ).toBe(true);
  });

  it('keeps a message claim for as long as a reservation may still be pending, so it is still seen after 30 days', async () => {
    const repository = new FileSystemAgentCommentWakeLogRepository(filePath);
    await repository.claimWake({
      issueUrl: ISSUE_URL,
      commentKey: 'message:msg-1',
      atMs: NOW,
    });
    await repository.claimWake({
      issueUrl: OTHER_ISSUE_URL,
      commentKey: 'message:msg-9',
      atMs: NOW + 30 * 24 * 60 * MINUTE,
    });

    expect(
      await new FileSystemAgentCommentWakeLogRepository(filePath).hasWake({
        issueUrl: ISSUE_URL,
        commentKey: 'message:msg-1',
      }),
    ).toBe(true);
  });

  it('reports false when no wake log file exists yet', async () => {
    expect(
      await new FileSystemAgentCommentWakeLogRepository(filePath).hasWake({
        issueUrl: ISSUE_URL,
        commentKey: 'message:msg-1',
      }),
    ).toBe(false);
  });
});
