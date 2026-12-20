import type { InboundMessageSource } from '../entities/inboundMessage/InboundTriageRecord';
import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundIssueStatusSnapshot } from './adapter-interfaces/InboundIssueStatusRepository';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import type { InboundThreadAnswerRepository } from './adapter-interfaces/InboundThreadAnswerRepository';
import type { InboundThreadAnswer } from '../entities/inboundMessage/InboundThreadAnswer';
import { RunInboundInterimReplyTimerUseCase } from './RunInboundInterimReplyTimerUseCase';

const nowIso = '2026-12-18T13:00:00Z';
const stringContaining = (text: string): unknown =>
  expect.stringContaining(text);
const dueCommentTemplate =
  'Interim reply due at {dueAtIso}; no owner reply in the thread yet.';
const noticeText =
  'Interim reply due at 2026-12-18T13:00:00Z; no owner reply in the thread yet.';

const dueEntry = (
  issueUrl: string,
  threadKey = 'T1',
  receivedAtIso = '2026-12-18T10:00:00Z',
): InboundInterimReplyPending => ({
  issueUrl,
  threadKey,
  receivedAtIso,
  dueAtIso: '2026-12-18T13:00:00Z',
});

type Harness = {
  pending: InboundInterimReplyPending[];
  answers: InboundThreadAnswer[];
  statuses: Record<string, InboundIssueStatusSnapshot | null | 'throw'>;
  commentFails?: string[];
  statusUpdateFails?: string[];
  statusUpdateFailsOnce?: string[];
  statusReadFails?: string[];
  pendingReadFails?: boolean;
};

const harness = (h: Harness) => {
  const log: string[] = [];
  let state = [...h.pending];
  const removals: InboundInterimReplyPending[][] = [];
  const writePending = jest.fn(
    async (entries: InboundInterimReplyPending[]) => {
      state = [...entries];
    },
  );
  const failedOnce = new Set<string>();
  const sameReservation = (
    a: InboundInterimReplyPending,
    b: InboundInterimReplyPending,
  ): boolean => a.issueUrl === b.issueUrl && a.threadKey === b.threadKey;
  const stateRepository: InboundInterimReplyStateRepository = {
    readPending: async () => {
      if (h.pendingReadFails) throw new Error('pending read failed');
      return [...state];
    },
    writePending,
    upsertPending: jest.fn(async () => undefined),
    markNoticePosted: jest.fn(
      async (entry: InboundInterimReplyPending, noticePostedAtIso: string) => {
        state = state.map((item) =>
          sameReservation(item, entry) &&
          item.receivedAtIso === entry.receivedAtIso &&
          item.dueAtIso === entry.dueAtIso
            ? { ...item, noticePostedAtIso }
            : item,
        );
      },
    ),
    removePending: jest.fn(async (entries: InboundInterimReplyPending[]) => {
      removals.push(entries);
      state = state.filter(
        (entry) => !entries.some((removed) => sameReservation(removed, entry)),
      );
    }),
  };
  const threadAnswerRepository: InboundThreadAnswerRepository = {
    readAnswers: async () => h.answers,
    recordAnswer: jest.fn(async () => undefined),
  };
  const issueStatusRepository = {
    readIssueStatus: jest.fn(async (issueUrl: string) => {
      log.push(`read:${issueUrl}`);
      if (h.statusReadFails?.includes(issueUrl))
        throw new Error(`read failed ${issueUrl}`);
      const snapshot = h.statuses[issueUrl];
      if (snapshot === 'throw') throw new Error('read failed');
      return snapshot ?? null;
    }),
    updateIssueStatus: jest.fn(async (issueUrl: string, statusName: string) => {
      log.push(`status:${issueUrl}:${statusName}`);
      if (h.statusUpdateFails?.includes(issueUrl))
        throw new Error(`status failed ${issueUrl}`);
      if (
        h.statusUpdateFailsOnce?.includes(issueUrl) &&
        !failedOnce.has(issueUrl)
      ) {
        failedOnce.add(issueUrl);
        throw new Error(`status failed ${issueUrl}`);
      }
    }),
  };
  const commentOnTask = jest.fn(async (issueUrl: string, body: string) => {
    log.push(`comment:${issueUrl}:${body}`);
    if (h.commentFails?.includes(issueUrl))
      throw new Error(`comment failed ${issueUrl}`);
  });
  const useCase = new RunInboundInterimReplyTimerUseCase({
    interimReplyStateRepository: stateRepository,
    threadAnswerRepository,
    issueStatusRepository,
    taskRepository: { commentOnTask },
    dueCommentTemplate,
  });
  return {
    useCase,
    log,
    removals,
    state: () => state,
    writePending,
    commentOnTask,
    issueStatusRepository,
  };
};

