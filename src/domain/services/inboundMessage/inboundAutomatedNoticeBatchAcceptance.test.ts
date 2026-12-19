import { parseInboundIngestConfig } from './inboundIngestConfigParse';
import {
  buildInboundTriagePrompt,
  parseInboundTriageOutput,
  type InboundTriageBatchItem,
} from './inboundTriage';
import {
  inboundTriageRecordsOf,
  inboundWakePendingOf,
} from './inboundRecordsOf';
import {
  INBOUND_NOTICE_BATCH_OPUS_NOTE,
  buildInboundOpusCheckPrompt,
} from './inboundOpusCheck';
import {
  inboundNoticeBatchBodyOf,
  inboundNoticeBatchHourStartOf,
  inboundNoticeBatchTitleOf,
  inboundNoticeBatchWindowEndOf,
} from './inboundNoticeBatchIssue';
import { inboundTaskCommentBodyOf } from './inboundTaskComment';
import type { InboundIngestProjectConfig } from '../../entities/inboundMessage/InboundIngestConfig';
import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import type { InboundTriageRecord } from '../../entities/inboundMessage/InboundTriageRecord';
import type { InboundTaskRepository } from '../../usecases/adapter-interfaces/InboundTaskRepository';
import type { InboundMessageOutcome } from '../../usecases/ProcessInboundMessagesUseCase';
import { ProcessInboundMessagesUseCase } from '../../usecases/ProcessInboundMessagesUseCase';

type FindTaskByExactTitleUpdatedSince =
  InboundTaskRepository['findTaskByExactTitleUpdatedSince'];

const message: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 't1',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-13T00:00:00Z',
  subject: 'subject',
  body: 'body',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

const existingIssueUrl =
  'https://github.com/example-owner/example-tasks/issues/1';
const createdIssueUrl =
  'https://github.com/example-owner/example-tasks/issues/9';
const batchIssueUrl =
  'https://github.com/example-owner/example-tasks/issues/10';
const existingBatchIssueUrl =
  'https://github.com/example-owner/example-tasks/issues/12';
const digestIssueUrl =
  'https://github.com/example-owner/example-tasks/issues/11';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  criteriaFilePath: '/criteria',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const itemWithCandidates: InboundTriageBatchItem = {
  message,
  candidates: [{ issueUrl: existingIssueUrl, title: 'existing task' }],
};

const itemWithoutCandidates: InboundTriageBatchItem = {
  message,
  candidates: [],
};

const triageRawOf = (
  category: 'action' | 'record' | 'ignore',
  destination: 'new' | 'existing' | 'none',
  origin: 'person' | 'automated',
): string =>
  JSON.stringify({
    judgements: [
      {
        messageId: message.messageId,
        category,
        ...(destination === 'new'
          ? { candidateIssueUrl: 'new' }
          : destination === 'existing'
            ? { candidateIssueUrl: existingIssueUrl }
            : category === 'record'
              ? { candidateIssueUrl: null }
              : {}),
        origin,
      },
    ],
  });

const createUseCase = (
  rawText: string,
  now: Date | (() => Date),
): {
  useCase: ProcessInboundMessagesUseCase;
  createTask: jest.Mock;
  commentOnTask: jest.Mock;
  findTaskByExactTitleUpdatedSince: jest.MockedFunction<FindTaskByExactTitleUpdatedSince>;
} => {
  const findTaskByExactTitleUpdatedSince = jest.fn<
    ReturnType<FindTaskByExactTitleUpdatedSince>,
    Parameters<FindTaskByExactTitleUpdatedSince>
  >(async () => null);
  const createTask = jest.fn(async ({ title }: { title: string }) => ({
    issueUrl: title.startsWith('自動の通知の確認')
      ? batchIssueUrl
      : title.startsWith('連絡の記録（宛先なし）')
        ? digestIssueUrl
        : createdIssueUrl,
    title,
  }));
  const commentOnTask = jest.fn(async () => undefined);
  const useCase = new ProcessInboundMessagesUseCase({
    triageRepository: {
      runTriage: jest.fn(async () => ({
        rawText,
        inputTokens: 1,
        outputTokens: 1,
      })),
    },
    taskRepository: {
      searchOpenTasksMentioning: jest.fn(async () => [
        { issueUrl: existingIssueUrl, title: 'existing task' },
      ]),
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince,
      commentOnTask,
      createTask,
    },
    processedStateRepository: {
      isProcessed: jest.fn(async () => false),
      markProcessed: jest.fn(async () => undefined),
    },
    clock: typeof now === 'function' ? now : () => now,
  });
  return {
    useCase,
    createTask,
    commentOnTask,
    findTaskByExactTitleUpdatedSince,
  };
};

