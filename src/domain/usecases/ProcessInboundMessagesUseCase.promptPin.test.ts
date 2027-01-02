import { createHash } from 'crypto';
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

const chatMessage: InboundMessage = {
  messageId: 'chat-1',
  channel: 'chat',
  conversationId: 'conversation-1',
  senderAddress: 'chat:1',
  senderDisplayName: null,
  sentAtIso: '2026-12-23T00:00:00Z',
  subject: 'Chat update',
  body: 'Sample Alpha Shop and Sample Beta Shop need a callback.',
  labelIds: [],
  isSentByMailbox: false,
};

const meetingNote: InboundMessage = {
  messageId: 'notes-1',
  channel: 'gmail',
  conversationId: 'thread-2',
  senderAddress: 'notes@example.test',
  senderDisplayName: null,
  sentAtIso: '2026-12-23T00:00:00Z',
  subject: "Notes: 'Sample Weekly Sync' 22 Dec 2026",
  body: 'Sample meeting notes body.',
  labelIds: [],
  isSentByMailbox: false,
};

const tasksFor = (name: string, count: number): CandidateTask[] =>
  Array.from({ length: count }, (_, index) => ({
    issueUrl: `https://github.com/example-owner/example-tasks/issues/${name.length * 100 + index + 1}`,
    title: `${name} task ${index + 1}`,
    body: `Handle ${name} alerts`,
  }));

const finalPromptOf = async (
  message: InboundMessage,
  rawNames: string,
  namesByTerm: Record<string, CandidateTask[]>,
): Promise<string> => {
  const prompts: string[] = [];
  const extractionPrompt = buildInboundDistinctiveNamesPrompt(message);
  const triage = jest.fn<
    ReturnType<InboundTriageRepository['runTriage']>,
    Parameters<InboundTriageRepository['runTriage']>
  >(async ({ prompt }) => {
    prompts.push(prompt);
    if (prompt === extractionPrompt)
      return { rawText: rawNames, inputTokens: 1, outputTokens: 1 };
    return {
      rawText: JSON.stringify({
        judgements: [{ messageId: message.messageId, category: 'ignore' }],
      }),
      inputTokens: 1,
      outputTokens: 1,
    };
  });
  const taskRepository: InboundTaskRepository = {
    searchOpenTasksMentioning: jest.fn(
      async (_scope, term: string) => namesByTerm[term] ?? [],
    ),
    searchOpenTasksMentioningAny: jest.fn(async () => []),
    searchOpenTasksRecordingConversation: jest.fn(async () => []),
    taskRecordsConversation: jest.fn(async () => false),
    commentOnTask: jest.fn(async () => undefined),
    createTask: jest.fn(async () => ({
      issueUrl: 'https://github.com/example-owner/example-tasks/issues/999',
      title: 'Created task',
    })),
    findTaskByExactTitleUpdatedSince: jest.fn(async () => null),
  };
  const processedStateRepository: InboundProcessedStateRepository = {
    isProcessed: async () => false,
    markProcessed: jest.fn(async () => undefined),
  };
  await new ProcessInboundMessagesUseCase({
    taskRepository,
    processedStateRepository,
    triageRepository: { runTriage: triage },
    threadIdOfRfcMessageId: jest.fn(async () => null),
    skippedMessageLog: { append: jest.fn(async () => undefined) },
  }).execute({
    project,
    triageModel: 'triage-model',
    criteriaText: 'criteria',
    messages: [message],
    reserveNewTask: () => true,
  });
  return prompts.filter((prompt) => prompt !== extractionPrompt).at(-1) ?? '';
};

const digestOf = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

describe('ProcessInboundMessagesUseCase prompts for non-voice messages stay as before', () => {
  it('chat message with two names and more than ten matches each', async () => {
    const prompt = await finalPromptOf(
      chatMessage,
      '{"names":["Sample Alpha Shop","Sample Beta Shop"]}',
      {
        'Sample Alpha Shop': tasksFor('Sample Alpha Shop', 12),
        'Sample Beta Shop': tasksFor('Sample Beta Shop', 12),
      },
    );

    expect({ length: prompt.length, digest: digestOf(prompt) }).toEqual({
      length: 3545,
      digest:
        'f13925cd43de7f7b25b8cd65f7ad49348357f27ee6265defe757fc2cff79db83',
    });
  });

  it('meeting note with more than ten matches', async () => {
    const prompt = await finalPromptOf(
      meetingNote,
      '{"names":["Sample Weekly Sync"]}',
      { 'Sample Weekly Sync': tasksFor('Sample Weekly Sync', 12) },
    );

    expect({ length: prompt.length, digest: digestOf(prompt) }).toEqual({
      length: 4166,
      digest:
        '62337855360a7206d0465e55a50d92dfae76abd02c4d9ff3e300ff0910a80192',
    });
  });
});
