import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundNextActionRepository } from './adapter-interfaces/InboundNextActionRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-org/example-tasks',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const waitingTask: CandidateTask = {
  issueUrl: 'https://github.com/example-org/example-tasks/issues/1',
  title: 'Example service maintenance follow-up',
};
const createdTask: CandidateTask = {
  issueUrl: 'https://github.com/example-org/example-tasks/issues/2',
  title: '【重要】Example service: maintenance finished',
};

const message: InboundMessage = {
  messageId: 'message-1',
  channel: 'gmail',
  conversationId: 'new-conversation',
  senderAddress: 'sender@example.com',
  sentAtIso: '2026-12-22T00:00:00Z',
  subject: '【重要】Example service: maintenance finished',
  body: 'Maintenance finished.',
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

type TriageCategory = 'action' | 'record';
type TriageRunInput = Parameters<InboundTriageRepository['runTriage']>[0];
type TriageRunResult = Awaited<
  ReturnType<InboundTriageRepository['runTriage']>
>;
type Fakes = {
  senderSearch: jest.Mock;
  waitingSearch: jest.Mock;
  mentionSearch: jest.Mock;
  mentionAnySearch: jest.Mock;
  conversationSearch: jest.Mock;
  taskRecordsConversation: jest.Mock;
  comment: jest.Mock;
  createTask: jest.Mock;
  triage: jest.Mock<Promise<TriageRunResult>, [TriageRunInput]>;
  errorSink: jest.Mock;
  clearNextAction: jest.Mock;
  markProcessed: jest.Mock;
};

const triageFor = (
  category: TriageCategory,
): jest.Mock<Promise<TriageRunResult>, [TriageRunInput]> =>
  jest.fn<Promise<TriageRunResult>, [TriageRunInput]>(async () => ({
    rawText: JSON.stringify({
      judgements: [
        {
          messageId: message.messageId,
          category,
          candidateIssueUrl:
            category === 'action' ? waitingTask.issueUrl : waitingTask.issueUrl,
        },
      ],
    }),
    inputTokens: 1,
    outputTokens: 1,
  }));

const fakesWith = (
  category: TriageCategory = 'action',
  senderSearch: jest.Mock = jest.fn(async () => [waitingTask]),
  waitingSearch: jest.Mock = jest.fn(async () => [waitingTask.issueUrl]),
): Fakes => ({
  senderSearch,
  waitingSearch,
  mentionSearch: jest.fn(async () => []),
  mentionAnySearch: jest.fn(async () => []),
  conversationSearch: jest.fn(async () => []),
  taskRecordsConversation: jest.fn(async () => true),
  comment: jest.fn(async () => undefined),
  createTask: jest.fn(async () => createdTask),
  triage: triageFor(category),
  errorSink: jest.fn(),
  clearNextAction: jest.fn(async () => true),
  markProcessed: jest.fn(async () => undefined),
});

const useCaseWith = (
  fakes: Fakes,
  options: {
    senderSearch?: boolean;
    waitingSearch?: boolean;
    nextActionRepository?: boolean;
  } = {},
  inboundMessage: InboundMessage = message,
) => {
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.mentionSearch,
    searchOpenTasksMentioningAny: fakes.mentionAnySearch,
    searchOpenTasksRecordingConversation: fakes.conversationSearch,
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    taskRecordsConversation: fakes.taskRecordsConversation,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: fakes.comment,
    createTask: fakes.createTask,
    ...(options.senderSearch === false
      ? {}
      : { searchOpenTasksRecordingSender: fakes.senderSearch }),
  };
  const nextActionRepository: InboundNextActionRepository = {
    clearNextActionIfSet: fakes.clearNextAction,
    ...(options.waitingSearch === false
      ? {}
      : { findIssueUrlsWithNextActionSet: fakes.waitingSearch }),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed: fakes.markProcessed,
  };
  const triageRepository: InboundTriageRepository = {
    runTriage: fakes.triage,
  };
  const useCase = new ProcessInboundMessagesUseCase({
    taskRepository,
    processedStateRepository,
    triageRepository,
    errorSink: fakes.errorSink,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    ...(options.nextActionRepository === false ? {} : { nextActionRepository }),
  });
  return useCase.execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: [inboundMessage],
    reserveNewTask: () => true,
  });
};

