import type {
  CandidateTask,
  InboundMessage,
} from '../entities/inboundMessage/InboundMessage';
import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundProcessedStateRepository } from './adapter-interfaces/InboundProcessedStateRepository';
import type { InboundTaskRepository } from './adapter-interfaces/InboundTaskRepository';
import type { InboundTriageRepository } from './adapter-interfaces/InboundTriageRepository';
import type { InboundMeetingNotesDocumentRepository } from './adapter-interfaces/InboundMeetingNotesDocumentRepository';
import { ProcessInboundMessagesUseCase } from './ProcessInboundMessagesUseCase';

const relatedUrl = 'https://github.com/example-owner/example-tasks/issues/1';
const unmatchedUrl = 'https://github.com/example-owner/example-tasks/issues/2';
const documentUrl = 'https://docs.google.com/document/d/example-doc-id';
const relatedTask: CandidateTask = {
  issueUrl: relatedUrl,
  title: 'Related task',
};
const unmatchedTask: CandidateTask = {
  issueUrl: unmatchedUrl,
  title: 'Unmatched task',
};
const project: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-owner/example-tasks',
  criteriaFilePath: '/unused',
  skipLabelIds: [],
  newTaskLabelNames: ['inbound-message'],
  newTaskLabelRules: [],
  meetingNotesDocumentReader: {
    kind: 'browserSession',
    cdpEndpointUrl: 'http://127.0.0.1:9222',
  },
};

const message = (subject: string, body = documentUrl): InboundMessage => ({
  messageId: 'message-1',
  channel: 'gmail',
  conversationId: 'thread-1',
  senderAddress: 'sender@example.com',
  senderDisplayName: null,
  sentAtIso: '2026-12-13T00:00:00Z',
  subject,
  body,
  labelIds: [],
  isSentByMailbox: false,
});

type CreateTaskInput = Parameters<InboundTaskRepository['createTask']>[0];

type Fakes = {
  triage: jest.Mock;
  search: jest.Mock;
  comment: jest.Mock;
  createTask: jest.Mock<Promise<CandidateTask>, [CreateTaskInput]>;
  reader: jest.Mock;
  processed: Set<string>;
};

const fakesWith = (
  triageReplies: string[],
  readerResult: string | Error = 'Meeting document text',
): Fakes => {
  const processed = new Set<string>();
  let triageCall = 0;
  return {
    triage: jest.fn(async () => ({
      rawText: triageReplies[triageCall++],
      inputTokens: 1,
      outputTokens: 1,
    })),
    search: jest.fn(async () => [relatedTask, unmatchedTask]),
    comment: jest.fn(async () => undefined),
    createTask: jest.fn(async (_input: CreateTaskInput) => ({
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/3',
      title: 'Proposal',
    })),
    reader: jest.fn(async () => {
      if (readerResult instanceof Error) throw readerResult;
      return readerResult;
    }),
    processed,
  };
};

const run = async (
  fakes: Fakes,
  inboundMessage: InboundMessage,
  projectConfig: InboundIngestProjectConfig = project,
) => {
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: fakes.search,
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
    commentOnTask: fakes.comment,
    createTask: fakes.createTask,
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async (key) => fakes.processed.has(key),
    markProcessed: jest.fn(async (keys: string[]) =>
      keys.forEach((key) => fakes.processed.add(key)),
    ),
  };
  const triageRepository: InboundTriageRepository = { runTriage: fakes.triage };
  const meetingNotesDocumentRepository: InboundMeetingNotesDocumentRepository =
    { readDocumentText: fakes.reader };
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

