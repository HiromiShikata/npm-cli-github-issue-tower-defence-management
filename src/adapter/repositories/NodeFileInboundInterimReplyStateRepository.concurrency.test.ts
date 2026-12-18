import fs from 'fs';
import os from 'os';
import path from 'path';
import type { InboundInterimReplyPending } from '../../domain/entities/inboundMessage/InboundInterimReply';
import { NodeFileInboundInterimReplyStateRepository } from './NodeFileInboundInterimReplyStateRepository';

let directory: string;
let filePath: string;

beforeEach(async () => {
  directory = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'interim-reply-concurrency-'),
  );
  filePath = path.join(directory, 'interim-reply-pending.json');
});

afterEach(async () => {
  await fs.promises.rm(directory, { recursive: true, force: true });
});

const reservation = (
  issueUrl: string,
  threadKey: string,
  receivedAtIso = '2026-12-18T10:00:00Z',
  dueAtIso = '2026-12-18T13:00:00Z',
): InboundInterimReplyPending => ({
  issueUrl,
  threadKey,
  receivedAtIso,
  dueAtIso,
});

const keyOf = (entry: InboundInterimReplyPending): string =>
  `${entry.issueUrl}|${entry.threadKey}|${entry.receivedAtIso}|${entry.dueAtIso}`;

describe('NodeFileInboundInterimReplyStateRepository concurrent operations', () => {
  const cases: {
    name: string;
    existing: InboundInterimReplyPending[];
    upserted: InboundInterimReplyPending[];
    removed: InboundInterimReplyPending[];
    expected: InboundInterimReplyPending[];
  }[] = [
    {
      name: 'keeps both reservations upserted concurrently for different issues',
      existing: [],
      upserted: [
        reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T1'),
        reservation('https://github.com/o/r/issues/13', 'spaces/A/threads/T2'),
      ],
      removed: [],
      expected: [
        reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T1'),
        reservation('https://github.com/o/r/issues/13', 'spaces/A/threads/T2'),
      ],
    },
    {
      name: 'keeps both reservations upserted concurrently for different threads of one issue',
      existing: [],
      upserted: [
        reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T1'),
        reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T2'),
      ],
      removed: [],
      expected: [
        reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T1'),
        reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T2'),
      ],
    },
    {
      name: 'keeps every reservation of many concurrent upserts',
      existing: [],
      upserted: [1, 2, 3, 4, 5, 6].map((index) =>
        reservation(
          `https://github.com/o/r/issues/${index}`,
          `spaces/A/threads/T${index}`,
        ),
      ),
      removed: [],
      expected: [1, 2, 3, 4, 5, 6].map((index) =>
        reservation(
          `https://github.com/o/r/issues/${index}`,
          `spaces/A/threads/T${index}`,
        ),
      ),
    },
    {
      name: 'keeps a reservation upserted while another entry is removed',
      existing: [
        reservation('https://github.com/o/r/issues/11', 'spaces/A/threads/T0'),
        reservation('https://github.com/o/r/issues/14', 'spaces/A/threads/T4'),
      ],
      upserted: [
        reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T1'),
      ],
      removed: [
        reservation('https://github.com/o/r/issues/11', 'spaces/A/threads/T0'),
      ],
      expected: [
        reservation('https://github.com/o/r/issues/14', 'spaces/A/threads/T4'),
        reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T1'),
      ],
    },
    {
      name: 'keeps a new reservation of the same issue and thread upserted while the old one is removed',
      existing: [
        reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T1'),
      ],
      upserted: [
        reservation(
          'https://github.com/o/r/issues/12',
          'spaces/A/threads/T1',
          '2026-12-18T12:59:00Z',
          '2026-12-18T15:59:00Z',
        ),
      ],
      removed: [
        reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T1'),
      ],
      expected: [
        reservation(
          'https://github.com/o/r/issues/12',
          'spaces/A/threads/T1',
          '2026-12-18T12:59:00Z',
          '2026-12-18T15:59:00Z',
        ),
      ],
    },
  ];
  it.each(cases)('$name', async ({ existing, upserted, removed, expected }) => {
    const seed = new NodeFileInboundInterimReplyStateRepository(filePath);
    await seed.writePending(existing);
    const operations = [
      ...upserted.map((entry) =>
        new NodeFileInboundInterimReplyStateRepository(filePath).upsertPending(
          entry,
        ),
      ),
      ...(removed.length === 0
        ? []
        : [
            new NodeFileInboundInterimReplyStateRepository(
              filePath,
            ).removePending(removed),
          ]),
    ];
    await Promise.all(operations);
    const pending = await new NodeFileInboundInterimReplyStateRepository(
      filePath,
    ).readPending();
    expect(pending.map(keyOf).sort()).toEqual(expected.map(keyOf).sort());
  });
});

describe('NodeFileInboundInterimReplyStateRepository upsert and removal', () => {
  it('creates the state file with the reservation when none exists yet', async () => {
    const repository = new NodeFileInboundInterimReplyStateRepository(filePath);
    const entry = reservation(
      'https://github.com/o/r/issues/12',
      'spaces/A/threads/T1',
    );
    await repository.upsertPending(entry);
    await expect(repository.readPending()).resolves.toEqual([entry]);
  });

  it('replaces the reservation of the same issue and thread on upsert', async () => {
    const repository = new NodeFileInboundInterimReplyStateRepository(filePath);
    const other = reservation(
      'https://github.com/o/r/issues/13',
      'spaces/A/threads/T1',
    );
    await repository.writePending([
      reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T1'),
      other,
    ]);
    const replacement = reservation(
      'https://github.com/o/r/issues/12',
      'spaces/A/threads/T1',
      '2026-12-18T12:00:00Z',
      '2026-12-18T15:00:00Z',
    );
    await repository.upsertPending(replacement);
    const pending = await repository.readPending();
    expect(pending.map(keyOf).sort()).toEqual(
      [other, replacement].map(keyOf).sort(),
    );
  });

  it('removes only the entries that match every field', async () => {
    const repository = new NodeFileInboundInterimReplyStateRepository(filePath);
    const removed = reservation(
      'https://github.com/o/r/issues/12',
      'spaces/A/threads/T1',
    );
    const sameThreadOtherIssue = reservation(
      'https://github.com/o/r/issues/13',
      'spaces/A/threads/T1',
    );
    const sameIssueOtherThread = reservation(
      'https://github.com/o/r/issues/12',
      'spaces/A/threads/T2',
    );
    await repository.writePending([
      removed,
      sameThreadOtherIssue,
      sameIssueOtherThread,
    ]);
    await repository.removePending([removed]);
    await expect(repository.readPending()).resolves.toEqual([
      sameThreadOtherIssue,
      sameIssueOtherThread,
    ]);
  });

  it('leaves no entries when removing from a state file that does not exist yet', async () => {
    const repository = new NodeFileInboundInterimReplyStateRepository(filePath);
    await repository.removePending([
      reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T1'),
    ]);
    await expect(repository.readPending()).resolves.toEqual([]);
  });
});
