import type { InboundMessageSource } from '../entities/inboundMessage/InboundTriageRecord';
import type { InboundInterimReplyPending } from '../entities/inboundMessage/InboundInterimReply';
import type { InboundInterimReplyStateRepository } from './adapter-interfaces/InboundInterimReplyStateRepository';
import { ScheduleInboundInterimReplyUseCase } from './ScheduleInboundInterimReplyUseCase';
import { upsertInboundInterimReplyPending } from '../services/inboundMessage/inboundInterimReply';

const messageSource: InboundMessageSource = {
  channel: 'gmail',
  messageId: 'm-1',
};

const input = {
  issueUrl: 'https://github.com/o/r/issues/12',
  threadKey: 'spaces/A/threads/T1',
  receivedAtIso: '2026-12-18T10:00:00Z',
  dueAtIso: '2026-12-18T13:00:00Z',
  dryRun: false,
};

const entry = (
  issueUrl: string,
  threadKey: string,
  dueAtIso = '2026-12-18T13:00:00Z',
) => ({
  issueUrl,
  threadKey,
  receivedAtIso: '2026-12-18T10:00:00Z',
  dueAtIso,
});

const stateWith = (
  pending: InboundInterimReplyPending[],
  overrides: Partial<InboundInterimReplyStateRepository> = {},
) => {
  let state = [...pending];
  const readPending = jest.fn(async () => state);
  const writePending = jest.fn(
    async (_entries: InboundInterimReplyPending[]) => undefined,
  );
  const upsertPending = jest.fn(
    async (upserted: InboundInterimReplyPending) => {
      state = upsertInboundInterimReplyPending(state, upserted);
    },
  );
  const removePending = jest.fn(
    async (_entries: InboundInterimReplyPending[]) => undefined,
  );
  const repository: InboundInterimReplyStateRepository = {
    readPending,
    writePending,
    upsertPending,
    markNoticePosted: jest.fn(async () => undefined),
    removePending,
    ...overrides,
  };
  const useCase = new ScheduleInboundInterimReplyUseCase({
    interimReplyStateRepository: repository,
  });
  return {
    useCase,
    readPending,
    writePending,
    upsertPending,
    removePending,
    state: () => state,
  };
};

describe('ScheduleInboundInterimReplyUseCase upsert', () => {
  const cases: {
    name: string;
    existing: InboundInterimReplyPending[];
    expectedKeys: string[];
    expectedDueOfSameKey: string;
  }[] = [
    {
      name: 'writes a new entry when nothing is pending',
      existing: [],
      expectedKeys: ['https://github.com/o/r/issues/12|spaces/A/threads/T1'],
      expectedDueOfSameKey: '2026-12-18T13:00:00Z',
    },
    {
      name: 'replaces the entry with the same issue URL and thread key',
      existing: [
        entry(input.issueUrl, input.threadKey, '2026-12-18T11:00:00Z'),
      ],
      expectedKeys: ['https://github.com/o/r/issues/12|spaces/A/threads/T1'],
      expectedDueOfSameKey: '2026-12-18T13:00:00Z',
    },
    {
      name: 'keeps an entry of the same issue with another thread key',
      existing: [entry(input.issueUrl, 'spaces/A/threads/OTHER')],
      expectedKeys: [
        'https://github.com/o/r/issues/12|spaces/A/threads/OTHER',
        'https://github.com/o/r/issues/12|spaces/A/threads/T1',
      ],
      expectedDueOfSameKey: '2026-12-18T13:00:00Z',
    },
    {
      name: 'keeps an entry of another issue with the same thread key',
      existing: [entry('https://github.com/o/r/issues/13', input.threadKey)],
      expectedKeys: [
        'https://github.com/o/r/issues/13|spaces/A/threads/T1',
        'https://github.com/o/r/issues/12|spaces/A/threads/T1',
      ],
      expectedDueOfSameKey: '2026-12-18T13:00:00Z',
    },
  ];
  it.each(cases)(
    '$name',
    async ({ existing, expectedKeys, expectedDueOfSameKey }) => {
      const { useCase, upsertPending, state } = stateWith(existing);
      const result = await useCase.execute(input);
      expect(result.written).toBe(true);
      expect(result.entry).toEqual({
        issueUrl: input.issueUrl,
        threadKey: input.threadKey,
        receivedAtIso: input.receivedAtIso,
        dueAtIso: input.dueAtIso,
      });
      expect(upsertPending).toHaveBeenCalledTimes(1);
      const written = state();
      expect(written.map((e) => `${e.issueUrl}|${e.threadKey}`).sort()).toEqual(
        [...expectedKeys].sort(),
      );
      expect(
        written.find(
          (e) =>
            e.threadKey === input.threadKey && e.issueUrl === input.issueUrl,
        )?.dueAtIso,
      ).toBe(expectedDueOfSameKey);
    },
  );
});

it.each([
  ['with a source', messageSource, { ...input, messageSource }],
  ['without a source', undefined, { ...input }],
])(
  'forwards an optional message source %s',
  async (_name, source, expectedInput) => {
    const { useCase } = stateWith([]);
    const result = await useCase.execute(expectedInput);
    expect(result.entry).toEqual({
      issueUrl: input.issueUrl,
      threadKey: input.threadKey,
      receivedAtIso: input.receivedAtIso,
      dueAtIso: input.dueAtIso,
      ...(source === undefined ? {} : { messageSource: source }),
    });
  },
);

describe('ScheduleInboundInterimReplyUseCase invalid input', () => {
  it.each([
    ['issueUrl', { issueUrl: 'https://github.com/o/r/pull/12' }],
    ['issueUrl', { issueUrl: 'not a url' }],
    ['threadKey', { threadKey: '  ' }],
    ['receivedAtIso', { receivedAtIso: 'yesterday' }],
    ['dueAtIso', { dueAtIso: '2026-02-30T00:00:00Z' }],
  ])('rejects an invalid %s and writes nothing', async (field, override) => {
    const { useCase, readPending, writePending, upsertPending } = stateWith([]);
    await expect(useCase.execute({ ...input, ...override })).rejects.toThrow(
      field,
    );
    expect(writePending).not.toHaveBeenCalled();
    expect(upsertPending).not.toHaveBeenCalled();
    expect(readPending).not.toHaveBeenCalled();
  });
});

describe('ScheduleInboundInterimReplyUseCase dry run and failures', () => {
  it('reports the entry without writing when dryRun is set', async () => {
    const { useCase, writePending, upsertPending, removePending, state } =
      stateWith([]);
    const result = await useCase.execute({ ...input, dryRun: true });
    expect(result).toEqual({
      entry: {
        issueUrl: input.issueUrl,
        threadKey: input.threadKey,
        receivedAtIso: input.receivedAtIso,
        dueAtIso: input.dueAtIso,
      },
      written: false,
    });
    expect(writePending).not.toHaveBeenCalled();
    expect(upsertPending).not.toHaveBeenCalled();
    expect(removePending).not.toHaveBeenCalled();
    expect(state()).toEqual([]);
  });

  it.each(['read failed', 'write failed'])(
    'propagates a state upsert failure (%s) instead of reporting success',
    async (reason) => {
      const { useCase, writePending, state } = stateWith([], {
        upsertPending: async () => {
          throw new Error(reason);
        },
      });
      await expect(useCase.execute(input)).rejects.toThrow(reason);
      expect(writePending).not.toHaveBeenCalled();
      expect(state()).toEqual([]);
    },
  );
});
