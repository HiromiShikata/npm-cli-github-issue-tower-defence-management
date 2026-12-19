import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import { ScheduleInboundInterimReplyUseCase } from './ScheduleInboundInterimReplyUseCase';

class InMemoryInboundInterimReplyStateRepository implements InboundInterimReplyStateRepository {
  constructor(private entries: InboundInterimReplyPending[]) {}

  async readPending(): Promise<InboundInterimReplyPending[]> {
    return [...this.entries];
  }

  async writePending(entries: InboundInterimReplyPending[]): Promise<void> {
    this.entries = [...entries];
  }

  async upsertPending(entry: InboundInterimReplyPending): Promise<void> {
    this.entries = [
      ...this.entries.filter(
        (existing) =>
          existing.issueUrl !== entry.issueUrl ||
          existing.threadKey !== entry.threadKey,
      ),
      entry,
    ];
  }

  async markNoticePosted(
    entry: InboundInterimReplyPending,
    noticePostedAtIso: string,
  ): Promise<void> {
    this.entries = this.entries.map((existing) =>
      existing.issueUrl === entry.issueUrl &&
      existing.threadKey === entry.threadKey &&
      existing.receivedAtIso === entry.receivedAtIso &&
      existing.dueAtIso === entry.dueAtIso
        ? { ...existing, noticePostedAtIso }
        : existing,
    );
  }

  async removePending(entries: InboundInterimReplyPending[]): Promise<void> {
    this.entries = this.entries.filter(
      (existing) =>
        !entries.some(
          (removed) =>
            removed.issueUrl === existing.issueUrl &&
            removed.threadKey === existing.threadKey &&
            removed.receivedAtIso === existing.receivedAtIso &&
            removed.dueAtIso === existing.dueAtIso,
        ),
    );
  }

  snapshot(): InboundInterimReplyPending[] {
    return [...this.entries];
  }
}

const reservation = (
  issueUrl: string,
  threadKey: string,
): InboundInterimReplyPending => ({
  issueUrl,
  threadKey,
  receivedAtIso: '2026-12-18T10:00:00Z',
  dueAtIso: '2026-12-18T13:00:00Z',
});

const keyOf = (entry: InboundInterimReplyPending): string =>
  `${entry.issueUrl}|${entry.threadKey}`;

describe('ScheduleInboundInterimReplyUseCase concurrent reservations', () => {
  const cases: {
    name: string;
    existing: InboundInterimReplyPending[];
    first: InboundInterimReplyPending;
    second: InboundInterimReplyPending;
  }[] = [
    {
      name: 'keeps both reservations of different issues and threads',
      existing: [],
      first: reservation(
        'https://github.com/o/r/issues/12',
        'spaces/A/threads/T1',
      ),
      second: reservation(
        'https://github.com/o/r/issues/13',
        'spaces/A/threads/T2',
      ),
    },
    {
      name: 'keeps both reservations of the same issue with different threads',
      existing: [],
      first: reservation(
        'https://github.com/o/r/issues/12',
        'spaces/A/threads/T1',
      ),
      second: reservation(
        'https://github.com/o/r/issues/12',
        'spaces/A/threads/T2',
      ),
    },
    {
      name: 'keeps both reservations of different issues with the same thread',
      existing: [],
      first: reservation(
        'https://github.com/o/r/issues/12',
        'spaces/A/threads/T1',
      ),
      second: reservation(
        'https://github.com/o/r/issues/13',
        'spaces/A/threads/T1',
      ),
    },
    {
      name: 'keeps both reservations and the entry already pending',
      existing: [
        reservation('https://github.com/o/r/issues/11', 'spaces/A/threads/T0'),
      ],
      first: reservation(
        'https://github.com/o/r/issues/12',
        'spaces/A/threads/T1',
      ),
      second: reservation(
        'https://github.com/o/r/issues/13',
        'spaces/A/threads/T2',
      ),
    },
  ];
  it.each(cases)('$name', async ({ existing, first, second }) => {
    const repository = new InMemoryInboundInterimReplyStateRepository(existing);
    const useCase = new ScheduleInboundInterimReplyUseCase({
      interimReplyStateRepository: repository,
    });
    const results = await Promise.all(
      [first, second].map((entry) =>
        useCase.execute({ ...entry, dryRun: false }),
      ),
    );
    expect(results.map((result) => result.written)).toEqual([true, true]);
    expect(repository.snapshot().map(keyOf).sort()).toEqual(
      [...existing, first, second].map(keyOf).sort(),
    );
  });

  it('leaves the pending state unchanged for concurrent dry runs', async () => {
    const existing = [
      reservation('https://github.com/o/r/issues/11', 'spaces/A/threads/T0'),
    ];
    const repository = new InMemoryInboundInterimReplyStateRepository(existing);
    const useCase = new ScheduleInboundInterimReplyUseCase({
      interimReplyStateRepository: repository,
    });
    await Promise.all(
      [
        reservation('https://github.com/o/r/issues/12', 'spaces/A/threads/T1'),
        reservation('https://github.com/o/r/issues/13', 'spaces/A/threads/T2'),
      ].map((entry) => useCase.execute({ ...entry, dryRun: true })),
    );
    expect(repository.snapshot()).toEqual(existing);
  });
});
