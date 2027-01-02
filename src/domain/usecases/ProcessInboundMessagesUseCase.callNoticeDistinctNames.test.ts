import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { buildInboundDistinctiveNamesPrompt } from '../services/inboundMessage/inboundDistinctiveNames';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  projectUrl: 'https://github.com/users/example-owner/projects/7',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const callNotice: InboundMessage = {
  messageId: 'm1',
  channel: 'gmail',
  conversationId: 'thread-1',
  senderAddress: '090-0000-0000',
  senderDisplayName: null,
  sentAtIso: '2026-12-23T00:00:00Z',
  subject: '着信 090-0000-0000',
  body: 'Sample Cleaning Store North needs a callback.',
  labelIds: [],
  isSentByMailbox: false,
};

const nameTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/10',
  title: 'Sample Cleaning Store North investigation',
  body: 'Handle Sample Cleaning Store North alerts',
};

type Fakes = {
  triage: jest.MockedFunction<InboundTriageRepository['runTriage']>;
  search: jest.Mock;
  anySearch: jest.Mock;
  recordingSearch: jest.Mock;
  taskRecordsConversation: jest.Mock;
  commentOnTask: jest.Mock;
  createTask: jest.Mock;
};

const fakesWith = (
  extractionRawText = '{"names":["Sample Cleaning Store North"]}',
): Fakes => {
  const triage = jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async ({ prompt }) => {
    if (prompt === buildInboundDistinctiveNamesPrompt(callNotice))
      return { rawText: extractionRawText, inputTokens: 2, outputTokens: 3 };
    return {
      rawText: JSON.stringify({
        judgements: [{ messageId: 'm1', category: 'ignore' }],
      }),
      inputTokens: 1,
      outputTokens: 1,
    };
  });
  return {
    triage,
    search: jest.fn(async () => []),
    anySearch: jest.fn(async () => []),
    recordingSearch: jest.fn(async () => []),
    taskRecordsConversation: jest.fn(async () => false),
    commentOnTask: jest.fn(async () => undefined),
    createTask: jest.fn(async () => ({
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/12',
      title: 'Created task',
    })),
  };
};

const execute = (
  fakes: Fakes,
  message: InboundMessage = callNotice,
  errorSink?: (error: unknown) => void,
) => {
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.search,
    searchOpenTasksMentioningAny: fakes.anySearch,
    searchOpenTasksRecordingConversation: fakes.recordingSearch,
    taskRecordsConversation: fakes.taskRecordsConversation,
    commentOnTask: fakes.commentOnTask,
    createTask: fakes.createTask,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed: jest.fn(async () => undefined),
  };
  return new ProcessInboundMessagesUseCase({
    taskRepository,
    processedStateRepository,
    triageRepository: { runTriage: fakes.triage },
    threadIdOfRfcMessageId: jest.fn(async () => null),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
    errorSink,
  }).execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: [message],
    reserveNewTask: () => true,
  });
};

describe('ProcessInboundMessagesUseCase call notice distinctive names', () => {
  it('extracts a non-empty call notice body and appends the matching task with its shared name', async () => {
    const fakes = fakesWith();
    fakes.search.mockImplementation(async (_scope: unknown, term: string) =>
      term === 'Sample Cleaning Store North' ? [nameTask] : [],
    );

    await execute(fakes);

    expect(
      fakes.triage.mock.calls.filter(
        ([input]) =>
          input.prompt === buildInboundDistinctiveNamesPrompt(callNotice),
      ),
    ).toHaveLength(1);
    expect(fakes.search).toHaveBeenCalledWith(
      project,
      'Sample Cleaning Store North',
      expect.objectContaining({ ignoreWhitespace: true }),
    );
    expect(fakes.triage.mock.calls.at(-1)?.[0].prompt ?? '').toContain(
      '(shares name: Sample Cleaning Store North;',
    );
  });

  it('does not extract a ringing-only call notice or search a distinctive name', async () => {
    const fakes = fakesWith();

    await execute(fakes, { ...callNotice, body: '' });

    expect(fakes.triage).not.toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: buildInboundDistinctiveNamesPrompt({ ...callNotice, body: '' }),
      }),
    );
    expect(fakes.search).not.toHaveBeenCalledWith(
      project,
      'Sample Cleaning Store North',
      expect.anything(),
    );
  });

  it('does not extract a call notice whose body holds only the service footer', async () => {
    const footerOnlyNotice = {
      ...callNotice,
      body: '---\n上記はスマート留守電の自動通知です。',
    };
    const fakes = fakesWith();

    await execute(fakes, footerOnlyNotice);

    expect(fakes.triage).not.toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: buildInboundDistinctiveNamesPrompt(footerOnlyNotice),
      }),
    );
    expect(fakes.search).not.toHaveBeenCalledWith(
      project,
      'Sample Cleaning Store North',
      expect.anything(),
    );
  });

  it.each([
    {
      name: 'a non-call-notice non-chat message',
      message: { ...callNotice, subject: 'Message 000-0000-0000' },
      extracts: false,
    },
    {
      name: 'a chat message',
      message: {
        ...callNotice,
        channel: 'chat' as const,
        subject: 'Chat update',
        senderAddress: 'chat:1',
      },
      extracts: true,
    },
  ])(
    '$name keeps its distinctive-name extraction behavior',
    async ({ message, extracts }) => {
      const fakes = fakesWith();

      await execute(fakes, message);

      expect(
        fakes.triage.mock.calls.some(
          ([input]) =>
            input.prompt === buildInboundDistinctiveNamesPrompt(message),
        ),
      ).toBe(extracts);
    },
  );

  it.each([
    {
      name: 'triage rejection',
      rawText: null,
      errorText: 'name extraction failed',
    },
    { name: 'invalid JSON', rawText: 'not json', errorText: 'invalid JSON' },
  ])(
    'continues the batch and reports a distinctive-name extraction error through the error sink for $name',
    async ({ rawText, errorText }) => {
      const fakes = fakesWith(rawText ?? '{"names":[]}');
      if (rawText === null)
        fakes.triage.mockImplementationOnce(async () => {
          throw new Error('name extraction failed');
        });
      const errorSink = jest.fn<void, [unknown]>();
      const consoleError = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      try {
        const result = await execute(fakes, callNotice, errorSink);

        expect(result.outcomes).not.toContainEqual(
          expect.objectContaining({ outcome: 'failed' }),
        );
        expect(errorSink).toHaveBeenCalledTimes(1);
        const reported = errorSink.mock.calls[0][0];
        expect(reported).toBeInstanceOf(Error);
        const reportedMessage =
          reported instanceof Error ? reported.message : '';
        expect(reportedMessage).toContain(
          'Distinctive name extraction failed for call notice m1',
        );
        expect(reportedMessage).toContain(errorText);
        expect(consoleError).not.toHaveBeenCalled();
      } finally {
        consoleError.mockRestore();
      }
    },
  );
});

