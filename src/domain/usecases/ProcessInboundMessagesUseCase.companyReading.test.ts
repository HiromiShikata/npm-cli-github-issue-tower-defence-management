import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundNextActionRepository } from './adapter-interfaces/InboundNextActionRepository';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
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

const transcriptCompany = '株式会社ミホンテッコー';
const readingByCompanyCore: Readonly<Record<string, readonly string[]>> = {
  見本鉄工: ['ミホンテッコウ'],
  架空商事: ['カクウショウジ'],
  ミホンテッコー: ['ミホンテッコー'],
};

const sameCompanyTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/50',
  title: '株式会社見本鉄工 見積もりの件',
};
const otherCompanyTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/51',
  title: '株式会社架空商事 依頼の件',
};

const voicemail: InboundMessage = {
  messageId: 'voicemail-reading-1',
  channel: 'gmail',
  conversationId: 'voicemail-thread-reading-1',
  senderAddress: 'notice@example.test',
  sentAtIso: '2026-12-26T00:00:00Z',
  subject: '(09000000003)さんから留守電メッセージ',
  body: `留守電の文字起こし: ${transcriptCompany}様より、折り返しのご依頼です。`,
  labelIds: [],
  isSentByMailbox: false,
  senderDisplayName: null,
};

type Judgement = {
  category: 'action' | 'ignore' | 'record';
  candidateIssueUrl?: string | null;
};

type TimingCallbacks = Pick<
  Parameters<ProcessInboundMessagesUseCase['execute']>[0],
  'onCandidateSearchStarted' | 'onCandidateSearchEnded'
>;

const run = async (
  judgement: Judgement,
  boardTasks: CandidateTask[] = [sameCompanyTask, otherCompanyTask],
  readingOverrides: Readonly<Record<string, readonly string[]>> = {},
  options: {
    messages?: InboundMessage[];
    callbacks?: TimingCallbacks;
    failCompanyReading?: boolean;
    events?: string[];
  } = {},
) => {
  const readingsByCompanyCore = {
    ...readingByCompanyCore,
    ...readingOverrides,
  };
  const messages = options.messages ?? [voicemail];
  const events = options.events ?? [];
  const runTriage = jest.fn(async ({ prompt }: { prompt: string }) => {
    if (prompt.startsWith('Give the katakana reading')) {
      events.push('reading');
      if (options.failCompanyReading) throw new Error('reading failed');
      const readings = Object.entries(readingsByCompanyCore)
        .filter(([core]) => prompt.split('\n').includes(core))
        .flatMap(([core, readings]) =>
          readings.map((reading) => ({ name: core, reading })),
        );
      return {
        rawText: JSON.stringify({ readings }),
        inputTokens: 1,
        outputTokens: 1,
      };
    }
    if (prompt.includes('shortlist'))
      return {
        rawText: JSON.stringify({ names: ['見本鉄工'] }),
        inputTokens: 1,
        outputTokens: 1,
      };
    return {
      rawText: JSON.stringify({
        judgements: messages.map((message) => ({
          messageId: message.messageId,
          ...judgement,
        })),
      }),
      inputTokens: 1,
      outputTokens: 1,
    };
  });
  const triageRepository: InboundTriageRepository = { runTriage };
  const searchOpenTasksMentioning = jest.fn(
    async (
      _repository: { taskRepository: string; projectUrl: string },
      _searchText: string,
    ): Promise<CandidateTask[]> => {
      return [];
    },
  );
  const listOpenBoardTasks = jest.fn(
    async (): Promise<CandidateTask[]> => boardTasks,
  );
  const createTask = jest.fn(async () => ({
    issueUrl: 'https://github.com/example-owner/example-tasks/issues/99',
    title: 'new task',
  }));
  const commentOnTask = jest.fn(async () => undefined);
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning,
    listOpenBoardTasks,
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask,
    createTask,
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: jest.fn(async () => false),
    markProcessed: jest.fn(async () => undefined),
  };
  const nextActionRepository: InboundNextActionRepository = {
    clearNextActionIfSet: jest.fn(async () => true),
  };

  await new ProcessInboundMessagesUseCase({
    taskRepository,
    triageRepository,
    processedStateRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
    nextActionRepository,
    skippedMessageLog: { append: jest.fn(async () => undefined) },
  }).execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages,
    reserveNewTask: () => true,
    ...options.callbacks,
  });

  return {
    runTriage,
    searchOpenTasksMentioning,
    listOpenBoardTasks,
    createTask,
    commentOnTask,
    events,
  };
};

const promptsOf = (runTriage: { mock: { calls: unknown[][] } }): string[] =>
  runTriage.mock.calls.map(([call]) =>
    typeof call === 'object' && call !== null && 'prompt' in call
      ? String(call.prompt)
      : '',
  );

