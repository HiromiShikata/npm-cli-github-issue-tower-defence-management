import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundMeetingNotesDocumentRepository } from './adapter-interfaces/InboundMeetingNotesDocumentRepository';
import { inboundTaskCommentBodyOf } from '../services/inboundMessage/inboundTaskComment';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';
import { InboundSearchRateLimitError } from '../services/inboundMessage/inboundSearchRateLimit';

const firstUrl = 'https://github.com/example-owner/example-tasks/issues/1';
const secondUrl = 'https://github.com/example-owner/example-tasks/issues/2';
const createdUrl = 'https://github.com/example-owner/example-tasks/issues/3';
const documentUrl = 'https://docs.google.com/document/d/example-doc-id';
const browserReader = {
  kind: 'browserSession' as const,
  cdpEndpointUrl: 'http://127.0.0.1:9333',
};
const firstTask: CandidateTask = { issueUrl: firstUrl, title: 'First task' };
const secondTask: CandidateTask = { issueUrl: secondUrl, title: 'Second task' };
const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  meetingNotesDocumentReader: browserReader,
  meetingNotesSenderAddresses: ['sender@example.com'],
};

const message = (
  subject: string,
  body = documentUrl,
  senderAddress = 'sender@example.com',
): InboundMessage => ({
  messageId: 'message-1',
  channel: 'gmail',
  conversationId: 'thread-1',
  senderAddress,
  senderDisplayName: null,
  sentAtIso: '2026-12-13T00:00:00Z',
  subject,
  body,
  labelIds: [],
  isSentByMailbox: false,
});

type CreateTaskInput = Parameters<InboundTaskRepository['createTask']>[0];
type WorkflowState = {
  status: string;
  nextActionDate: Date | null;
  nextActionHour: number | null;
};
type TaskRepositoryWithWorkflowState = InboundTaskRepository & {
  findOpenTaskCandidatesByKeywords: (
    keywords: readonly string[],
  ) => Promise<Array<{ issueUrl: string; title: string }>>;
  readIssueWorkflowState: (issueUrl: string) => Promise<WorkflowState>;
  updateIssueWorkflowState: (
    issueUrl: string,
    change: { status: string | null; clearNextAction: boolean },
  ) => Promise<void>;
};

type Fakes = {
  triage: jest.Mock;
  search: jest.Mock;
  keywordSearch: jest.Mock;
  comment: jest.Mock<Promise<void>, [string, string]>;
  createTask: jest.Mock<Promise<CandidateTask>, [CreateTaskInput]>;
  reader: jest.Mock;
  readIssueWorkflowState: jest.Mock<Promise<WorkflowState>, [string]>;
  updateIssueWorkflowState: jest.Mock<
    Promise<void>,
    [string, { status: string | null; clearNextAction: boolean }]
  >;
  threadMatches: CandidateTask[];
  processed: Set<string>;
};

const fakesWith = (
  triageReplies: string[],
  readerResult: string | Error = 'Meeting document text',
  workflowStates: Record<string, WorkflowState> = {},
  keywordResults: CandidateTask[] = [],
  threadMatches: CandidateTask[] = [],
): Fakes => {
  const processed = new Set<string>();
  let triageCall = 0;
  return {
    triage: jest.fn(async () => ({
      rawText: triageReplies[triageCall++],
      inputTokens: 1,
      outputTokens: 1,
    })),
    search: jest.fn(async () => [firstTask, secondTask]),
    keywordSearch: jest.fn(async () => keywordResults),
    comment: jest.fn<Promise<void>, [string, string]>(async () => undefined),
    createTask: jest.fn(async (_input: CreateTaskInput) => ({
      issueUrl: createdUrl,
      title: 'Proposal',
    })),
    reader: jest.fn(async () => {
      if (readerResult instanceof Error) throw readerResult;
      return readerResult;
    }),
    readIssueWorkflowState: jest.fn(async (issueUrl: string) => {
      const state = workflowStates[issueUrl];
      if (state === undefined)
        throw new Error(`missing workflow state: ${issueUrl}`);
      return state;
    }),
    updateIssueWorkflowState: jest.fn(
      async (
        _issueUrl: string,
        _change: { status: string | null; clearNextAction: boolean },
      ) => undefined,
    ),
    threadMatches,
    processed,
  };
};