const awaitingOwner: InboundIssueStatusSnapshot = {
  status: 'Awaiting Owner',
  isClosed: false,
};

describe('RunInboundInterimReplyTimerUseCase decision per status', () => {
  const cases: {
    name: string;
    snapshot: InboundIssueStatusSnapshot | null;
    expectedRemovalReason: string | null;
    expectsNotice: boolean;
    expectsRetained: boolean;
  }[] = [
    {
      name: 'posts the notice and moves to Awaiting Workspace for Awaiting Owner',
      snapshot: awaitingOwner,
      expectedRemovalReason: 'noticePosted',
      expectsNotice: true,
      expectsRetained: false,
    },
    {
      name: 'retains the entry for Preparation',
      snapshot: { status: 'Preparation', isClosed: false },
      expectedRemovalReason: null,
      expectsNotice: false,
      expectsRetained: true,
    },
    {
      name: 'removes a closed Awaiting Owner issue without writes',
      snapshot: { status: 'Awaiting Owner', isClosed: true },
      expectedRemovalReason: 'closedOrNotFound',
      expectsNotice: false,
      expectsRetained: false,
    },
    {
      name: 'removes a missing issue without writes',
      snapshot: null,
      expectedRemovalReason: 'closedOrNotFound',
      expectsNotice: false,
      expectsRetained: false,
    },
    ...(
      [
        'Todo by human',
        'In Tmux by human',
        'Done',
        'Awaiting Workspace',
      ] as const
    ).map((status) => ({
      name: `removes a ${status} issue without writes`,
      snapshot: { status, isClosed: false },
      expectedRemovalReason: 'otherStatus',
      expectsNotice: false,
      expectsRetained: false,
    })),
  ];
  it.each(cases)(
    '$name',
    async ({
      snapshot,
      expectedRemovalReason,
      expectsNotice,
      expectsRetained,
    }) => {
      const url = 'https://github.com/o/r/issues/12';
      const h = harness({
        pending: [dueEntry(url)],
        answers: [],
        statuses: { [url]: snapshot },
      });
      const result = await h.useCase.execute({ nowIso, dryRun: false });
      if (expectsNotice) {
        expect(h.commentOnTask).toHaveBeenCalledWith(url, noticeText);
        expect(h.log).toEqual([
          `read:${url}`,
          `comment:${url}:${noticeText}`,
          `status:${url}:Awaiting Workspace`,
        ]);
      } else {
        expect(h.commentOnTask).not.toHaveBeenCalled();
        expect(h.log).toEqual([`read:${url}`]);
      }
      if (expectedRemovalReason === 'noticePosted') {
        expect(result.woken).toEqual([
          {
            issueUrl: url,
            threadKey: 'T1',
            previousStatus: 'Awaiting Owner',
            reason: 'interimReplyTimer',
            messageSource: null,
            recordedAtIso: '2026-12-18T10:00:00Z',
          },
        ]);
      } else {
        expect(result.woken).toEqual([]);
      }
      expect(result.removed).toEqual(
        expectedRemovalReason === null
          ? []
          : [{ issueUrl: url, threadKey: 'T1', reason: expectedRemovalReason }],
      );
      expect(result.retained).toEqual(
        expectsRetained
          ? [{ issueUrl: url, threadKey: 'T1', reason: 'preparation' }]
          : [],
      );
      expect(result.failed).toEqual([]);
      expect(h.state()).toEqual(expectsRetained ? [dueEntry(url)] : []);
      expect(h.removals).toEqual(expectsRetained ? [] : [[dueEntry(url)]]);
    },
  );
});