describe('ProcessInboundMessagesUseCase company name reading match', () => {
  it('reports candidate search around company reading for a single message', async () => {
    const events: string[] = [];
    await run(
      { category: 'record', candidateIssueUrl: null },
      undefined,
      undefined,
      {
        events,
        callbacks: {
          onCandidateSearchStarted: (messageKey) =>
            events.push(`search-started:${messageKey}`),
          onCandidateSearchEnded: (messageKey) =>
            events.push(`search-ended:${messageKey}`),
        },
      },
    );

    expect(events).toEqual([
      'search-started:gmail:voicemail-reading-1',
      'reading',
      'search-ended:gmail:voicemail-reading-1',
    ]);
  });

  it('reports candidate search around company reading for every message in a multi-message batch', async () => {
    const secondVoicemail: InboundMessage = {
      ...voicemail,
      messageId: 'voicemail-reading-2',
      conversationId: 'voicemail-thread-reading-2',
      body: '留守電の文字起こし: 株式会社架空商事様より、折り返しのご依頼です。',
    };
    const events: string[] = [];
    await run({ category: 'ignore' }, [], undefined, {
      messages: [voicemail, secondVoicemail],
      events,
      callbacks: {
        onCandidateSearchStarted: (messageKey) =>
          events.push(`search-started:${messageKey}`),
        onCandidateSearchEnded: (messageKey) =>
          events.push(`search-ended:${messageKey}`),
      },
    });

    expect(events).toEqual([
      'search-started:gmail:voicemail-reading-1',
      'reading',
      'search-ended:gmail:voicemail-reading-1',
      'search-started:gmail:voicemail-reading-2',
      'reading',
      'search-ended:gmail:voicemail-reading-2',
    ]);
  });

  it('reports candidate search end when company reading fails', async () => {
    const events: string[] = [];
    await run({ category: 'ignore' }, undefined, undefined, {
      events,
      failCompanyReading: true,
      callbacks: {
        onCandidateSearchStarted: (messageKey) =>
          events.push(`search-started:${messageKey}`),
        onCandidateSearchEnded: (messageKey) =>
          events.push(`search-ended:${messageKey}`),
      },
    });

    expect(events).toEqual([
      'search-started:gmail:voicemail-reading-1',
      'reading',
      'search-ended:gmail:voicemail-reading-1',
    ]);
  });

  it('offers the open board task whose company name reads the same and records the voicemail there when the triage judges the same matter', async () => {
    const fakes = await run({
      category: 'record',
      candidateIssueUrl: sameCompanyTask.issueUrl,
    });

    expect(fakes.listOpenBoardTasks).toHaveBeenCalledWith(project);
    expect(
      promptsOf(fakes.runTriage).some(
        (prompt) =>
          prompt.includes('shares name: 見本鉄工') &&
          prompt.includes('read the same as ミホンテッコー'),
      ),
    ).toBe(true);
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      sameCompanyTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('does not record the voicemail on a reading match whose matter the triage judges different, and creates a new task as before', async () => {
    const fakes = await run({
      category: 'record',
      candidateIssueUrl: null,
    });

    expect(fakes.commentOnTask).not.toHaveBeenCalledWith(
      sameCompanyTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('shortlists board names and then reads them before matching', async () => {
    const duplicateSameCompanyTask: CandidateTask = {
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/201',
      title: '株式会社見本鉄工 別件',
    };
    const boardTasks = [sameCompanyTask, duplicateSameCompanyTask];
    for (let index = 0; index < 50; index += 1)
      boardTasks.push({
        issueUrl: `https://github.com/example-owner/example-tasks/issues/${300 + index}`,
        title: `株式会社架空会社${index} 依頼の件`,
      });
    const fakes = await run(
      { category: 'record', candidateIssueUrl: sameCompanyTask.issueUrl },
      boardTasks,
    );

    expect(
      fakes.runTriage.mock.calls.some(([call]) =>
        call.prompt.includes('shortlist'),
      ),
    ).toBe(true);
    expect(
      promptsOf(fakes.runTriage).some(
        (prompt) =>
          prompt.includes('Give the katakana reading') &&
          prompt.includes('見本鉄工') &&
          prompt.includes('ミホンテッコー'),
      ),
    ).toBe(true);
    expect(
      promptsOf(fakes.runTriage).some((prompt) =>
        prompt.includes('shares name: 見本鉄工'),
      ),
    ).toBe(true);
    expect(
      promptsOf(fakes.runTriage).some((prompt) =>
        prompt.includes(duplicateSameCompanyTask.issueUrl),
      ),
    ).toBe(true);
    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      sameCompanyTask.issueUrl,
      expect.any(String),
    );
  });

  it('does not match a shortlisted board name without a matching reading', async () => {
    const boardTasks = [sameCompanyTask];
    for (let index = 0; index < 51; index += 1)
      boardTasks.push({
        issueUrl: `https://github.com/example-owner/example-tasks/issues/${400 + index}`,
        title: `株式会社架空会社${index} 依頼の件`,
      });
    const fakes = await run(
      { category: 'record', candidateIssueUrl: null },
      boardTasks,
      { 見本鉄工: ['マッチシナイ'] },
    );

    expect(fakes.commentOnTask).not.toHaveBeenCalledWith(
      sameCompanyTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  const soundAlikeTask: CandidateTask = {
    issueUrl: 'https://github.com/example-owner/example-tasks/issues/52',
    title: '株式会社桜田 の件',
  };
  const soundAlikeVoicemail: InboundMessage = {
    messageId: 'voicemail-reading-sound-alike-1',
    channel: 'gmail',
    conversationId: 'voicemail-thread-reading-sound-alike-1',
    senderAddress: 'notification@example.test',
    sentAtIso: '2026-12-26T00:00:00Z',
    subject: '(03-0000-0000)さんから留守電メッセージ',
    body: 'お世話になります株式会社サクラダの鈴木と申します…',
    labelIds: [],
    isSentByMailbox: false,
    senderDisplayName: null,
  };

  const runSoundAlike = async (judgement: Judgement) => {
    const runTriage = jest.fn(async ({ prompt }: { prompt: string }) => {
      if (prompt.startsWith('Give the katakana reading')) {
        const readings = [
          { name: 'サクラダ', reading: 'サクラダ' },
          { name: '桜田', reading: 'サクラダ' },
        ].filter(({ name }) => prompt.includes(name));
        return {
          rawText: JSON.stringify({ readings }),
          inputTokens: 1,
          outputTokens: 1,
        };
      }
      return {
        rawText: JSON.stringify({
          judgements: [
            { messageId: soundAlikeVoicemail.messageId, ...judgement },
          ],
        }),
        inputTokens: 1,
        outputTokens: 1,
      };
    });
    const searchOpenTasksMentioning = jest.fn(
      async (
        _repository: { taskRepository: string; projectUrl: string },
        _searchText: string,
      ): Promise<CandidateTask[]> => [],
    );
    const listOpenBoardTasks = jest.fn(async (): Promise<CandidateTask[]> => [
      soundAlikeTask,
    ]);
    const commentOnTask = jest.fn(async () => undefined);
    const createTask = jest.fn(async () => ({
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/100',
      title: 'new task',
    }));
    const taskRepository: InboundTaskRepository = {
      searchOpenTasksMentioning,
      listOpenBoardTasks,
      searchOpenTasksRecordingConversation: jest.fn(async () => []),
      findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
      commentOnTask,
      createTask,
    };
    const processedStateRepository: InboundProcessedStateRepository = {
      isProcessed: jest.fn(async () => false),
      markProcessed: jest.fn(async () => undefined),
    };
    const nextActionRepository: InboundNextActionRepository = {
      clearNextActionIfSet: jest.fn(async () => true),
    };

    await new ProcessInboundMessagesUseCase({
      taskRepository,
      triageRepository: { runTriage },
      processedStateRepository,
      threadIdOfRfcMessageId: jest.fn(async () => null),
      nextActionRepository,
      skippedMessageLog: { append: jest.fn(async () => undefined) },
    }).execute({
      project,
      triageModel: 'triage-model',
      criteriaText: 'criteria',
      messages: [soundAlikeVoicemail],
      reserveNewTask: () => true,
    });

    return {
      searchOpenTasksMentioning,
      listOpenBoardTasks,
      createTask,
      commentOnTask,
    };
  };

  it('records a voicemail on the open task whose company name has the same reading', async () => {
    const fakes = await runSoundAlike({
      category: 'record',
      candidateIssueUrl: soundAlikeTask.issueUrl,
    });

    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      soundAlikeTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('does not record a voicemail on a same-reading task when triage judges a different matter', async () => {
    const fakes = await runSoundAlike({
      category: 'record',
      candidateIssueUrl: null,
    });

    expect(fakes.commentOnTask).not.toHaveBeenCalledWith(
      soundAlikeTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });
});

describe('ProcessInboundMessagesUseCase company name reading match in the task body and comments', () => {
  const bodyOnlyTask: CandidateTask = {
    issueUrl: 'https://github.com/example-owner/example-tasks/issues/52',
    title: '見積もりの件',
    body: '株式会社見本鉄工の見積もりについての依頼です。',
  };
  const commentOnlyTask: CandidateTask = {
    issueUrl: 'https://github.com/example-owner/example-tasks/issues/53',
    title: '依頼の件',
    commentBodies: ['株式会社見本鉄工から、見積もりの連絡がありました。'],
  };

  it('reads the company name from the task body and records the voicemail there when the triage judges the same matter', async () => {
    const fakes = await run(
      { category: 'record', candidateIssueUrl: bodyOnlyTask.issueUrl },
      [bodyOnlyTask],
    );

    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      bodyOnlyTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('reads the company name from the non-inbound comments and records the voicemail there when the triage judges the same matter', async () => {
    const fakes = await run(
      { category: 'record', candidateIssueUrl: commentOnlyTask.issueUrl },
      [commentOnlyTask],
    );

    expect(fakes.commentOnTask).toHaveBeenCalledWith(
      commentOnlyTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('does not record the voicemail on a comment-only reading match whose matter the triage judges different, and creates a new task as before', async () => {
    const fakes = await run({ category: 'record', candidateIssueUrl: null }, [
      commentOnlyTask,
    ]);

    expect(fakes.commentOnTask).not.toHaveBeenCalledWith(
      commentOnlyTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });
});