describe('automated notice batching acceptance', () => {
  const requiredOrigins: Array<{
    name: string;
    origin: 'person' | 'automated';
  }> = [
    { name: 'person', origin: 'person' },
    { name: 'automated', origin: 'automated' },
  ];

  it.each(requiredOrigins)('keeps required $name origin', ({ origin }) => {
    const result = parseInboundTriageOutput(
      JSON.stringify({
        judgements: [{ messageId: 'm1', category: 'ignore', origin }],
      }),
      [itemWithoutCandidates],
      { originRequired: true },
    );
    expect(result.judgements).toEqual([
      { messageId: 'm1', category: 'ignore', origin },
    ]);
    expect(result.unjudgedMessageIds).toEqual([]);
  });

  it.each([
    { name: 'missing', origin: undefined },
    { name: 'invalid', origin: 'robot' },
    { name: 'wrong key', origin: { value: 'automated' } },
  ])('leaves $name origin unjudged when required', ({ origin }) => {
    const result = parseInboundTriageOutput(
      JSON.stringify({
        judgements: [{ messageId: 'm1', category: 'ignore', origin }],
      }),
      [itemWithoutCandidates],
      { originRequired: true },
    );
    expect(result.judgements).toEqual([]);
    expect(result.unjudgedMessageIds).toEqual(['m1']);
  });

  it('does not copy origin when origin is not required', () => {
    expect(
      parseInboundTriageOutput(
        JSON.stringify({
          judgements: [
            { messageId: 'm1', category: 'ignore', origin: 'automated' },
          ],
        }),
        [itemWithoutCandidates],
      ),
    ).toEqual({
      judgements: [{ messageId: 'm1', category: 'ignore' }],
      unjudgedMessageIds: [],
    });
  });

  it('builds distinct enabled and disabled prompts with one entry per message', () => {
    const input = { criteriaText: 'criteria', items: [itemWithoutCandidates] };
    const disabled = buildInboundTriagePrompt(input);
    const explicitlyDisabled = buildInboundTriagePrompt({
      ...input,
      originEnabled: false,
    });
    const enabled = buildInboundTriagePrompt({ ...input, originEnabled: true });
    expect(disabled).toBe(explicitlyDisabled);
    expect(enabled).not.toBe(disabled);
    expect(disabled.split('messageId: m1')).toHaveLength(2);
    expect(enabled.split('messageId: m1')).toHaveLength(2);
  });

  it('creates notice batch title and window helpers', () => {
    const start = inboundNoticeBatchHourStartOf(
      new Date('2026-12-13T12:34:56.789Z'),
    );
    expect(start.toISOString()).toBe('2026-12-13T12:00:00.000Z');
    expect(inboundNoticeBatchTitleOf(start)).toBe(
      '自動の通知の確認 2026-12-13 12:00 UTC',
    );
    expect(
      inboundNoticeBatchWindowEndOf(
        '自動の通知の確認 2026-12-13 12:00 UTC',
      )?.toISOString(),
    ).toBe('2026-12-13T13:00:00.000Z');
  });

  it.each([
    'not a batch title',
    '自動の通知の確認 2026-12-13 2:00 UTC',
    '別の通知の確認 2026-12-13 12:00 UTC',
  ])('rejects non-matching batch title %s', (title) => {
    expect(inboundNoticeBatchWindowEndOf(title)).toBeNull();
  });

  it('provides a batch body with the goal heading', () => {
    expect(inboundNoticeBatchBodyOf).toBe(`## ゴール
この issue に記録された各自動通知について、通知ごとに個別のタスクとして届いた場合と同じ判断と対応を終えた状態です。
完了条件: 各通知の判定、行った対応、根拠がこの issue のコメントに記録されていること。
スコープ: 始点は記録された各通知、終点は全通知の対応とこの issue のクローズ。
記録された通知は 1 件ずつ、通知ごとのタスクと同じ水準で扱い、各通知の判断と根拠を残す。
通知の内容を確かめるのにサインインが要るページは、curl で取れなければ、そのサービスのログイン情報のスキルに従ってブラウザでサインインして確かめる。確かめずに「確認していない」で終えない。サインインは、そのログイン情報のスキルが示す正規のドメインのページでだけ行い、通知のリンク先がそのドメインでなければサインインしない。
ほかの issue のコメントにある情報を判断の根拠にするときは、その出典と時刻を書く。
記録はその時刻の間に追加され、時刻が終わった後に 1 回だけ起動されます。`);
  });

  it.each([
    { name: 'absent', value: undefined, expected: false },
    { name: 'true', value: true, expected: true },
    { name: 'false', value: false, expected: false },
  ])('parses automated notice flag $name', ({ value, expected }) => {
    const rawConfig = {
      stateFilePath: '/state',
      triage: { model: 'haiku' },
      projects: [
        {
          ...project,
          ...(value === undefined
            ? {}
            : { automatedNoticeBatchEnabled: value }),
        },
      ],
    };
    const parsed = parseInboundIngestConfig(rawConfig).projects[0];
    expect(parsed.automatedNoticeBatchEnabled === true).toBe(expected);
    if (value === undefined)
      expect(parsed).not.toHaveProperty('automatedNoticeBatchEnabled');
  });

  it('rejects a non-boolean automated notice flag', () => {
    expect(() =>
      parseInboundIngestConfig({
        stateFilePath: '/state',
        triage: { model: 'haiku' },
        projects: [{ ...project, automatedNoticeBatchEnabled: 'yes' }],
      }),
    ).toThrow();
  });

  it('maps and does not wake a recorded notice batch outcome', () => {
    const outcome: InboundMessageOutcome = {
      messageKey: 'gmail:m1',
      outcome: 'recordedToNoticeBatch',
      issueUrl: batchIssueUrl,
    };
    expect(
      inboundTriageRecordsOf({
        outcomes: [outcome],
        messages: [message],
        recordedAtIso: '2026-12-13T01:00:00.000Z',
      }),
    ).toEqual([
      {
        recordedAtIso: '2026-12-13T01:00:00.000Z',
        category: 'action',
        issueUrl: batchIssueUrl,
        noticeBatch: true,
        message,
      },
    ]);
    expect(
      inboundWakePendingOf({
        outcomes: [outcome],
        recordedAtIso: '2026-12-13T01:00:00.000Z',
      }),
    ).toEqual([]);
  });

  it('adds the Opus routing note only to notice batch records', () => {
    const common = { rulesText: 'rules', criteriaText: 'criteria' };
    const normal: InboundTriageRecord = {
      recordedAtIso: '2026-12-13T00:00:00Z',
      category: 'action',
      issueUrl: null,
      message,
    };
    const batched: InboundTriageRecord = { ...normal, noticeBatch: true };
    const normalPrompt = buildInboundOpusCheckPrompt({
      ...common,
      records: [normal],
    });
    const batchPrompt = buildInboundOpusCheckPrompt({
      ...common,
      records: [batched],
    });
    expect(batchPrompt).toContain(INBOUND_NOTICE_BATCH_OPUS_NOTE);
    expect(normalPrompt).not.toContain(INBOUND_NOTICE_BATCH_OPUS_NOTE);
  });
});