describe('RunInboundInterimReplyTimerUseCase thread answers', () => {
  const url = 'https://github.com/o/r/issues/12';
  it.each([
    ['answered after receipt', '2026-12-18T10:00:01Z', true],
    ['answered exactly at receipt', '2026-12-18T10:00:00Z', false],
    ['answered before receipt', '2026-12-18T09:59:59Z', false],
  ])('%s', async (_label, answeredAtIso, answered) => {
    const h = harness({
      pending: [dueEntry(url)],
      answers: [{ threadKey: 'T1', answeredAtIso }],
      statuses: { [url]: awaitingOwner },
    });
    const result = await h.useCase.execute({ nowIso, dryRun: false });
    if (answered) {
      expect(result.removed).toEqual([
        { issueUrl: url, threadKey: 'T1', reason: 'answered' },
      ]);
      expect(h.commentOnTask).not.toHaveBeenCalled();
      expect(h.issueStatusRepository.updateIssueStatus).not.toHaveBeenCalled();
      expect(h.state()).toEqual([]);
    } else {
      expect(result.removed).toEqual([
        { issueUrl: url, threadKey: 'T1', reason: 'noticePosted' },
      ]);
      expect(h.commentOnTask).toHaveBeenCalledWith(url, noticeText);
    }
  });

  it('ignores an answer recorded for another thread', async () => {
    const h = harness({
      pending: [dueEntry(url, 'T1')],
      answers: [{ threadKey: 'T2', answeredAtIso: '2026-12-18T12:00:00Z' }],
      statuses: { [url]: awaitingOwner },
    });
    const result = await h.useCase.execute({ nowIso, dryRun: false });
    expect(result.removed).toEqual([
      { issueUrl: url, threadKey: 'T1', reason: 'noticePosted' },
    ]);
  });
});

describe('RunInboundInterimReplyTimerUseCase due time and untouched entries', () => {
  const url = 'https://github.com/o/r/issues/12';
  it('leaves entries not yet due untouched without reading their issue', async () => {
    const notDue: InboundInterimReplyPending = {
      ...dueEntry(url, 'T9'),
      dueAtIso: '2026-12-18T13:00:01Z',
    };
    const h = harness({
      pending: [notDue],
      answers: [],
      statuses: { [url]: awaitingOwner },
    });
    const result = await h.useCase.execute({ nowIso, dryRun: false });
    expect(result).toEqual({
      woken: [],
      removed: [],
      retained: [],
      failed: [],
    });
    expect(h.issueStatusRepository.readIssueStatus).not.toHaveBeenCalled();
    expect(h.state()).toEqual([notDue]);
    expect(h.removals).toEqual([]);
  });

  it('treats an entry due exactly at now as due', async () => {
    const h = harness({
      pending: [dueEntry(url)],
      answers: [],
      statuses: { [url]: awaitingOwner },
    });
    const result = await h.useCase.execute({ nowIso, dryRun: false });
    expect(result.removed).toHaveLength(1);
  });

  it('keeps not-due entries in the written state in their original order', async () => {
    const first = dueEntry(url, 'T1');
    const notDue: InboundInterimReplyPending = {
      ...dueEntry(url, 'T2'),
      dueAtIso: '2026-12-18T14:00:00Z',
    };
    const last = dueEntry('https://github.com/o/r/issues/13', 'T3');
    const h = harness({
      pending: [first, notDue, last],
      answers: [],
      statuses: {
        [url]: awaitingOwner,
        'https://github.com/o/r/issues/13': awaitingOwner,
      },
    });
    await h.useCase.execute({ nowIso, dryRun: false });
    expect(h.state()).toEqual([notDue]);
  });
});