describe('ProcessInboundMessagesUseCase call notice latest pre-notice comment', () => {
  it('passes the newest pre-notice comment that contains the name and omits comments after the notice', async () => {
    const fakes = fakesWith();
    const taskWithComments: CandidateTask = {
      ...nameTask,
      commentRecords: [
        {
          createdAtIso: '2026-12-20T09:00:00Z',
          body: 'Sample Cleaning Store North asked about the older schedule.',
        },
        {
          createdAtIso: '2026-12-22T10:00:00Z',
          body: 'Sample Cleaning Store North asked for a callback on Tuesday.',
        },
        {
          createdAtIso: '2026-12-23T01:00:00Z',
          body: 'Sample Cleaning Store North sent a comment after the notice.',
        },
      ],
    };
    fakes.search.mockImplementation(async (_scope: unknown, term: string) =>
      term === 'Sample Cleaning Store North' ? [taskWithComments] : [],
    );

    await execute(fakes);

    const finalPrompt = fakes.triage.mock.calls.at(-1)?.[0].prompt ?? '';
    expect(finalPrompt).toContain(
      'comment recorded at 2026-12-22T10:00:00Z: Sample Cleaning Store North asked for a callback on Tuesday.',
    );
    expect(finalPrompt).not.toContain('2026-12-23T01:00:00Z');
    expect(finalPrompt).not.toContain('sent a comment after the notice');
    expect(finalPrompt).not.toContain('older schedule');
  });
});

describe('ProcessInboundMessagesUseCase call notice candidate order and name-only reading', () => {
  const manyNameTasks = (newestIndex: number): CandidateTask[] =>
    Array.from({ length: 12 }, (_, index) => {
      const number = 100 + index + 1;
      const newest = index === newestIndex;
      return {
        issueUrl: `https://github.com/example-owner/example-tasks/issues/${number}`,
        title: `Sample Cleaning Store North task ${number}`,
        body: 'Handle Sample Cleaning Store North alerts',
        commentRecords: [
          {
            createdAtIso: newest
              ? '2026-12-22T10:00:00Z'
              : '2026-12-01T10:00:00Z',
            body: 'Sample Cleaning Store North asked for a callback.',
          },
        ],
      };
    });

  it('orders name-matched candidates by their newest pre-notice comment before the cap of ten', async () => {
    const fakes = fakesWith();
    const tasks = manyNameTasks(11);
    fakes.search.mockImplementation(async (_scope: unknown, term: string) =>
      term === 'Sample Cleaning Store North' ? tasks : [],
    );

    await execute(fakes);

    const finalPrompt = fakes.triage.mock.calls.at(-1)?.[0].prompt ?? '';
    expect(finalPrompt).toContain('issues/112 ');
    expect(
      finalPrompt.match(/issues\/\d+ Sample Cleaning Store North task/g),
    ).toHaveLength(10);
  });

  it('asks the repository for every match so that a late newest comment is not cut before ordering', async () => {
    const fakes = fakesWith();
    const tasks = manyNameTasks(11);
    fakes.search.mockImplementation(
      async (_scope: unknown, term: string, options?: { limit?: number }) =>
        term === 'Sample Cleaning Store North'
          ? tasks.slice(0, options?.limit ?? 10)
          : [],
    );

    await execute(fakes);

    const finalPrompt = fakes.triage.mock.calls.at(-1)?.[0].prompt ?? '';
    expect(finalPrompt).toContain('issues/112 ');
  });

  it('tells the judge that a shared name alone is not evidence of the same matter', async () => {
    const fakes = fakesWith();
    fakes.search.mockImplementation(async (_scope: unknown, term: string) =>
      term === 'Sample Cleaning Store North' ? [nameTask] : [],
    );

    await execute(fakes);

    const finalPrompt = fakes.triage.mock.calls.at(-1)?.[0].prompt ?? '';
    expect(finalPrompt).toContain(
      'a shared name alone, or matched text that only records an earlier call from that name, is not evidence of the same matter; when the message states no matter and two or more candidates share a name, choose action for a new task',
    );
  });
});
