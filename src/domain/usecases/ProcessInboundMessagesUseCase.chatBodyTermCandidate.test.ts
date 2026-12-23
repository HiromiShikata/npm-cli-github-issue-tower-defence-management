import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  maxNewTasksPer10Minutes: 5,
};

const dmMessage: InboundMessage = {
  messageId: 'MjR9VB9ZY8g',
  channel: 'chat',
  conversationId: 'dm/_CJAJKAAAAE',
  senderAddress: 'chat:102586173556780968463',
  senderDisplayName: null,
  sentAtIso: '2026-12-23T00:44:24.168Z',
  subject: '',
  body: 'API key details\nInspect this key’s metadata and configured permissions.\nMetadata\nName\nsurveyprotokey\nTracking ID\nkey_5B9R8I8ssXtGOim4\nSecret key\nsk-...dugA\nOwner\nkaz\nProject\nSurveyBridge\nProject ID\nproj_0DNHK9jozbADxgy7E32y06Hc\nStatus\nActive\nLast used\n2026年12月23日 0:20:19 (UTC)',
  labelIds: [],
  isSentByMailbox: false,
};

const openInvestigationTask: CandidateTask = {
  issueUrl: 'https://github.com/example-owner/example-tasks/issues/1133',
  title: 'サーベイブリッジのオープン AI の利用料急増を調べる',
  body: 'ゴール: SurveyBridge の OpenAI 利用料が急増した件を調べる',
};

type AnySearchCall = [string, string[]];

type Fakes = {
  search: jest.Mock;
  anySearch: jest.Mock<Promise<CandidateTask[]>, AnySearchCall>;
  triage: jest.MockedFunction<InboundTriageRepository['runTriage']>;
};

const fakesWith = (): Fakes => ({
  search: jest.fn(async () => []),
  anySearch: jest.fn(async (_repository: string, terms: string[]) =>
    terms.includes('SurveyBridge') ? [openInvestigationTask] : [],
  ),
  triage: jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async () => ({
    rawText: '{"judgements":[{"messageId":"MjR9VB9ZY8g","category":"ignore"}]}',
    inputTokens: 1,
    outputTokens: 1,
  })),
});

const execute = (
  fakes: Fakes,
  messages: InboundMessage[],
  recordsConversation = false,
  withAnySearch = true,
) => {
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.search,
    ...(withAnySearch ? { searchOpenTasksMentioningAny: fakes.anySearch } : {}),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    searchOpenTasksMentioningSentMessages: jest.fn(async () => []),
    taskRecordsConversation: async () => recordsConversation,
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: jest.fn(async () => undefined),
    createTask: jest.fn(async () => ({
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/1134',
      title: 'new',
    })),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed: jest.fn(async () => undefined),
  };
  const triageRepository: InboundTriageRepository = { runTriage: fakes.triage };
  return new ProcessInboundMessagesUseCase({
    taskRepository,
    processedStateRepository,
    triageRepository,
  }).execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages,
    reserveNewTask: () => true,
  });
};

