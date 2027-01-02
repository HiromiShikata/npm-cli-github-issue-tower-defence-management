import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NodeFileInboundCommentLock } from './NodeFileInboundCommentLock';

const NO_LIVE_PROCESS_PID = 2147483646;

describe('NodeFileInboundCommentLock', () => {
  let lockDirectoryPath: string;

  beforeEach(() => {
    lockDirectoryPath = fs.mkdtempSync(
      path.join(os.tmpdir(), 'inbound-comment-lock-'),
    );
  });

  afterEach(() => {
    fs.rmSync(lockDirectoryPath, { recursive: true, force: true });
  });

  it('runs two actions on the same key one after the other', async () => {
    const lock = new NodeFileInboundCommentLock(lockDirectoryPath);
    const events: string[] = [];
    const action = (name: string) => async () => {
      events.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      events.push(`end ${name}`);
      return name;
    };

    const results = await Promise.all([
      lock.withLock('issue-url', action('first')),
      lock.withLock('issue-url', action('second')),
    ]);

    expect(results).toEqual(['first', 'second']);
    expect(events).toHaveLength(4);
    const [firstStart, firstEnd, secondStart, secondEnd] = events;
    expect(firstStart.replace('start ', '')).toBe(firstEnd.replace('end ', ''));
    expect(secondStart.replace('start ', '')).toBe(
      secondEnd.replace('end ', ''),
    );
    expect(firstStart.replace('start ', '')).not.toBe(
      secondStart.replace('start ', ''),
    );
  });

  it('takes over a lock held by a process that is no longer alive', async () => {
    const lock = new NodeFileInboundCommentLock(lockDirectoryPath);
    const lockFilePath = path.join(
      lockDirectoryPath,
      `${crypto.createHash('sha256').update('issue-url').digest('hex')}.lock`,
    );
    fs.writeFileSync(lockFilePath, String(NO_LIVE_PROCESS_PID));

    const result = await lock.withLock('issue-url', async () => 'taken');

    expect(result).toBe('taken');
    expect(fs.existsSync(lockFilePath)).toBe(false);
  });

  it('releases the lock when the action fails', async () => {
    const lock = new NodeFileInboundCommentLock(lockDirectoryPath);

    await expect(
      lock.withLock('issue-url', async () => {
        throw new Error('action failed');
      }),
    ).rejects.toThrow('action failed');
    await expect(
      lock.withLock('issue-url', async () => 'released'),
    ).resolves.toBe('released');
  });
});
