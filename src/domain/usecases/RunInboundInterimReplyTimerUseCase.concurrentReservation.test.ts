import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundIssueStatusSnapshot } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import { RunInboundInterimReplyTimerUseCase } from './RunInboundInterimReplyTimerUseCase';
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

const nowIso = '2026-12-18T13:00:00Z';
const dueCommentTemplate =
  'Interim reply due at {dueAtIso}; no owner reply in the thread yet.';
const dueUrl = 'https://github.com/o/r/issues/12';

const dueEntry: InboundInterimReplyPending = {
  issueUrl: dueUrl,
  threadKey: 'spaces/A/threads/T1',
  receivedAtIso: '2026-12-18T10:00:00Z',
  dueAtIso: '2026-12-18T13:00:00Z',
};

const awaitingOwner: InboundIssueStatusSnapshot = {
  status: 'Awaiting Owner',
  isClosed: false,
};

const harness = (input: {
  pending: InboundInterimReplyPending[];
  statuses: Record<string, InboundIssueStatusSnapshot | null>;
  commentFails?: string[];
  duringRun?: (schedule: ScheduleInboundInterimReplyUseCase) => Promise<void>;
}) => {
  const repository = new InMemoryInboundInterimReplyStateRepository(
    input.pending,
  );
  const schedule = new ScheduleInboundInterimReplyUseCase({
    interimReplyStateRepository: repository,
  });
  let duringRunDone = false;
  const threadAnswerRepository: InboundThreadAnswerRepository = {
    readAnswers: async () => [],
    recordAnswer: async () => undefined,
  };
  const issueStatusRepository = {
    readIssueStatus: async (issueUrl: string) => {
      if (input.duringRun !== undefined && !duringRunDone) {
        duringRunDone = true;
        await input.duringRun(schedule);
      }
      return input.statuses[issueUrl] ?? null;
    },
    updateIssueStatus: async () => undefined,
  };
  const commentOnTask = jest.fn(async (issueUrl: string, _body: string) => {
    if (input.commentFails?.includes(issueUrl))
      throw new Error(`comment failed ${issueUrl}`);
  });
  const timer = new RunInboundInterimReplyTimerUseCase({
    interimReplyStateRepository: repository,
    threadAnswerRepository,
    issueStatusRepository,
    taskRepository: { commentOnTask },
    dueCommentTemplate,
  });
  return {
    repository,
    timer,
    commentOnTask,
    duringRunDone: () => duringRunDone,
  };
};