describe('ProcessInboundMessagesUseCase meeting notes', () => {
  it('reads the document, records related items, and creates one proposal task', async () => {
    const fakes = fakesWith([
      JSON.stringify({
        judgements: [
          {
            messageId: 'message-1',
            category: 'action',
            candidateIssueUrl: relatedUrl,
          },
        ],
      }),
      JSON.stringify({
        summary: 'Meeting summary',
        items: [
          { text: 'Record this action', relatedIssueUrl: relatedUrl },
          { text: 'Follow up with owner', relatedIssueUrl: null },
        ],
      }),
    ]);
    await run(fakes, message('Notes: weekly meeting'));
    expect(fakes.reader).toHaveBeenCalledWith({
      documentUrl,
      reader: project.meetingNotesDocumentReader,
    });
    expect(fakes.triage).toHaveBeenCalledTimes(2);
    expect(fakes.comment).toHaveBeenCalledWith(
      relatedUrl,
      expect.stringContaining('Record this action'),
    );
    expect(fakes.createTask).toHaveBeenCalledTimes(1);
    const proposalBodies = fakes.createTask.mock.calls.map(
      ([proposal]) => proposal.body,
    );
    expect(proposalBodies).toHaveLength(1);
    expect(proposalBodies[0]).toContain(`- ${relatedUrl} Record this action`);
    expect(proposalBodies[0]).toContain('- Follow up with owner');
    expect(fakes.processed).toContain('gmail:message-1');
  });

  it('records a document failure on the copied task and still processes the mail', async () => {
    const fakes = fakesWith(
      [
        JSON.stringify({
          judgements: [
            {
              messageId: 'message-1',
              category: 'action',
              candidateIssueUrl: relatedUrl,
            },
          ],
        }),
      ],
      new Error('boom'),
    );
    await run(fakes, message('Notes: weekly meeting'));
    expect(fakes.comment).toHaveBeenCalledWith(
      relatedUrl,
      expect.stringContaining('Meeting notes document could not be opened.'),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      relatedUrl,
      expect.stringContaining('Reason: boom'),
    );
    expect(fakes.createTask).not.toHaveBeenCalled();
    expect(fakes.processed).toContain('gmail:message-1');
  });

  it('records a document failure on the task created for the notification', async () => {
    const createdUrl =
      'https://github.com/example-owner/example-tasks/issues/3';
    const fakes = fakesWith(
      [
        JSON.stringify({
          judgements: [
            {
              messageId: 'message-1',
              category: 'action',
              candidateIssueUrl: 'new',
            },
          ],
        }),
      ],
      new Error('boom'),
    );
    await run(fakes, message('Notes: weekly meeting'));
    expect(fakes.comment).toHaveBeenCalledWith(
      createdUrl,
      expect.stringContaining('Reason: boom'),
    );
    expect(fakes.processed).toContain('gmail:message-1');
  });

  it('creates a proposal task recording the document failure when triage ignores the notes mail', async () => {
    const fakes = fakesWith(
      [
        JSON.stringify({
          judgements: [
            {
              messageId: 'message-1',
              category: 'ignore',
            },
          ],
        }),
      ],
      new Error('boom'),
    );
    await run(fakes, message('Notes: weekly meeting'));
    const proposalBodies = fakes.createTask.mock.calls.map(
      ([proposal]) => proposal.body,
    );
    expect(proposalBodies).toHaveLength(1);
    expect(proposalBodies[0]).toContain('Reason: boom');
    expect(fakes.comment).not.toHaveBeenCalled();
    expect(fakes.processed).toContain('gmail:message-1');
  });

  it('does not read or analyze a non-notes mail', async () => {
    const fakes = fakesWith([
      JSON.stringify({
        judgements: [
          {
            messageId: 'message-1',
            category: 'action',
            candidateIssueUrl: relatedUrl,
          },
        ],
      }),
    ]);
    await run(fakes, message('Ordinary subject'));
    expect(fakes.reader).not.toHaveBeenCalled();
    expect(fakes.triage).toHaveBeenCalledTimes(1);
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('records a missing document link on the copied task', async () => {
    const fakes = fakesWith([
      JSON.stringify({
        judgements: [
          {
            messageId: 'message-1',
            category: 'action',
            candidateIssueUrl: relatedUrl,
          },
        ],
      }),
    ]);
    await run(
      fakes,
      message('Notes: weekly meeting', 'The notification has no link'),
    );
    expect(fakes.comment).toHaveBeenCalledWith(
      relatedUrl,
      expect.stringContaining('Reason: no document link in the notification'),
    );
    expect(fakes.reader).not.toHaveBeenCalled();
    expect(fakes.createTask).not.toHaveBeenCalled();
  });

  it('records that the document reader is not configured on the copied task', async () => {
    const fakes = fakesWith([
      JSON.stringify({
        judgements: [
          {
            messageId: 'message-1',
            category: 'action',
            candidateIssueUrl: relatedUrl,
          },
        ],
      }),
    ]);
    const unconfiguredProject = {
      ...project,
      meetingNotesDocumentReader: undefined,
    };

    await run(fakes, message('Notes: weekly meeting'), unconfiguredProject);

    expect(fakes.comment).toHaveBeenCalledWith(
      relatedUrl,
      expect.stringContaining('not configured'),
    );
  });
});
