import fs from 'fs';
import os from 'os';
import path from 'path';
import type { InboundInterimReplyPending } from '../../domain/entities/inboundMessage/InboundInterimReply';
import { NodeFileInboundInterimReplyStateRepository } from './NodeFileInboundInterimReplyStateRepository';

let directory: string;
let filePath: string;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'interim-reply-'));
  filePath = path.join(directory, 'interim-reply-pending.json');
});

afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true });
});

const pending = (
  issueUrl: string,
  threadKey: string,
): InboundInterimReplyPending => ({
  issueUrl,
  threadKey,
  receivedAtIso: '2026-12-18T10:00:00Z',
  dueAtIso: '2026-12-18T13:00:00Z',
});

describe('NodeFileInboundInterimReplyStateRepository', () => {
  it('reads no pending entries when the state file does not exist yet', async () => {
    const repository = new NodeFileInboundInterimReplyStateRepository(filePath);
    await expect(repository.readPending()).resolves.toEqual([]);
  });

  it('writes entries that read back unchanged', async () => {
    const repository = new NodeFileInboundInterimReplyStateRepository(filePath);
    const entries = [
      pending('https://github.com/o/r/issues/12', 'spaces/A/threads/T1'),
      pending('https://github.com/o/r/issues/13', 'spaces/A/threads/T2'),
    ];
    await repository.writePending(entries);
    await expect(repository.readPending()).resolves.toEqual(entries);
  });

  it('replaces the whole pending list on each write', async () => {
    const repository = new NodeFileInboundInterimReplyStateRepository(filePath);
    await repository.writePending([
      pending('https://github.com/o/r/issues/12', 'T1'),
    ]);
    const replacement = [pending('https://github.com/o/r/issues/13', 'T2')];
    await repository.writePending(replacement);
    await expect(repository.readPending()).resolves.toEqual(replacement);
  });

  it('rejects a state file of an unexpected shape instead of reading no entries', async () => {
    fs.writeFileSync(filePath, JSON.stringify({ pending: 'not-a-list' }));
    const repository = new NodeFileInboundInterimReplyStateRepository(filePath);
    await expect(repository.readPending()).rejects.toThrow();
  });

  it('marks only the exact reservation and leaves a same-thread reservation with other dates alone', async () => {
    const repository = new NodeFileInboundInterimReplyStateRepository(filePath);
    const first = pending('https://github.com/o/r/issues/12', 'T1');
    const second = {
      ...first,
      receivedAtIso: '2026-12-18T12:00:00Z',
      dueAtIso: '2026-12-18T15:00:00Z',
    };
    await repository.writePending([first, second]);
    await repository.markNoticePosted(first, '2026-12-18T13:00:00Z');
    expect(await repository.readPending()).toEqual([
      { ...first, noticePostedAtIso: '2026-12-18T13:00:00Z' },
      second,
    ]);
  });
});
