import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type {
  InboundTriageRepository,
  InboundTriageRunResult,
} from './adapter-interfaces/InboundTriageRepository';
import type { InboundNextActionRepository } from './adapter-interfaces/InboundNextActionRepository';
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

const meetingNotes: InboundMessage = {
  messageId: 'synthetic-notes',
  channel: 'gmail',
  conversationId: 'synthetic-thread',
  senderAddress: 'notes@example.test',
  senderDisplayName: null,
  sentAtIso: '2026-12-23T10:00:00Z',
  subject: "Notes: 'Atlas migration sync' 23 Dec 2026",
  body: 'Decisions and follow-up items.',
  labelIds: [],
  isSentByMailbox: false,
};

const qxVnMeetingNotes: InboundMessage = {
  ...meetingNotes,
  subject: "Notes: 'QX& VN' 23 Dec 2026",
};

const task = (
  issueNumber: string,
  title: string,
  body?: string,
): CandidateTask => ({
  issueUrl: `https://github.com/example-owner/example-tasks/issues/${issueNumber}`,
  title,
  body,
});

type Fakes = {
  triage: jest.MockedFunction<InboundTriageRepository['runTriage']>;
  search: jest.Mock;
  comment: jest.Mock;
  create: jest.Mock;
  clearNextAction: jest.Mock;
};

const run = async ({
  tasks,
  judgement,
  continuation,
  message = meetingNotes,
  distinctiveNames = '{"names":["Atlas","sync"]}',
  searchResultsByTerm,
  recordingTasks = [],
}: {
  tasks: CandidateTask[];
  judgement: string;
  continuation?: string | string[];
  message?: InboundMessage;
  distinctiveNames?: string;
  searchResultsByTerm?: ReadonlyMap<string, CandidateTask[]>;
  recordingTasks?: CandidateTask[];
}) => {
  const fakes: Fakes = {
    triage: jest.fn<
      ReturnType<InboundTriageRepository['runTriage']>,
      Parameters<InboundTriageRepository['runTriage']>
    >(),
    search: jest.fn(
      async (
        _repository: { taskRepository: string; projectUrl: string },
        searchText: string,
      ) =>
        searchResultsByTerm?.has(searchText)
          ? (searchResultsByTerm.get(searchText) ?? [])
          : tasks.filter((candidate) =>
              `${candidate.title}\n${candidate.body ?? ''}`
                .toLocaleLowerCase()
                .includes(searchText.toLocaleLowerCase()),
            ),
    ),
    comment: jest.fn(async () => undefined),
    create: jest.fn(async () => task('99', 'Created task')),
    clearNextAction: jest.fn(async () => true),
  };
  fakes.triage.mockImplementation(
    async ({ prompt }): Promise<InboundTriageRunResult> => {
      if (prompt.includes('{"names": string[]}'))
        return {
          rawText: distinctiveNames,
          inputTokens: 1,
          outputTokens: 1,
        };
      if (prompt.startsWith('Decide whether the inbound message continues'))
        return {
          rawText: Array.isArray(continuation)
            ? (continuation.shift() ?? '{"continuedTaskUrl":null}')
            : (continuation ?? '{"continuedTaskUrl":null}'),
          inputTokens: 1,
          outputTokens: 1,
        };
      return { rawText: judgement, inputTokens: 1, outputTokens: 1 };
    },
  );
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.search,
    searchOpenTasksRecordingConversation: jest.fn(async () => recordingTasks),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: fakes.comment,
    createTask: fakes.create,
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed: jest.fn(async () => undefined),
  };
  const nextActionRepository: InboundNextActionRepository = {
    clearNextActionIfSet: fakes.clearNextAction,
  };
  await new ProcessInboundMessagesUseCase({
    taskRepository,
    processedStateRepository,
    triageRepository: { runTriage: fakes.triage },
    nextActionRepository,
    threadIdOfRfcMessageId: jest.fn(async () => null),
  }).execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: [message],
    reserveNewTask: () => true,
  });
  return fakes;
};