describe('RunInboundInterimReplyTimerUseCase reservation added during the run', () => {
  const cases: {
    name: string;
    added: InboundInterimReplyPending;
  }[] = [
    {
      name: 'keeps a reservation of another issue added while the timer runs',
      added: {
        issueUrl: 'https://github.com/o/r/issues/13',
        threadKey: 'spaces/A/threads/T2',
        receivedAtIso: '2026-12-18T12:59:00Z',
        dueAtIso: '2026-12-18T15:59:00Z',
      },
    },
    {
      name: 'keeps a reservation of another thread of the same issue added while the timer runs',
      added: {
        issueUrl: dueUrl,
        threadKey: 'spaces/A/threads/T2',
        receivedAtIso: '2026-12-18T12:59:00Z',
        dueAtIso: '2026-12-18T15:59:00Z',
      },
    },
    {
      name: 'keeps a new reservation of the same issue and thread made while the timer runs',
      added: {
        issueUrl: dueUrl,
        threadKey: dueEntry.threadKey,
        receivedAtIso: '2026-12-18T12:59:00Z',
        dueAtIso: '2026-12-18T15:59:00Z',
      },
    },
  ];
  it.each(cases)('$name', async ({ added }) => {
    const h = harness({
      pending: [dueEntry],
      statuses: { [dueUrl]: awaitingOwner },
      duringRun: async (schedule) => {
        await schedule.execute({ ...added, dryRun: false });
      },
    });
    const result = await h.timer.execute({ nowIso, dryRun: false });
    expect(h.duringRunDone()).toBe(true);
    expect(result.removed).toEqual([
      {
        issueUrl: dueUrl,
        threadKey: dueEntry.threadKey,
        reason: 'noticePosted',
      },
    ]);
    expect(h.repository.snapshot()).toEqual([added]);
  });

  it('keeps a reservation added while the timer runs next to a retained entry', async () => {
    const preparationUrl = 'https://github.com/o/r/issues/14';
    const retainedEntry: InboundInterimReplyPending = {
      ...dueEntry,
      issueUrl: preparationUrl,
      threadKey: 'spaces/A/threads/T4',
    };
    const added: InboundInterimReplyPending = {
      issueUrl: 'https://github.com/o/r/issues/13',
      threadKey: 'spaces/A/threads/T2',
      receivedAtIso: '2026-12-18T12:59:00Z',
      dueAtIso: '2026-12-18T15:59:00Z',
    };
    const h = harness({
      pending: [dueEntry, retainedEntry],
      statuses: {
        [dueUrl]: awaitingOwner,
        [preparationUrl]: { status: 'Preparation', isClosed: false },
      },
      duringRun: async (schedule) => {
        await schedule.execute({ ...added, dryRun: false });
      },
    });
    await h.timer.execute({ nowIso, dryRun: false });
    const keys = h.repository
      .snapshot()
      .map((entry) => `${entry.issueUrl}|${entry.threadKey}`)
      .sort();
    expect(keys).toEqual(
      [retainedEntry, added]
        .map((entry) => `${entry.issueUrl}|${entry.threadKey}`)
        .sort(),
    );
  });
});

describe('RunInboundInterimReplyTimerUseCase pending state after the run', () => {
  const preparationUrl = 'https://github.com/o/r/issues/14';
  const failingUrl = 'https://github.com/o/r/issues/15';
  const notDueEntry: InboundInterimReplyPending = {
    issueUrl: 'https://github.com/o/r/issues/16',
    threadKey: 'spaces/A/threads/T6',
    receivedAtIso: '2026-12-18T11:00:00Z',
    dueAtIso: '2026-12-18T14:00:00Z',
  };
  const preparationEntry: InboundInterimReplyPending = {
    ...dueEntry,
    issueUrl: preparationUrl,
    threadKey: 'spaces/A/threads/T4',
  };
  const failingEntry: InboundInterimReplyPending = {
    ...dueEntry,
    issueUrl: failingUrl,
    threadKey: 'spaces/A/threads/T5',
  };
  const cases: {
    name: string;
    pending: InboundInterimReplyPending[];
    dryRun: boolean;
    expected: InboundInterimReplyPending[];
  }[] = [
    {
      name: 'removes the entry whose notice was posted',
      pending: [dueEntry],
      dryRun: false,
      expected: [],
    },
    {
      name: 'keeps an entry that is not due yet',
      pending: [dueEntry, notDueEntry],
      dryRun: false,
      expected: [notDueEntry],
    },
    {
      name: 'keeps an entry retained for Preparation',
      pending: [dueEntry, preparationEntry],
      dryRun: false,
      expected: [preparationEntry],
    },
    {
      name: 'keeps an entry whose notice failed',
      pending: [dueEntry, failingEntry],
      dryRun: false,
      expected: [failingEntry],
    },
    {
      name: 'changes nothing on a dry run',
      pending: [dueEntry, notDueEntry],
      dryRun: true,
      expected: [dueEntry, notDueEntry],
    },
  ];
  it.each(cases)('$name', async ({ pending, dryRun, expected }) => {
    const h = harness({
      pending,
      statuses: {
        [dueUrl]: awaitingOwner,
        [preparationUrl]: { status: 'Preparation', isClosed: false },
        [failingUrl]: awaitingOwner,
      },
      commentFails: [failingUrl],
    });
    await h.timer.execute({ nowIso, dryRun });
    expect(h.repository.snapshot()).toEqual(expected);
  });
});