const run = async (
  fakes: Fakes,
  inboundMessage: InboundMessage,
  projectConfig: InboundIngestProjectConfig = project,
) => {
  const taskRepository: TaskRepositoryWithWorkflowState = {
    searchOpenTasksMentioning: fakes.search,
    findOpenTaskCandidatesByKeywords: fakes.keywordSearch,
    searchOpenTasksRecordingConversation: jest.fn(
      async () => fakes.threadMatches,
    ),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: fakes.comment,
    createTask: fakes.createTask,
    readIssueWorkflowState: fakes.readIssueWorkflowState,
    updateIssueWorkflowState: fakes.updateIssueWorkflowState,
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => fakes.processed.has(key),
    markProcessed: jest.fn(async (keys: string[]) =>
      keys.forEach((key) => fakes.processed.add(key)),
    ),
  };
  const triageRepository: InboundTriageRepository = { runTriage: fakes.triage };
  const meetingNotesDocumentRepository: InboundMeetingNotesDocumentRepository =
    {
      readDocumentText: fakes.reader,
    };
  return new ProcessInboundMessagesUseCase({
    triageRepository,
    taskRepository,
    processedStateRepository,
    sentMessagesOfThread: jest.fn(async () => []),
    meetingNotesDocumentRepository,
  }).execute({
    project: projectConfig,
    triageModel: 'example-model',
    criteriaText: 'criteria',
    messages: [inboundMessage],
    reserveNewTask: () => true,
  });
};

const actionTriage = (candidateIssueUrl: string) =>
  JSON.stringify({
    judgements: [
      { messageId: 'message-1', category: 'action', candidateIssueUrl },
    ],
  });

const analysisWith = (items: unknown[]) =>
  JSON.stringify({ summary: 'Meeting summary', items });