describe('ProcessInboundMessagesUseCase waiting sender follow-up', () => {
  it('lists a waiting sender task with its follow-up marker', async () => {
    const fakes = fakesWith();

    await useCaseWith(fakes);

    const prompt = fakes.triage.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).toContain(
      `${waitingTask.issueUrl} ${waitingTask.title} [waits for a follow-up from this sender]`,
    );
  });

  it.each([
    ['record', 'recorded'],
    ['action', 'actionOnExistingTask'],
  ] as const)(
    'records and clears the waiting task after a %s judgement',
    async (category, outcome) => {
      const fakes = fakesWith(category);
      const events: string[] = [];
      fakes.comment.mockImplementation(async () => events.push('comment'));
      fakes.clearNextAction.mockImplementation(async () => {
        events.push('clear');
        return true;
      });

      const result = await useCaseWith(fakes);

      expect(result.outcomes[0]?.outcome).toBe(outcome);
      expect(fakes.createTask).not.toHaveBeenCalled();
      expect(fakes.comment).toHaveBeenCalledWith(
        waitingTask.issueUrl,
        expect.any(String),
      );
      expect(fakes.clearNextAction).toHaveBeenCalledWith(waitingTask.issueUrl);
      expect(events).toEqual(['comment', 'clear']);
    },
  );

  it('does not list a sender task that is not waiting and creates a new task', async () => {
    const fakes = fakesWith(
      'action',
      jest.fn(async () => [waitingTask]),
      jest.fn(async () => []),
    );
    fakes.triage.mockImplementationOnce(async () => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: message.messageId,
            category: 'action',
            candidateIssueUrl: 'new',
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));

    const result = await useCaseWith(fakes);

    const prompt = fakes.triage.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).not.toContain(waitingTask.issueUrl);
    expect(result.outcomes[0]?.outcome).toBe('taskCreated');
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'has a different tracker key in its title',
      task: {
        ...waitingTask,
        title: '[XYZ-9] unrelated waiting task',
      },
      listed: false,
    },
    {
      name: 'has the message tracker key in its title',
      task: {
        ...waitingTask,
        title: '[ABC-2] matching waiting task',
      },
      listed: true,
    },
    {
      name: 'has the message tracker key in a task view URL in its body',
      task: {
        ...waitingTask,
        title: '[XYZ-9] matching waiting task',
        body: 'https://github.com/example-org/example-tasks/issues/ABC-2',
      },
      listed: true,
    },
  ])(
    'applies tracker-key eligibility to a waiting sender task that $name',
    async ({ task, listed }) => {
      const fakes = fakesWith(
        'action',
        jest.fn(async () => [task]),
        jest.fn(async () => [task.issueUrl]),
      );

      await useCaseWith(
        fakes,
        {},
        {
          ...message,
          subject: '[ABC-2] New request',
        },
      );

      const prompt = fakes.triage.mock.calls[0]?.[0].prompt ?? '';
      if (listed)
        expect(prompt).toContain(
          `${task.issueUrl} ${task.title} [waits for a follow-up from this sender]`,
        );
      else expect(prompt).not.toContain(task.issueUrl);
    },
  );

  it('passes the counterparty marker for a named subject waiting candidate from a different sender', async () => {
    const subjectWaitingTask = {
      ...waitingTask,
      title: 'Waiting task without the named counterparty',
      body: 'Waiting task body without the named counterparty or room number.',
    };
    const fakes = fakesWith(
      'action',
      jest.fn(async () => []),
      jest.fn(async () => [waitingTask.issueUrl]),
    );
    const namedSubjectSearch = jest.fn(
      async (_repository: string, term: string): Promise<CandidateTask[]> =>
        term === 'QZX' ? [subjectWaitingTask] : [],
    );
    fakes.mentionSearch = namedSubjectSearch;
    fakes.mentionAnySearch = namedSubjectSearch;

    const result = await useCaseWith(
      fakes,
      {},
      {
        ...message,
        senderAddress: 'different-sender@example.com',
        subject:
          '[ExamplePlatform] QZXさんからトークルームに連絡がありました (トークルームNo:12345678)',
      },
    );

    const prompt = fakes.triage.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).not.toContain(
      `${subjectWaitingTask.issueUrl} ${subjectWaitingTask.title} [waits for a follow-up from this sender]`,
    );
    expect(prompt).not.toContain(subjectWaitingTask.issueUrl);
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(fakes.clearNextAction).not.toHaveBeenCalled();
  });

  it('finds a waiting task by an expanded corporate display name from a relay sender', async () => {
    const task = {
      ...waitingTask,
      title: 'Inquiry follow-up',
      body: 'Waiting task body without the company name.',
    };
    const termSearch = jest.fn(
      async (_repository: string, term: string): Promise<CandidateTask[]> =>
        term === '株式会社サンプルハウジング' ? [task] : [],
    );
    const fakes = fakesWith(
      'action',
      jest.fn(async () => []),
      jest.fn(async () => [task.issueUrl]),
    );
    fakes.mentionSearch = termSearch;
    fakes.mentionAnySearch = termSearch;

    const result = await useCaseWith(
      fakes,
      {},
      {
        ...message,
        senderAddress: 'relay@example.com',
        senderDisplayName: '(株)サンプルハウジング',
        subject: 'お問い合わせの続報',
      },
    );

    expect(result.outcomes[0]?.outcome).toBe('actionOnExistingTask');
    expect(fakes.triage.mock.calls[0]?.[0].prompt).toContain(
      `${task.issueUrl} ${task.title} [waits for a follow-up from this sender]`,
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextAction).toHaveBeenCalledWith(task.issueUrl);
    expect(termSearch).toHaveBeenCalledWith(
      project.taskRepository,
      '株式会社サンプルハウジング',
      expect.objectContaining({ includeComments: true }),
    );
  });

  it('finds a waiting task by a contact address written in the task', async () => {
    const contactAddress = 'contact@example.com';
    const task = {
      ...waitingTask,
      title: 'Contact follow-up',
      body: `Contact: ${contactAddress}`,
    };
    const termSearch = jest.fn(
      async (_repository: string, term: string): Promise<CandidateTask[]> =>
        term === contactAddress ? [task] : [],
    );
    const fakes = fakesWith(
      'action',
      jest.fn(async () => []),
      jest.fn(async () => [task.issueUrl]),
    );
    fakes.mentionSearch = termSearch;
    fakes.mentionAnySearch = termSearch;

    const result = await useCaseWith(
      fakes,
      {},
      {
        ...message,
        senderAddress: contactAddress,
        senderDisplayName: null,
        subject: 'Re: ご連絡',
      },
    );

    expect(result.outcomes[0]?.outcome).toBe('actionOnExistingTask');
    expect(fakes.comment).toHaveBeenCalledWith(
      task.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextAction).toHaveBeenCalledWith(task.issueUrl);
    expect(termSearch).toHaveBeenCalledWith(
      project.taskRepository,
      contactAddress,
      expect.objectContaining({ includeComments: true }),
    );
  });

  it('finds a waiting task by a display name without a corporate form, matched with whitespace removed', async () => {
    const task = {
      ...waitingTask,
      title: 'Inquiry follow-up',
      body: 'Waiting task comment writes the name without a space.',
    };
    const termSearch = jest.fn(
      async (_repository: string, term: string): Promise<CandidateTask[]> =>
        term === 'サンプルハウジング' ? [task] : [],
    );
    const fakes = fakesWith(
      'action',
      jest.fn(async () => []),
      jest.fn(async () => [task.issueUrl]),
    );
    fakes.mentionSearch = termSearch;
    fakes.mentionAnySearch = termSearch;

    await useCaseWith(
      fakes,
      {},
      {
        ...message,
        senderAddress: 'relay@example.com',
        senderDisplayName: 'サンプル ハウジング',
        subject: 'お問い合わせの続報',
      },
    );

    expect(fakes.triage.mock.calls[0]?.[0].prompt ?? '').not.toContain(
      task.issueUrl,
    );
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(fakes.clearNextAction).not.toHaveBeenCalled();
    expect(termSearch).toHaveBeenCalledWith(
      project.taskRepository,
      'サンプル ハウジング',
      expect.objectContaining({ includeComments: true }),
    );
    expect(termSearch).toHaveBeenCalledWith(
      project.taskRepository,
      'サンプルハウジング',
      expect.objectContaining({ includeComments: true }),
    );
  });

  it('does not search a generic display name equal to the sender address', async () => {
    const termSearch = jest.fn(
      async (
        _repository: string,
        _term: string,
        _options?: { includeComments?: boolean },
      ): Promise<CandidateTask[]> => [],
    );
    const fakes = fakesWith(
      'action',
      jest.fn(async () => []),
      jest.fn(async () => []),
    );
    fakes.mentionSearch = termSearch;
    fakes.mentionAnySearch = termSearch;
    fakes.triage.mockImplementationOnce(async () => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: message.messageId,
            category: 'action',
            candidateIssueUrl: 'new',
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));

    await useCaseWith(
      fakes,
      {},
      {
        ...message,
        senderAddress: 'relay@example.com',
        senderDisplayName: 'relay@example.com',
        subject: 'お問い合わせの続報',
      },
    );

    const sentCommentSearchTerms = termSearch.mock.calls
      .filter(([, , options]) => options?.includeComments === true)
      .map(([, term]) => term);
    expect(sentCommentSearchTerms).toEqual(['relay@example.com']);
  });

  it.each([
    {
      name: 'sender address',
      term: 'contact@example.com',
      inbound: {
        ...message,
        senderAddress: 'contact@example.com',
        senderDisplayName: null,
      },
    },
    {
      name: 'expanded corporate display name',
      term: '株式会社サンプルハウジング',
      inbound: {
        ...message,
        senderAddress: 'relay@example.com',
        senderDisplayName: '(株)サンプルハウジング',
      },
    },
  ])(
    'does not list a non-waiting task found by the $name route',
    async ({ term, inbound }) => {
      const task = {
        ...waitingTask,
        title: 'Non-waiting task found by search',
        body: `Recorded ${term}`,
      };
      const termSearch = jest.fn(
        async (
          _repository: string,
          searchTerm: string,
        ): Promise<CandidateTask[]> => (searchTerm === term ? [task] : []),
      );
      const fakes = fakesWith(
        'action',
        jest.fn(async () => []),
        jest.fn(async () => []),
      );
      fakes.mentionSearch = termSearch;
      fakes.mentionAnySearch = termSearch;
      fakes.triage.mockImplementationOnce(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: message.messageId,
              category: 'action',
              candidateIssueUrl: 'new',
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      }));

      const result = await useCaseWith(fakes, {}, inbound);

      expect(result.outcomes[0]?.outcome).toBe('taskCreated');
      expect(fakes.triage.mock.calls[0]?.[0].prompt).not.toContain(
        task.issueUrl,
      );
    },
  );

  it.each([
    {
      name: 'records and clears a waiting task',
      waitingSearch: jest.fn(async () => [waitingTask.issueUrl]),
      triageCandidateIssueUrl: waitingTask.issueUrl,
      expectedOutcome: 'actionOnExistingTask',
      expectedError: null,
    },
    {
      name: 'does not record an open task that is not waiting',
      waitingSearch: jest.fn(async () => []),
      triageCandidateIssueUrl: 'new',
      expectedOutcome: 'taskCreated',
      expectedError: null,
    },
    {
      name: 'reports a waiting-task read failure',
      waitingSearch: jest.fn(async () => {
        throw new Error('subject waiting-task read failed');
      }),
      triageCandidateIssueUrl: 'new',
      expectedOutcome: 'failed',
      expectedError: 'subject waiting-task read failed',
    },
  ] as const)('handles a subject counterparty that $name', async (testCase) => {
    const subjectWaitingTask = {
      ...waitingTask,
      title: '[Example] Filing follow-up',
    };
    const fakes = fakesWith(
      'action',
      jest.fn(async () => []),
      testCase.waitingSearch,
    );
    fakes.mentionSearch.mockResolvedValue([subjectWaitingTask]);
    fakes.mentionAnySearch.mockResolvedValue([subjectWaitingTask]);
    fakes.triage.mockImplementationOnce(async () => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: message.messageId,
            category: 'action',
            candidateIssueUrl: testCase.triageCandidateIssueUrl,
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));

    const result = await useCaseWith(
      fakes,
      {},
      {
        ...message,
        senderAddress: 'different-sender@example.com',
        subject: '[Example] QZXさんからFiling completed',
      },
    );

    expect(result.outcomes[0]?.outcome).toBe(testCase.expectedOutcome);
    if (testCase.expectedError === null) {
      expect(fakes.errorSink).not.toHaveBeenCalled();
      if (testCase.expectedOutcome === 'actionOnExistingTask') {
        expect(fakes.comment).toHaveBeenCalledWith(
          waitingTask.issueUrl,
          expect.any(String),
        );
        expect(fakes.clearNextAction).toHaveBeenCalledWith(
          waitingTask.issueUrl,
        );
      } else {
        expect(fakes.comment).not.toHaveBeenCalled();
        expect(fakes.clearNextAction).not.toHaveBeenCalled();
      }
    } else {
      const outcome = result.outcomes[0];
      if (outcome?.outcome !== 'failed') throw new Error('Expected failure');
      expect(outcome.reason).toBe(testCase.expectedError);
      expect(fakes.errorSink).toHaveBeenCalledWith(expect.any(Error));
      expect(fakes.comment).not.toHaveBeenCalled();
      expect(fakes.markProcessed).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['same chat space', true],
    ['another chat space', false],
  ] as const)(
    'scopes a waiting sender task to the %s',
    async (_name, recordsConversation) => {
      const fakes = fakesWith();
      fakes.taskRecordsConversation.mockResolvedValue(recordsConversation);
      fakes.triage.mockImplementationOnce(async () => ({
        rawText: '{"names":[]}',
        inputTokens: 1,
        outputTokens: 1,
      }));

      const result = await useCaseWith(
        fakes,
        {},
        {
          ...message,
          messageId: 'spaces/A/messages/M1',
          channel: 'chat',
          conversationId: 'spaces/A/threads/T2',
          senderAddress: 'users/123',
          senderDisplayName: 'Chat sender',
          chatSpaceName: 'spaces/A',
        },
      );

      const prompt =
        fakes.triage.mock.calls.find((call) =>
          call[0].prompt.includes('candidate tasks:'),
        )?.[0].prompt ?? '';
      if (recordsConversation)
        expect(prompt).toContain(
          `${waitingTask.issueUrl} ${waitingTask.title} [waits for a follow-up from this sender]`,
        );
      else expect(prompt).not.toContain(waitingTask.issueUrl);
      expect(fakes.taskRecordsConversation).toHaveBeenCalledWith(
        waitingTask,
        'spaces/A',
      );
    },
  );

  it.each([
    ['task repository method is absent', { senderSearch: false }],
    ['next-action repository method is absent', { waitingSearch: false }],
    ['next-action repository is absent', { nextActionRepository: false }],
  ] as const)('keeps creating a new task when %s', async (_name, options) => {
    const fakes = fakesWith();
    fakes.triage.mockImplementationOnce(async () => ({
      rawText: JSON.stringify({
        judgements: [
          {
            messageId: message.messageId,
            category: 'action',
            candidateIssueUrl: 'new',
          },
        ],
      }),
      inputTokens: 1,
      outputTokens: 1,
    }));

    const result = await useCaseWith(fakes, options);

    const prompt = fakes.triage.mock.calls[0]?.[0].prompt ?? '';
    expect(prompt).not.toContain(waitingTask.issueUrl);
    expect(result.outcomes[0]?.outcome).toBe('taskCreated');
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    expect(fakes.errorSink).not.toHaveBeenCalled();
  });

  it.each([
    [
      'sender search',
      jest.fn(async () => {
        throw new Error('sender search failed');
      }),
      jest.fn(async () => [waitingTask.issueUrl]),
      'sender search failed',
    ],
    [
      'waiting-state read',
      jest.fn(async () => [waitingTask]),
      jest.fn(async () => {
        throw new Error('waiting-state read failed');
      }),
      'waiting-state read failed',
    ],
  ] as const)(
    'leaves the message unprocessed when the %s fails',
    async (_name, senderSearch, waitingSearch, expectedReason) => {
      const fakes = fakesWith('action', senderSearch, waitingSearch);
      fakes.triage.mockImplementationOnce(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: message.messageId,
              category: 'action',
              candidateIssueUrl: 'new',
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      }));

      const result = await useCaseWith(fakes);

      expect(result.outcomes[0]).toMatchObject({
        messageKey: 'gmail:message-1',
        outcome: 'failed',
      });
      const outcome = result.outcomes[0];
      if (outcome?.outcome !== 'failed') throw new Error('Expected failure');
      expect(outcome.reason).toBe(expectedReason);
      expect(fakes.createTask).not.toHaveBeenCalled();
      expect(fakes.comment).not.toHaveBeenCalled();
      expect(fakes.markProcessed).not.toHaveBeenCalled();
    },
  );

  it.each(['【最新情報】', '【本日限定】', '【受付完了】', '【ご利用明細】'])(
    'does not select a waiting task whose title contains generic heading %s',
    async (heading) => {
      const task = {
        ...waitingTask,
        title: `${heading} waiting task`,
      };
      const subject = `${heading} Filing completed`;
      const fakes = fakesWith(
        'action',
        jest.fn(async () => []),
        jest.fn(async () => [task.issueUrl]),
      );
      fakes.mentionSearch.mockResolvedValue([task]);
      fakes.mentionAnySearch.mockResolvedValue([task]);
      fakes.triage.mockImplementationOnce(async () => ({
        rawText: JSON.stringify({
          judgements: [
            {
              messageId: message.messageId,
              category: 'action',
              candidateIssueUrl: 'new',
            },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      }));

      const result = await useCaseWith(
        fakes,
        {},
        {
          ...message,
          senderAddress: 'different-sender@example.com',
          subject,
        },
      );

      const prompt = fakes.triage.mock.calls[0]?.[0].prompt ?? '';
      expect(prompt).not.toContain(
        `${task.issueUrl} ${task.title} [waits for a follow-up from the counterparty named in the subject]`,
      );
      expect(result.outcomes[0]?.outcome).toBe('taskCreated');
      expect(fakes.comment).not.toHaveBeenCalled();
      expect(fakes.clearNextAction).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      name: 'a short named counterparty found only by the comment search',
      subjectText: 'QZXさんから連絡がありました',
      term: 'QZX',
      expectedOutcome: null,
    },
    {
      name: 'a talk-room number found only by the comment search',
      subjectText: 'トークルームNo:12345678 の連絡です',
      term: '12345678',
      expectedOutcome: 'actionOnExistingTask',
    },
    {
      name: 'a corporate counterparty found only by the comment search',
      subjectText: '株式会社サンプル商事から連絡がありました',
      term: '株式会社サンプル商事',
      expectedOutcome: 'actionOnExistingTask',
    },
  ])(
    'records and clears a waiting task for $name',
    async ({ subjectText, term, expectedOutcome }) => {
      const task = {
        ...waitingTask,
        title: 'Waiting task without the subject terms',
        body: 'The subject terms occur only in a task comment.',
      };
      const fakes = fakesWith(
        'action',
        jest.fn(async () => []),
        jest.fn(async () => [task.issueUrl]),
      );
      const termSearch = jest.fn(
        async (
          _repository: string,
          searchedTerm: string,
        ): Promise<CandidateTask[]> => (searchedTerm === term ? [task] : []),
      );
      fakes.mentionSearch = termSearch;
      fakes.mentionAnySearch = termSearch;

      const result = await useCaseWith(
        fakes,
        {},
        {
          ...message,
          senderAddress: 'different-sender@example.com',
          subject: `[ExamplePlatform] ${subjectText}`,
        },
      );

      if (expectedOutcome === null) {
        expect(fakes.triage.mock.calls[0]?.[0].prompt ?? '').not.toContain(
          task.issueUrl,
        );
        expect(fakes.comment).not.toHaveBeenCalled();
        expect(fakes.clearNextAction).not.toHaveBeenCalled();
      } else if (expectedOutcome === 'taskCreated') {
        expect(fakes.createTask).toHaveBeenCalledTimes(1);
        expect(fakes.comment).not.toHaveBeenCalled();
        expect(fakes.clearNextAction).not.toHaveBeenCalled();
      } else {
        expect(result.outcomes[0]?.outcome).toBe('actionOnExistingTask');
        expect(fakes.createTask).not.toHaveBeenCalled();
        expect(fakes.comment).toHaveBeenCalledWith(
          task.issueUrl,
          expect.any(String),
        );
        expect(fakes.clearNextAction).toHaveBeenCalledWith(task.issueUrl);
      }
      expect(fakes.mentionSearch).toHaveBeenCalledWith(
        project.taskRepository,
        term,
        {
          includeTitle: true,
          includeComments: true,
          matchAsCounterpartyName: true,
        },
      );
    },
  );
});