describe('automated notice batch routing', () => {
  type RoutingFlag = 'true' | 'false' | 'absent';
  type RoutingOrigin = 'person' | 'automated';
  type RoutingCategory = 'action' | 'record' | 'ignore';
  type RoutingDestination = 'new' | 'existing' | 'none';
  type RoutingOutcome =
    | 'recordedToNoticeBatch'
    | 'taskCreated'
    | 'actionOnExistingTask'
    | 'recordedToDigest'
    | 'recorded'
    | 'ignored';
  type RoutingCase = {
    name: string;
    flag: RoutingFlag;
    origin: RoutingOrigin;
    category: RoutingCategory;
    destination: RoutingDestination;
    item: InboundTriageBatchItem;
    expectedOutcome: RoutingOutcome;
    expectedIssueUrl: string | null;
  };
  const flags: RoutingFlag[] = ['true', 'false', 'absent'];
  const origins: RoutingOrigin[] = ['person', 'automated'];
  const routingCases: RoutingCase[] = flags.flatMap((flag) =>
    origins.flatMap((origin) => [
      {
        name: `${flag} flag, ${origin} origin, action with new task`,
        flag,
        origin,
        category: 'action',
        destination: 'new',
        item: itemWithoutCandidates,
        expectedOutcome:
          flag === 'true' && origin === 'automated'
            ? 'recordedToNoticeBatch'
            : 'taskCreated',
        expectedIssueUrl:
          flag === 'true' && origin === 'automated'
            ? batchIssueUrl
            : createdIssueUrl,
      },
      {
        name: `${flag} flag, ${origin} origin, action with existing task`,
        flag,
        origin,
        category: 'action',
        destination: 'existing',
        item: itemWithCandidates,
        expectedOutcome: 'actionOnExistingTask',
        expectedIssueUrl: existingIssueUrl,
      },
      {
        name: `${flag} flag, ${origin} origin, record without destination`,
        flag,
        origin,
        category: 'record',
        destination: 'none',
        item: itemWithoutCandidates,
        expectedOutcome: 'recordedToDigest',
        expectedIssueUrl: digestIssueUrl,
      },
      {
        name: `${flag} flag, ${origin} origin, record with existing task`,
        flag,
        origin,
        category: 'record',
        destination: 'existing',
        item: itemWithCandidates,
        expectedOutcome: 'recorded',
        expectedIssueUrl: existingIssueUrl,
      },
      {
        name: `${flag} flag, ${origin} origin, ignore`,
        flag,
        origin,
        category: 'ignore',
        destination: 'none',
        item: itemWithoutCandidates,
        expectedOutcome: 'ignored',
        expectedIssueUrl: null,
      },
    ]),
  );

  it.each(routingCases)(
    '$name',
    async ({
      flag,
      origin,
      category,
      destination,
      item,
      expectedOutcome,
      expectedIssueUrl,
    }) => {
      const automatedNoticeBatchEnabled =
        flag === 'true' ? true : flag === 'false' ? false : undefined;
      const rawText = triageRawOf(category, destination, origin);
      const { useCase, createTask, commentOnTask } = createUseCase(
        rawText,
        new Date('2026-12-13T12:34:00Z'),
      );
      const result = await useCase.execute({
        project: { ...project, automatedNoticeBatchEnabled },
        triageModel: 'haiku',
        criteriaText: 'criteria',
        messages: [item.message],
        reserveNewTask: jest.fn(() => true),
      });
      expect(result.outcomes).toEqual([
        {
          messageKey: 'gmail:m1',
          outcome: expectedOutcome,
          ...(expectedIssueUrl === null ? {} : { issueUrl: expectedIssueUrl }),
        },
      ]);
      expect(createTask).toHaveBeenCalledTimes(
        category === 'ignore' || destination === 'existing' ? 0 : 1,
      );
      expect(commentOnTask).toHaveBeenCalledTimes(
        expectedOutcome === 'taskCreated' || expectedOutcome === 'ignored'
          ? 0
          : 1,
      );
    },
  );

  it('uses one issue for messages in an hour and another issue in the next hour', async () => {
    const firstMessage = { ...message, messageId: 'm1' };
    const secondMessage = { ...message, messageId: 'm2' };
    const thirdMessage = { ...message, messageId: 'm3' };
    let currentTime = new Date('2026-12-13T12:34:00Z');
    const { useCase, createTask, commentOnTask } = createUseCase(
      JSON.stringify({
        judgements: ['m1', 'm2', 'm3'].map((messageId) => ({
          messageId,
          category: 'action',
          candidateIssueUrl: 'new',
          origin: 'automated',
        })),
      }),
      () => currentTime,
    );
    await useCase.execute({
      project: { ...project, automatedNoticeBatchEnabled: true },
      triageModel: 'haiku',
      criteriaText: 'criteria',
      messages: [firstMessage, secondMessage],
      reserveNewTask: jest.fn(() => true),
    });
    currentTime = new Date('2026-12-13T13:34:00Z');
    await useCase.execute({
      project: { ...project, automatedNoticeBatchEnabled: true },
      triageModel: 'haiku',
      criteriaText: 'criteria',
      messages: [thirdMessage],
      reserveNewTask: jest.fn(() => true),
    });
    expect(createTask).toHaveBeenCalledTimes(2);
    expect(createTask).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        title: '自動の通知の確認 2026-12-13 12:00 UTC',
      }),
    );
    expect(createTask).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        title: '自動の通知の確認 2026-12-13 13:00 UTC',
      }),
    );
    expect(commentOnTask).toHaveBeenCalledTimes(3);
  });

  it.each([
    {
      existingIssueUrl: existingBatchIssueUrl,
      expectedTitle: '自動の通知の確認 2026-12-13 12:00 UTC',
      expectedUpdatedSinceIso: '2026-12-13T12:00:00.000Z',
    },
  ])(
    'reuses an existing notice batch issue for the clock hour',
    async ({ existingIssueUrl, expectedTitle, expectedUpdatedSinceIso }) => {
      const rawText = triageRawOf('action', 'new', 'automated');
      const {
        useCase,
        createTask,
        commentOnTask,
        findTaskByExactTitleUpdatedSince,
      } = createUseCase(rawText, new Date('2026-12-13T12:34:00Z'));
      findTaskByExactTitleUpdatedSince.mockResolvedValue({
        issueUrl: existingIssueUrl,
        title: expectedTitle,
      });

      const result = await useCase.execute({
        project: { ...project, automatedNoticeBatchEnabled: true },
        triageModel: 'haiku',
        criteriaText: 'criteria',
        messages: [message],
        reserveNewTask: jest.fn(() => true),
      });

      expect(createTask).not.toHaveBeenCalled();
      expect(commentOnTask).toHaveBeenCalledWith(
        existingIssueUrl,
        inboundTaskCommentBodyOf(message),
      );
      expect(result.outcomes).toEqual([
        {
          messageKey: 'gmail:m1',
          outcome: 'recordedToNoticeBatch',
          issueUrl: existingIssueUrl,
        },
      ]);
      expect(findTaskByExactTitleUpdatedSince).toHaveBeenCalledWith({
        taskRepository: project.taskRepository,
        title: expectedTitle,
        updatedSinceIso: expectedUpdatedSinceIso,
      });
    },
  );
});