describe('ProcessInboundMessagesUseCase meeting notes', () => {
  it.each([
    {
      name: 'address from the same mailbox',
      senderAddress: 'sender@example.com',
    },
    { name: 'address from another sender', senderAddress: 'other@example.com' },
  ])(
    'reads the linked document of a notes mail from any sender: $name',
    async ({ senderAddress }) => {
      const fakes = fakesWith([actionTriage(firstUrl)]);

      await run(
        fakes,
        message('Notes: weekly meeting', documentUrl, senderAddress),
      );

      expect(fakes.reader).toHaveBeenCalledTimes(1);
    },
  );

  it('uses one reader input object and records an action item on the copied task', async () => {
    const fakes = fakesWith([
      actionTriage(firstUrl),
      analysisWith([
        {
          text: 'Record this action',
          title: 'Action title',
          story: 'Action story',
          sentence: 'Action sentence',
          sourceExcerpt: 'Action excerpt',
          searchKeywords: ['first action'],
          relatedIssueUrl: firstUrl,
        },
      ]),
    ]);

    await run(fakes, message('Notes: weekly meeting'));

    expect(fakes.reader).toHaveBeenCalledWith({
      documentUrl,
      reader: browserReader,
    });
    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining('Record this action'),
    );
  });

  it('records a missing reader configuration as a failure on the copied task', async () => {
    const fakes = fakesWith([actionTriage(firstUrl)]);

    await run(fakes, message('Notes: weekly meeting'), {
      ...project,
      meetingNotesDocumentReader: undefined,
    });

    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining('not configured'),
    );
  });

  it('records a reader failure on the copied task', async () => {
    const fakes = fakesWith(
      [actionTriage(firstUrl)],
      new Error('reader failed'),
    );

    await run(fakes, message('Notes: weekly meeting'));

    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      inboundTaskCommentBodyOf(message('Notes: weekly meeting')),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining('Reason: reader failed'),
    );
  });

  it('creates a proposal task with a reader failure when triage ignores the notes mail', async () => {
    const fakes = fakesWith(
      [
        JSON.stringify({
          judgements: [{ messageId: 'message-1', category: 'ignore' }],
        }),
      ],
      new Error('reader failed'),
    );

    await run(fakes, message('Notes: weekly meeting'));

    expect(fakes.createTask.mock.calls[0][0].body).toContain(
      'Reason: reader failed',
    );
    expect(fakes.comment).not.toHaveBeenCalled();
  });

  it('records the document failure when the notes mail has no document link', async () => {
    const fakes = fakesWith([actionTriage(firstUrl)]);

    await run(fakes, message('Notes: weekly meeting', 'No document link'));

    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining('Reason: no document link in the notification'),
    );
    expect(fakes.reader).not.toHaveBeenCalled();
  });

  it('puts the document link in the failure comment even when it follows a long body', async () => {
    const fakes = fakesWith([actionTriage(firstUrl)]);

    await run(
      fakes,
      message('Notes: weekly meeting', `${'x'.repeat(600)} ${documentUrl}`),
      { ...project, meetingNotesDocumentReader: undefined },
    );

    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining(`Document: ${documentUrl}`),
    );
  });

  it('keeps recording the items when the copy comment fails after the document read', async () => {
    const fakes = fakesWith([
      actionTriage(firstUrl),
      analysisWith([
        {
          text: 'Record this action',
          title: 'Action title',
          story: 'Action story',
          sentence: 'Action sentence',
          sourceExcerpt: 'Action excerpt',
          searchKeywords: ['first action'],
          relatedIssueUrl: firstUrl,
        },
      ]),
    ]);
    const copyBody = inboundTaskCommentBodyOf(message('Notes: weekly meeting'));
    fakes.comment.mockImplementation(async (issueUrl: string, body: string) => {
      if (issueUrl === firstUrl && body === copyBody)
        throw new Error('copy comment failed');
    });

    const result = await run(fakes, message('Notes: weekly meeting'));

    expect(result.outcomes).not.toContainEqual(
      expect.objectContaining({ outcome: 'failed' }),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining('Record this action'),
    );
    expect(fakes.processed).toContain('gmail:message-1');
  });

  it('lists the items of a notes mail from an unlisted sender for approval without writing to open tasks', async () => {
    const fakes = fakesWith(
      [
        actionTriage(firstUrl),
        analysisWith([
          {
            text: 'Unlisted action',
            title: 'Unlisted title',
            story: 'Unlisted story',
            sentence: 'Unlisted sentence',
            sourceExcerpt: 'Unlisted excerpt',
            searchKeywords: ['unlisted action'],
            relatedIssueUrl: firstUrl,
          },
        ]),
      ],
      'Meeting document text',
      {
        [firstUrl]: {
          status: 'Awaiting Owner',
          nextActionDate: new Date('2026-12-20T00:00:00Z'),
          nextActionHour: null,
        },
      },
    );

    await run(
      fakes,
      message('Notes: weekly meeting', documentUrl, 'other@example.com'),
    );

    expect(fakes.reader).toHaveBeenCalledTimes(1);
    expect(fakes.updateIssueWorkflowState).not.toHaveBeenCalled();
    expect(fakes.comment).not.toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining('Unlisted action'),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining('not in meetingNotesSenderAddresses'),
    );
    expect(fakes.createTask.mock.calls[0][0].body).toContain('Unlisted title');
  });

  it('writes to open tasks for the default notes sender when no sender list is configured', async () => {
    const fakes = fakesWith(
      [
        actionTriage(firstUrl),
        analysisWith([
          {
            text: 'First action',
            title: 'Complete the first action',
            story: 'First meeting action',
            sentence: 'Complete the first action this week.',
            sourceExcerpt: 'The first action will be completed this week.',
            searchKeywords: ['first action'],
            relatedIssueUrl: firstUrl,
          },
        ]),
      ],
      'Meeting document text',
      {
        [firstUrl]: {
          status: 'Awaiting Owner',
          nextActionDate: new Date('2026-12-20T00:00:00Z'),
          nextActionHour: null,
        },
      },
    );
    const projectWithoutSenders: InboundIngestProjectConfig = {
      ...project,
      meetingNotesSenderAddresses: undefined,
    };

    await run(
      fakes,
      message('Notes: weekly meeting', documentUrl, 'gemini-notes@google.com'),
      projectWithoutSenders,
    );

    expect(fakes.updateIssueWorkflowState).toHaveBeenCalledWith(firstUrl, {
      status: 'Awaiting Workspace',
      clearNextAction: false,
    });
  });

  it('does not write to open tasks for another sender when no sender list is configured', async () => {
    const fakes = fakesWith(
      [
        actionTriage(firstUrl),
        analysisWith([
          {
            text: 'First action',
            title: 'Complete the first action',
            story: 'First meeting action',
            sentence: 'Complete the first action this week.',
            sourceExcerpt: 'The first action will be completed this week.',
            searchKeywords: ['first action'],
            relatedIssueUrl: firstUrl,
          },
        ]),
      ],
      'Meeting document text',
      {
        [firstUrl]: {
          status: 'Awaiting Owner',
          nextActionDate: new Date('2026-12-20T00:00:00Z'),
          nextActionHour: null,
        },
      },
    );
    const projectWithoutSenders: InboundIngestProjectConfig = {
      ...project,
      meetingNotesSenderAddresses: undefined,
    };

    await run(
      fakes,
      message('Notes: weekly meeting', documentUrl, 'other@example.com'),
      projectWithoutSenders,
    );

    expect(fakes.updateIssueWorkflowState).not.toHaveBeenCalled();
    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining('not in meetingNotesSenderAddresses'),
    );
  });

  it('reads a transcript notification as meeting notes', async () => {
    const fakes = fakesWith([actionTriage(firstUrl)]);

    await run(fakes, message('Transcript: HR weekly'));

    expect(fakes.reader).toHaveBeenCalledTimes(1);
  });

  it('moves an Awaiting Owner task to Awaiting Workspace after recording its comment and leaves its next action', async () => {
    const fakes = fakesWith(
      [
        actionTriage(firstUrl),
        analysisWith([
          {
            text: 'First action',
            title: 'Complete the first action',
            story: 'First meeting action',
            sentence: 'Complete the first action this week.',
            sourceExcerpt: 'The first action will be completed this week.',
            searchKeywords: ['first action'],
            relatedIssueUrl: firstUrl,
          },
        ]),
      ],
      'Meeting document text',
      {
        [firstUrl]: {
          status: 'Awaiting Owner',
          nextActionDate: new Date('2026-12-20T00:00:00Z'),
          nextActionHour: null,
        },
      },
    );

    await run(fakes, message('Notes: weekly meeting'));

    expect(fakes.updateIssueWorkflowState).toHaveBeenCalledTimes(1);
    expect(fakes.updateIssueWorkflowState).toHaveBeenCalledWith(firstUrl, {
      status: 'Awaiting Workspace',
      clearNextAction: false,
    });
    expect(fakes.comment.mock.invocationCallOrder[1]).toBeLessThan(
      fakes.updateIssueWorkflowState.mock.invocationCallOrder[0],
    );
  });

  it('does not update an Icebox task without a next action and lists it under Neither', async () => {
    const fakes = fakesWith(
      [
        actionTriage(firstUrl),
        analysisWith([
          {
            text: 'Icebox action',
            title: 'Review the Icebox action',
            story: 'Icebox follow-up',
            sentence: 'Review the Icebox action at the next meeting.',
            sourceExcerpt:
              'We will review the Icebox action at the next meeting.',
            searchKeywords: ['first action'],
            relatedIssueUrl: firstUrl,
          },
        ]),
      ],
      'Meeting document text',
      {
        [firstUrl]: {
          status: 'Icebox',
          nextActionDate: null,
          nextActionHour: null,
        },
      },
    );

    await run(fakes, message('Notes: weekly meeting'));

    expect(fakes.updateIssueWorkflowState).not.toHaveBeenCalled();
    expect(fakes.createTask.mock.calls[0][0].body).toContain(
      `Neither\n- ${firstUrl}`,
    );
  });

  it('records a workflow-state read failure on one copied task and processes the other recorded task', async () => {
    const fakes = fakesWith(
      [
        actionTriage(firstUrl),
        analysisWith([
          {
            text: 'First action',
            title: 'Complete the first action',
            story: 'First meeting action',
            sentence: 'Complete the first action this week.',
            sourceExcerpt: 'The first action will be completed this week.',
            searchKeywords: ['first action'],
            relatedIssueUrl: firstUrl,
          },
          {
            text: 'Second action',
            title: 'Complete the second action',
            story: 'Second meeting action',
            sentence: 'Complete the second action this week.',
            sourceExcerpt: 'The second action will be completed this week.',
            searchKeywords: ['second action'],
            relatedIssueUrl: secondUrl,
          },
        ]),
      ],
      'Meeting document text',
      {
        [secondUrl]: {
          status: 'Awaiting Quality Check',
          nextActionDate: null,
          nextActionHour: 9,
        },
      },
    );

    await run(fakes, message('Notes: weekly meeting'));

    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining('missing workflow state'),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      secondUrl,
      expect.stringContaining('Second action'),
    );
    expect(fakes.updateIssueWorkflowState).toHaveBeenCalledWith(secondUrl, {
      status: 'Awaiting Workspace',
      clearNextAction: false,
    });
  });

  it('builds the proposal body with two candidates and exact moved, cleared, and Neither groups', async () => {
    const fakes = fakesWith(
      [
        actionTriage(firstUrl),
        analysisWith([
          {
            text: 'Moved action',
            title: 'Moved title',
            story: 'Moved story',
            sentence: 'Moved sentence',
            sourceExcerpt: 'Moved excerpt',
            searchKeywords: ['first action'],
            relatedIssueUrl: firstUrl,
          },
          {
            text: 'Neither action',
            title: 'Neither title',
            story: 'Neither story',
            sentence: 'Neither sentence',
            sourceExcerpt: 'Neither excerpt',
            searchKeywords: ['second action'],
            relatedIssueUrl: secondUrl,
          },
          {
            text: 'Candidate one',
            title: 'Candidate one title',
            story: 'Candidate one story',
            sentence: 'Candidate one sentence',
            sourceExcerpt: 'Candidate one excerpt',
            searchKeywords: ['candidate action'],
            relatedIssueUrl: null,
          },
          {
            text: 'Candidate two',
            title: 'Candidate two title',
            story: 'Candidate two story',
            sentence: 'Candidate two sentence',
            sourceExcerpt: 'Candidate two excerpt',
            searchKeywords: ['candidate action'],
            relatedIssueUrl: null,
          },
        ]),
      ],
      'Meeting document text',
      {
        [firstUrl]: {
          status: 'Awaiting Owner',
          nextActionDate: new Date('2026-12-20T00:00:00Z'),
          nextActionHour: 10,
        },
        [secondUrl]: {
          status: 'Icebox',
          nextActionDate: null,
          nextActionHour: null,
        },
      },
    );

    await run(fakes, message('Notes: weekly meeting'));

    const body = fakes.createTask.mock.calls[0][0].body;
    expect(body).toContain(`Document: ${documentUrl}`);
    expect(body).toContain('Summary: Meeting summary');
    expect(body).toContain('Candidate one title');
    expect(body).toContain('Candidate two title');
    expect(body).toContain(`Moved to Awaiting Workspace\n- ${firstUrl}`);
    expect(body).toContain(
      `Next Action Date and Next Action Hour cleared\nNeither\n- ${secondUrl}`,
    );
    expect(body).not.toContain('unmatched');
    expect(body).toContain('Approve each candidate');
    const approvalSection = body.split('Approve each candidate')[1] ?? '';
    expect(approvalSection).toContain('Candidate one title');
    expect(approvalSection).toContain('Candidate two title');
  });

  it('lists a recorded item as Not recorded when its comment fails and records the other item', async () => {
    const fakes = fakesWith([
      JSON.stringify({
        judgements: [
          {
            messageId: 'message-1',
            category: 'action',
            candidateIssueUrl: firstUrl,
          },
          {
            messageId: 'message-1',
            category: 'action',
            candidateIssueUrl: secondUrl,
          },
        ],
      }),
      analysisWith([
        {
          text: 'First action',
          title: 'First title',
          story: 'First story',
          sentence: 'First sentence',
          sourceExcerpt: 'First excerpt',
          searchKeywords: ['first action'],
          relatedIssueUrl: firstUrl,
        },
        {
          text: 'Second action',
          title: 'Second title',
          story: 'Second story',
          sentence: 'Second sentence',
          sourceExcerpt: 'Second excerpt',
          searchKeywords: ['second action'],
          relatedIssueUrl: secondUrl,
        },
      ]),
    ]);
    fakes.comment.mockImplementation(
      async (_issueUrl: string, body: string) => {
        if (body.includes('First action')) throw new Error('comment failed');
      },
    );

    await run(fakes, message('Notes: weekly meeting'));

    const body = fakes.createTask.mock.calls[0][0].body;
    expect(body).toContain('Not recorded');
    expect(body).toContain('First title');
    expect(fakes.comment).toHaveBeenCalledWith(
      secondUrl,
      expect.stringContaining('Second action'),
    );
  });

  it('runs a keyword search between two analyses and records the second-pass match', async () => {
    const fakes = fakesWith(
      [
        actionTriage(firstUrl),
        analysisWith([
          {
            text: 'First pass action',
            title: 'First pass title',
            story: 'First pass story',
            sentence: 'First pass sentence',
            sourceExcerpt: 'First pass excerpt',
            searchKeywords: ['unrelated keyword'],
            relatedIssueUrl: null,
          },
        ]),
        analysisWith([
          {
            text: 'Second pass action',
            title: 'Second pass title',
            story: 'Second pass story',
            sentence: 'Second pass sentence',
            sourceExcerpt: 'Second pass excerpt',
            searchKeywords: ['matching task'],
            relatedIssueUrl: secondUrl,
          },
        ]),
      ],
      'Meeting document text',
      {},
      [secondTask],
    );

    await run(fakes, message('Notes: weekly meeting'));

    expect(fakes.keywordSearch).toHaveBeenCalledWith(['unrelated keyword']);
    expect(fakes.triage).toHaveBeenCalledTimes(3);
    expect(fakes.comment).toHaveBeenCalledWith(
      secondUrl,
      expect.stringContaining('Second pass action'),
    );
  });

  it('records a keyword search failure on the copied task without creating a proposal', async () => {
    const fakes = fakesWith([
      actionTriage(firstUrl),
      analysisWith([
        {
          text: 'Search failure action',
          title: 'Search failure title',
          story: 'Search failure story',
          sentence: 'Search failure sentence',
          sourceExcerpt: 'Search failure excerpt',
          searchKeywords: ['search failure'],
          relatedIssueUrl: firstUrl,
        },
      ]),
    ]);
    fakes.keywordSearch.mockRejectedValueOnce(
      new Error('keyword search failed'),
    );

    await run(fakes, message('Notes: weekly meeting'));

    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining('Reason: keyword search failed'),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('keeps the notes going on a keyword search rate limit and records the limit on the copy without a retry that would copy again', async () => {
    const fakes = fakesWith(
      [
        actionTriage(firstUrl),
        analysisWith([
          {
            text: 'Rate limited action',
            title: 'Rate limited title',
            story: 'Rate limited story',
            sentence: 'Rate limited sentence',
            sourceExcerpt: 'Rate limited excerpt',
            searchKeywords: ['rate limited action'],
            relatedIssueUrl: firstUrl,
          },
        ]),
      ],
      'Meeting document text',
      {
        [firstUrl]: {
          status: 'Icebox',
          nextActionDate: null,
          nextActionHour: null,
        },
      },
    );
    fakes.keywordSearch.mockRejectedValueOnce(
      new InboundSearchRateLimitError('search rate limited', 123),
    );

    const result = await run(fakes, message('Notes: weekly meeting'));

    expect(result.outcomes).not.toContainEqual(
      expect.objectContaining({ outcome: 'searchRateLimited' }),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining('rate limited'),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      firstUrl,
      expect.stringContaining('Rate limited action'),
    );
    expect(fakes.processed).toContain('gmail:message-1');
  });

  it('posts the copy comment to the action destination when the first recorded item is on another task', async () => {
    const fakes = fakesWith(
      [
        actionTriage(firstUrl),
        analysisWith([
          {
            text: 'Second task action',
            title: 'Second task title',
            story: 'Second task story',
            sentence: 'Second task sentence',
            sourceExcerpt: 'Second task excerpt',
            searchKeywords: ['second task'],
            relatedIssueUrl: secondUrl,
          },
        ]),
      ],
      'Meeting document text',
      {
        [secondUrl]: {
          status: 'Icebox',
          nextActionDate: null,
          nextActionHour: null,
        },
      },
    );

    await run(fakes, message('Notes: weekly meeting'));

    const firstTaskComments = fakes.comment.mock.calls.filter(
      ([issueUrl]) => issueUrl === firstUrl,
    );
    const secondTaskComments = fakes.comment.mock.calls.filter(
      ([issueUrl]) => issueUrl === secondUrl,
    );
    expect(firstTaskComments).toHaveLength(1);
    expect(firstTaskComments[0][1]).toContain('Subject: Notes: weekly meeting');
    expect(secondTaskComments).toHaveLength(1);
    expect(secondTaskComments[0][1]).toContain(
      'Meeting notes: Notes: weekly meeting',
    );
  });

  it('posts one copy comment when every analyzed item remains a candidate', async () => {
    const fakes = fakesWith([
      actionTriage(firstUrl),
      analysisWith([
        {
          text: 'Candidate action',
          title: 'Candidate title',
          story: 'Candidate story',
          sentence: 'Candidate sentence',
          sourceExcerpt: 'Candidate excerpt',
          searchKeywords: ['candidate action'],
          relatedIssueUrl: null,
        },
      ]),
    ]);

    await run(fakes, message('Notes: weekly meeting'));

    const firstTaskComments = fakes.comment.mock.calls.filter(
      ([issueUrl]) => issueUrl === firstUrl,
    );
    expect(firstTaskComments).toHaveLength(1);
    expect(firstTaskComments[0][1]).toContain('Subject: Notes: weekly meeting');
    expect(firstTaskComments[0][1]).not.toContain('Meeting notes:');
  });

  it('posts one copy comment when the analysis yields no items', async () => {
    const fakes = fakesWith([actionTriage(firstUrl), analysisWith([])]);

    await run(fakes, message('Notes: weekly meeting'));

    const firstTaskComments = fakes.comment.mock.calls.filter(
      ([issueUrl]) => issueUrl === firstUrl,
    );
    expect(firstTaskComments).toHaveLength(1);
    expect(firstTaskComments[0][1]).toContain('Subject: Notes: weekly meeting');
  });

  it('posts one copy comment to the thread-matched task when no item is recorded', async () => {
    const fakes = fakesWith(
      [
        actionTriage(firstUrl),
        analysisWith([
          {
            text: 'Candidate action',
            title: 'Candidate title',
            story: 'Candidate story',
            sentence: 'Candidate sentence',
            sourceExcerpt: 'Candidate excerpt',
            searchKeywords: ['candidate action'],
            relatedIssueUrl: null,
          },
        ]),
      ],
      'Meeting document text',
      {},
      [],
      [firstTask],
    );

    await run(fakes, message('Notes: weekly meeting'));

    const firstTaskComments = fakes.comment.mock.calls.filter(
      ([issueUrl]) => issueUrl === firstUrl,
    );
    expect(firstTaskComments).toHaveLength(1);
    expect(firstTaskComments[0][1]).toContain('Subject: Notes: weekly meeting');
    expect(firstTaskComments[0][1]).not.toContain('Meeting notes:');
  });
});