describe('RunInboundInterimReplyTimerUseCase failure isolation', () => {
  const urlA = 'https://github.com/o/r/issues/12';
  const urlB = 'https://github.com/o/r/issues/13';
  const urlC = 'https://github.com/o/r/issues/14';

  it('posts the notice once when the status move fails, and the next run completes the move', async () => {
    const h = harness({
      pending: [dueEntry(urlA, 'A')],
      answers: [],
      statuses: { [urlA]: awaitingOwner },
      statusUpdateFailsOnce: [urlA],
    });
    const first = await h.useCase.execute({ nowIso, dryRun: false });
    expect(first.failed).toEqual([
      {
        issueUrl: urlA,
        threadKey: 'A',
        reason: stringContaining('status failed'),
      },
    ]);
    const second = await h.useCase.execute({ nowIso, dryRun: false });
    expect(second.failed).toEqual([]);
    expect(second.removed).toEqual([
      { issueUrl: urlA, threadKey: 'A', reason: 'noticePosted' },
    ]);
    expect(h.commentOnTask).toHaveBeenCalledTimes(1);
    expect(h.issueStatusRepository.updateIssueStatus).toHaveBeenCalledTimes(2);
    expect(h.state()).toEqual([]);
  });

  it('keeps the entry whose comment failed, drops the one whose status move failed after its notice, and reports both', async () => {
    const h = harness({
      pending: [dueEntry(urlA, 'A'), dueEntry(urlB, 'B'), dueEntry(urlC, 'C')],
      answers: [],
      statuses: {
        [urlA]: awaitingOwner,
        [urlB]: awaitingOwner,
        [urlC]: awaitingOwner,
      },
      commentFails: [urlA],
      statusUpdateFails: [urlC],
    });
    const result = await h.useCase.execute({ nowIso, dryRun: false });
    expect(result.removed).toEqual([
      { issueUrl: urlB, threadKey: 'B', reason: 'noticePosted' },
    ]);
    expect(result.failed).toEqual([
      {
        issueUrl: urlA,
        threadKey: 'A',
        reason: stringContaining('comment failed'),
      },
      {
        issueUrl: urlC,
        threadKey: 'C',
        reason: stringContaining('status failed'),
      },
    ]);
    expect(h.state()).toEqual([
      dueEntry(urlA, 'A'),
      { ...dueEntry(urlC, 'C'), noticePostedAtIso: nowIso },
    ]);
  });

  it('keeps an entry whose issue status read fails and reports it', async () => {
    const h = harness({
      pending: [dueEntry(urlA, 'A')],
      answers: [],
      statuses: { [urlA]: awaitingOwner },
      statusReadFails: [urlA],
    });
    const result = await h.useCase.execute({ nowIso, dryRun: false });
    expect(result.failed).toEqual([
      {
        issueUrl: urlA,
        threadKey: 'A',
        reason: stringContaining('read failed'),
      },
    ]);
    expect(h.state()).toEqual([dueEntry(urlA, 'A')]);
    expect(h.removals).toEqual([]);
  });

  it('fails the whole run without writing when the pending state cannot be read', async () => {
    const h = harness({
      pending: [],
      answers: [],
      statuses: {},
      pendingReadFails: true,
    });
    await expect(h.useCase.execute({ nowIso, dryRun: false })).rejects.toThrow(
      'pending read failed',
    );
    expect(h.removals).toEqual([]);
    expect(h.writePending).not.toHaveBeenCalled();
  });
});

it('reports the reservation message source when waking an issue', async () => {
  const url = 'https://github.com/o/r/issues/12';
  const sourceEntry: InboundInterimReplyPending = {
    ...dueEntry(url),
    messageSource: {
      channel: 'gmail',
      messageId: 'm-1',
    } satisfies InboundMessageSource,
  };
  const h = harness({
    pending: [sourceEntry],
    answers: [],
    statuses: { [url]: awaitingOwner },
  });
  const result = await h.useCase.execute({ nowIso, dryRun: false });
  expect(result.woken).toEqual([
    {
      issueUrl: url,
      threadKey: 'T1',
      previousStatus: 'Awaiting Owner',
      reason: 'interimReplyTimer',
      messageSource: {
        channel: 'gmail',
        messageId: 'm-1',
      } satisfies InboundMessageSource,
      recordedAtIso: '2026-12-18T10:00:00Z',
    },
  ]);
});

describe('RunInboundInterimReplyTimerUseCase dry run', () => {
  const url = 'https://github.com/o/r/issues/12';
  it('reports the planned notice without any GitHub write or state write', async () => {
    const h = harness({
      pending: [dueEntry(url)],
      answers: [],
      statuses: { [url]: awaitingOwner },
    });
    const result = await h.useCase.execute({ nowIso, dryRun: true });
    expect(result.removed).toEqual([
      { issueUrl: url, threadKey: 'T1', reason: 'noticePosted' },
    ]);
    expect(result.woken).toEqual([
      {
        issueUrl: url,
        threadKey: 'T1',
        previousStatus: 'Awaiting Owner',
        reason: 'interimReplyTimer',
        messageSource: null,
        recordedAtIso: '2026-12-18T10:00:00Z',
      },
    ]);
    expect(h.commentOnTask).not.toHaveBeenCalled();
    expect(h.issueStatusRepository.updateIssueStatus).not.toHaveBeenCalled();
    expect(h.removals).toEqual([]);
    expect(h.writePending).not.toHaveBeenCalled();
    expect(h.state()).toEqual([dueEntry(url)]);
  });
});