describe('ProcessInboundMessagesUseCase meeting notes candidates', () => {
  it('offers distinctive-term tasks but excludes general-word-only tasks', async () => {
    const candidate = task('10', 'Prepare Atlas migration');
    const generalWordOnlyTask = task('11', 'Prepare weekly sync');
    const fakes = await run({
      tasks: [candidate, generalWordOnlyTask],
      judgement:
        '{"judgements":[{"messageId":"synthetic-notes","category":"ignore"}]}',
    });

    expect(fakes.search).toHaveBeenCalledWith(
      project,
      'Atlas',
      expect.anything(),
    );
    const triagePrompt = fakes.triage.mock.calls.find(([call]) =>
      call.prompt.includes(candidate.issueUrl),
    )?.[0].prompt;
    expect(triagePrompt).toContain(candidate.issueUrl);
    expect(triagePrompt).toContain('notes of the meeting');
    expect(triagePrompt).toMatch(/different date/i);
    expect(fakes.search).not.toHaveBeenCalledWith(
      project,
      'sync',
      expect.anything(),
    );
    expect(triagePrompt).not.toContain(generalWordOnlyTask.issueUrl);
  });

  it('searches the whole meeting name, then records a following task selected by the second check', async () => {
    const followingTask = task(
      '20',
      '2026-12-23 09:30Z の「QX& VN」で引き受けた作業を議事メモから記録先のタスクに記録する',
      'QX& VN meeting at 2026-12-23 09:30Z; records work taken on in it.',
    );
    const unrelatedDateTasks = [
      task('21', '2026-12-22 unrelated preparation'),
      task('22', '2026-12-24 unrelated follow-up'),
      task('23', '2026-12-21 unrelated matter'),
    ];
    const fakes = await run({
      message: qxVnMeetingNotes,
      tasks: unrelatedDateTasks,
      distinctiveNames: '{"names":[]}',
      searchResultsByTerm: new Map([
        ['QX& VN', [followingTask]],
        ['QX', []],
        ['VN', []],
      ]),
      judgement:
        '{"judgements":[{"messageId":"synthetic-notes","category":"action","candidateIssueUrl":"new"}]}',
      continuation: `{"continuedTaskUrl":"${followingTask.issueUrl}"}`,
    });

    expect(fakes.search).toHaveBeenCalledWith(
      project,
      'QX& VN',
      expect.objectContaining({ includeTitle: true, limit: 1000 }),
    );
    expect(fakes.search).not.toHaveBeenCalledWith(
      project,
      'QX',
      expect.anything(),
    );
    expect(fakes.search).not.toHaveBeenCalledWith(
      project,
      'VN',
      expect.anything(),
    );
    const secondCheckPrompt = fakes.triage.mock.calls.find(([call]) =>
      call.prompt.startsWith('Decide whether the inbound message continues'),
    )?.[0].prompt;
    expect(secondCheckPrompt).toContain(followingTask.issueUrl);
    expect(secondCheckPrompt).toContain('meeting date 2026-12-23');
    expect(secondCheckPrompt).toContain('prepares or follows');
    expect(fakes.comment).toHaveBeenCalledWith(
      followingTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextAction).toHaveBeenCalledWith(followingTask.issueUrl);
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it('orders appended meeting-name matches by meeting date, whole-name match, then the rest', async () => {
    const dateTask = task('24', '2026-12-23 preparation task');
    const sharedNameTask = task('25', 'QX& VN matter without an ISO date');
    const otherTask = task('26', 'VN matter without a date');
    const fakes = await run({
      message: qxVnMeetingNotes,
      tasks: [],
      distinctiveNames: '{"names":["QX","VN"]}',
      searchResultsByTerm: new Map([
        ['QX& VN', [sharedNameTask]],
        ['QX', [dateTask]],
        ['VN', [otherTask]],
      ]),
      judgement:
        '{"judgements":[{"messageId":"synthetic-notes","category":"action","candidateIssueUrl":"new"}]}',
      continuation: '{"continuedTaskUrl":null}',
    });

    const triagePrompt = fakes.triage.mock.calls.find(([call]) =>
      call.prompt.includes(dateTask.issueUrl),
    )?.[0].prompt;
    expect(triagePrompt).toBeDefined();
    if (triagePrompt === undefined) return;
    expect(triagePrompt.indexOf(dateTask.issueUrl)).toBeLessThan(
      triagePrompt.indexOf(sharedNameTask.issueUrl),
    );
    expect(triagePrompt.indexOf(sharedNameTask.issueUrl)).toBeLessThan(
      triagePrompt.indexOf(otherTask.issueUrl),
    );
  });

  it('does not add a full-name search when every meeting-name token is general', async () => {
    const fakes = await run({
      message: {
        ...meetingNotes,
        subject: "Notes: 'weekly sync' 23 Dec 2026",
      },
      tasks: [],
      distinctiveNames: '{"names":[]}',
      searchResultsByTerm: new Map([['weekly sync', []]]),
      judgement:
        '{"judgements":[{"messageId":"synthetic-notes","category":"ignore"}]}',
    });

    expect(fakes.search).not.toHaveBeenCalledWith(
      project,
      'weekly sync',
      expect.anything(),
    );
  });

  it('offers a task whose title has a different date', async () => {
    const candidate = task('12', '2026-12-22 Atlas preparation');
    const fakes = await run({
      tasks: [candidate],
      judgement:
        '{"judgements":[{"messageId":"synthetic-notes","category":"ignore"}]}',
    });

    expect(fakes.triage.mock.calls.at(-1)?.[0].prompt).toContain(
      candidate.issueUrl,
    );
  });

  it('records on a triage-selected task and clears its next action', async () => {
    const candidate = task('13', 'Prepare Atlas migration');
    const fakes = await run({
      tasks: [candidate],
      judgement: `{"judgements":[{"messageId":"synthetic-notes","category":"record","candidateIssueUrl":"${candidate.issueUrl}"}]}`,
    });

    expect(fakes.comment).toHaveBeenCalledWith(
      candidate.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextAction).toHaveBeenCalledWith(candidate.issueUrl);
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it('uses the body-aware second check to redirect a triage-selected task beyond the first twenty candidates', async () => {
    const tasks = Array.from({ length: 25 }, (_, index) =>
      task(String(300 + index), `Prepare Atlas migration ${index + 1}`),
    );
    const triageSelectedTask = tasks[0];
    const bodyAwareMatch = tasks[21];
    const fakes = await run({
      tasks,
      judgement: `{"judgements":[{"messageId":"synthetic-notes","category":"action","candidateIssueUrl":"${triageSelectedTask.issueUrl}"}]}`,
      continuation: `{"continuedTaskUrl":"${bodyAwareMatch.issueUrl}"}`,
    });

    const initialTriagePrompt = fakes.triage.mock.calls.find(([call]) =>
      call.prompt.includes(triageSelectedTask.issueUrl),
    )?.[0].prompt;
    expect(initialTriagePrompt).toBeDefined();
    expect(
      tasks.filter((candidate) =>
        initialTriagePrompt?.includes(candidate.issueUrl),
      ),
    ).toHaveLength(20);
    expect(fakes.comment).toHaveBeenCalledWith(
      bodyAwareMatch.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextAction).toHaveBeenCalledWith(bodyAwareMatch.issueUrl);
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it('keeps a triage-selected task when every body-aware second check returns null', async () => {
    const tasks = Array.from({ length: 25 }, (_, index) =>
      task(String(400 + index), `Prepare Atlas migration ${index + 1}`),
    );
    const triageSelectedTask = tasks[0];
    const fakes = await run({
      tasks,
      judgement: `{"judgements":[{"messageId":"synthetic-notes","category":"record","candidateIssueUrl":"${triageSelectedTask.issueUrl}"}]}`,
      continuation: [
        '{"continuedTaskUrl":null}',
        '{"continuedTaskUrl":null}',
        '{"continuedTaskUrl":null}',
      ],
    });

    const secondCheckPrompts = fakes.triage.mock.calls.filter(([call]) =>
      call.prompt.startsWith('Decide whether the inbound message continues'),
    );
    expect(secondCheckPrompts).toHaveLength(3);
    expect(
      secondCheckPrompts[0]?.[0].prompt.indexOf(triageSelectedTask.issueUrl),
    ).toBeLessThan(
      secondCheckPrompts[0]?.[0].prompt.indexOf(tasks[1].issueUrl) ?? -1,
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      triageSelectedTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextAction).toHaveBeenCalledWith(
      triageSelectedTask.issueUrl,
    );
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it('does not run a body-aware second check for a triage-selected task with at most twenty candidates', async () => {
    const tasks = Array.from({ length: 20 }, (_, index) =>
      task(String(500 + index), `Prepare Atlas migration ${index + 1}`),
    );
    const triageSelectedTask = tasks[0];
    const fakes = await run({
      tasks,
      judgement: `{"judgements":[{"messageId":"synthetic-notes","category":"record","candidateIssueUrl":"${triageSelectedTask.issueUrl}"}]}`,
      continuation: `{"continuedTaskUrl":"${tasks[1].issueUrl}"}`,
    });

    expect(
      fakes.triage.mock.calls.filter(([call]) =>
        call.prompt.startsWith('Decide whether the inbound message continues'),
      ),
    ).toHaveLength(0);
    expect(fakes.comment).toHaveBeenCalledWith(
      triageSelectedTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextAction).toHaveBeenCalledWith(
      triageSelectedTask.issueUrl,
    );
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it('runs the extra check when a shared-name candidate is hidden behind base candidates', async () => {
    const baseCandidates = Array.from({ length: 10 }, (_, index) =>
      task(String(600 + index), `Base meeting task ${index + 1}`),
    );
    const sharedNameCandidates = Array.from({ length: 15 }, (_, index) =>
      task(String(700 + index), `QX& VN meeting task ${index + 1}`),
    );
    const triageSelectedTask = sharedNameCandidates[0];
    const hiddenMatch = sharedNameCandidates[11];
    const fakes = await run({
      message: qxVnMeetingNotes,
      tasks: [],
      recordingTasks: baseCandidates,
      distinctiveNames: '{"names":["QX& VN"]}',
      searchResultsByTerm: new Map([['QX& VN', sharedNameCandidates]]),
      judgement: `{"judgements":[{"messageId":"synthetic-notes","category":"action","candidateIssueUrl":"${triageSelectedTask.issueUrl}"}]}`,
      continuation: [
        '{"continuedTaskUrl":null}',
        `{"continuedTaskUrl":"${hiddenMatch.issueUrl}"}`,
      ],
    });

    const initialTriagePrompt = fakes.triage.mock.calls.find(([call]) =>
      call.prompt.includes(triageSelectedTask.issueUrl),
    )?.[0].prompt;
    expect(initialTriagePrompt).toBeDefined();
    expect(initialTriagePrompt).toContain(baseCandidates[9].issueUrl);
    expect(initialTriagePrompt).toContain(sharedNameCandidates[9].issueUrl);
    expect(initialTriagePrompt).not.toContain(
      sharedNameCandidates[10].issueUrl,
    );
    expect(
      fakes.triage.mock.calls.filter(([call]) =>
        call.prompt.startsWith('Decide whether the inbound message continues'),
      ),
    ).toHaveLength(2);
    expect(fakes.comment).toHaveBeenCalledWith(
      hiddenMatch.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextAction).toHaveBeenCalledWith(hiddenMatch.issueUrl);
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it('records on a matching task beyond the first ten candidates', async () => {
    const tasks = Array.from({ length: 25 }, (_, index) =>
      task(String(100 + index), `Prepare Atlas migration ${index + 1}`),
    );
    const selectedTask = tasks[22];
    const fakes = await run({
      tasks,
      judgement:
        '{"judgements":[{"messageId":"synthetic-notes","category":"action","candidateIssueUrl":"new"}]}',
      continuation: [
        '{"continuedTaskUrl":null}',
        '{"continuedTaskUrl":null}',
        `{"continuedTaskUrl":"${selectedTask.issueUrl}"}`,
      ],
    });

    expect(fakes.search).toHaveBeenCalledWith(
      project,
      'Atlas',
      expect.objectContaining({ includeTitle: true, limit: 1000 }),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      selectedTask.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextAction).toHaveBeenCalledWith(selectedTask.issueUrl);
    expect(fakes.create).not.toHaveBeenCalled();
  });

  it('lists no more than ten candidates in every meeting-notes second check', async () => {
    const tasks = Array.from({ length: 25 }, (_, index) =>
      task(String(200 + index), `Prepare Atlas migration ${index + 1}`),
    );
    const fakes = await run({
      tasks,
      judgement:
        '{"judgements":[{"messageId":"synthetic-notes","category":"action","candidateIssueUrl":"new"}]}',
      continuation: [
        '{"continuedTaskUrl":null}',
        '{"continuedTaskUrl":null}',
        '{"continuedTaskUrl":null}',
      ],
    });

    const secondCheckPrompts = fakes.triage.mock.calls
      .map(([call]) => call.prompt)
      .filter((prompt) =>
        prompt.startsWith('Decide whether the inbound message continues'),
      );
    expect(secondCheckPrompts.length).toBeGreaterThan(0);
    const candidatesPerPrompt = secondCheckPrompts.map((prompt) =>
      tasks.filter((candidate) => prompt.includes(candidate.issueUrl)),
    );
    for (const candidates of candidatesPerPrompt) {
      expect(candidates.length).toBeGreaterThanOrEqual(1);
      expect(candidates.length).toBeLessThanOrEqual(10);
    }
    expect(
      new Set(
        candidatesPerPrompt.flat().map((candidate) => candidate.issueUrl),
      ),
    ).toEqual(new Set(tasks.map((candidate) => candidate.issueUrl)));
  });

  it('uses the body-aware second check to turn a new-task choice into a record', async () => {
    const candidate = task(
      '14',
      'Prepare Atlas migration',
      'This task prepares the Atlas meeting.',
    );
    const fakes = await run({
      tasks: [candidate],
      judgement:
        '{"judgements":[{"messageId":"synthetic-notes","category":"action","candidateIssueUrl":"new"}]}',
      continuation: `{"continuedTaskUrl":"${candidate.issueUrl}"}`,
    });

    expect(fakes.comment).toHaveBeenCalledWith(
      candidate.issueUrl,
      expect.any(String),
    );
    expect(fakes.clearNextAction).toHaveBeenCalledWith(candidate.issueUrl);
    expect(fakes.create).not.toHaveBeenCalled();
    const secondCheckPrompt = fakes.triage.mock.calls.find(([call]) =>
      call.prompt.startsWith('Decide whether the inbound message continues'),
    )?.[0].prompt;
    expect(secondCheckPrompt).toMatch(/notes of the meeting/i);
    expect(secondCheckPrompt).toMatch(/different date/i);
    expect(secondCheckPrompt).toContain(candidate.body ?? '');
  });

  it('creates a new task when the body-aware check finds no match', async () => {
    const candidate = task(
      '15',
      'Prepare Atlas migration',
      'Different matter.',
    );
    const fakes = await run({
      tasks: [candidate],
      judgement:
        '{"judgements":[{"messageId":"synthetic-notes","category":"action","candidateIssueUrl":"new"}]}',
      continuation: '{"continuedTaskUrl":null}',
    });

    expect(fakes.create).toHaveBeenCalledTimes(1);
    expect(fakes.comment).not.toHaveBeenCalledWith(
      candidate.issueUrl,
      expect.any(String),
    );
  });
});