describe('ProcessInboundMessagesUseCase chat body terms (defect 15)', () => {
  it('offers an open task that shares a distinctive body term with a chat message from another conversation', async () => {
    const fakes = fakesWith();

    await execute(fakes, [dmMessage]);

    const searchedTerms = fakes.anySearch.mock.calls.flatMap((call) => call[1]);
    expect(searchedTerms).toContain('SurveyBridge');
    const triageCall = fakes.triage.mock.calls[0];
    if (triageCall === undefined) throw new Error('triage was not called');
    expect(triageCall[0].prompt).toContain(
      `${openInvestigationTask.issueUrl} ${openInvestigationTask.title}`,
    );
  });

  it('does not search body terms for a chat message that has no distinctive term', async () => {
    const fakes = fakesWith();

    await execute(fakes, [
      {
        ...dmMessage,
        body: 'お世話になっております。明日の件、承知しました。',
      },
    ]);

    const searchedTerms = fakes.anySearch.mock.calls.flatMap((call) => call[1]);
    expect(searchedTerms).toEqual([]);
  });

  it('searches a labeled key name and a labeled project name from the chat body', async () => {
    const fakes = fakesWith();

    await execute(fakes, [
      {
        ...dmMessage,
        body: 'Metadata\nName\nsurveyprotokey\nTracking ID\nkey_5B9R8I8ssXtGOim4\nProject ID\nproj_0DNHK9jozbADxgy7E32y06Hc',
      },
    ]);

    const searchedTerms = fakes.anySearch.mock.calls.flatMap((call) => call[1]);
    expect(searchedTerms).toContain('surveyprotokey');
    expect(searchedTerms).not.toContain('Project');
    expect(searchedTerms).not.toContain('proj_0DNHK9jozbADxgy7E32y06Hc');
  });

  it('keeps existing candidates in order and adds the body-term match after them', async () => {
    const existingCandidates = Array.from({ length: 9 }, (_, index) => ({
      issueUrl: `https://github.com/example-owner/example-tasks/issues/${2000 + index}`,
      title: `Existing sender task ${index + 1}`,
    }));
    const fakes = fakesWith();
    fakes.search.mockImplementation(
      async (): Promise<CandidateTask[]> => existingCandidates,
    );
    const senderMessage = {
      ...dmMessage,
      conversationId: 'spaces/AAAA',
      senderDisplayName: 'Taro Sato',
    };

    await execute(fakes, [senderMessage], true);

    const triageCall = fakes.triage.mock.calls[0];
    if (triageCall === undefined) throw new Error('triage was not called');
    const prompt = triageCall[0].prompt;
    for (const candidate of existingCandidates)
      expect(prompt).toContain(candidate.issueUrl);
    expect(prompt).toContain(openInvestigationTask.issueUrl);
    expect(prompt.indexOf(existingCandidates[8].issueUrl)).toBeLessThan(
      prompt.indexOf(openInvestigationTask.issueUrl),
    );
  });

  it('reserves the last slot for the body-term match when group candidates fill the cap', async () => {
    const existingCandidates = Array.from({ length: 10 }, (_, index) => ({
      issueUrl: `https://github.com/example-owner/example-tasks/issues/${2000 + index}`,
      title: `Existing sender task ${index + 1}`,
    }));
    const fakes = fakesWith();
    fakes.search.mockImplementation(
      async (): Promise<CandidateTask[]> => existingCandidates,
    );
    const senderMessage = {
      ...dmMessage,
      conversationId: 'spaces/AAAA',
      senderDisplayName: 'Taro Sato',
    };

    await execute(fakes, [senderMessage], true);

    const triageCall = fakes.triage.mock.calls[0];
    if (triageCall === undefined) throw new Error('triage was not called');
    const prompt = triageCall[0].prompt;
    for (const candidate of existingCandidates.slice(0, 9))
      expect(prompt).toContain(candidate.issueUrl);
    expect(prompt).toContain(openInvestigationTask.issueUrl);
    expect(prompt).not.toContain(existingCandidates[9].issueUrl);
  });
  it('searches each body term separately when the repository has no combined search', async () => {
    const fakes = fakesWith();
    fakes.search.mockImplementation(
      async (_repository: string, term: string): Promise<CandidateTask[]> =>
        term === 'SurveyBridge' ? [openInvestigationTask] : [],
    );

    await execute(fakes, [dmMessage], false, false);

    const searchedTerms = fakes.search.mock.calls.map(
      (call: [string, string]) => call[1],
    );
    expect(searchedTerms).toContain('SurveyBridge');
    const triageCall = fakes.triage.mock.calls[0];
    if (triageCall === undefined) throw new Error('triage was not called');
    expect(triageCall[0].prompt).toContain(openInvestigationTask.issueUrl);
  });
});
