import type { InboundIngestProjectConfig } from '../entities/inboundMessage/InboundIngestConfig';
import type { InboundTriageRecord } from '../entities/inboundMessage/InboundTriageRecord';
import type { OpusCheckState } from '../services/inboundMessage/inboundOpusCheckSchedule';
import { RunInboundTriageCheckUseCase } from './RunInboundTriageCheckUseCase';

const PROJECT: InboundIngestProjectConfig = {
  projectCode: 'example',
  taskRepository: 'example-org/example-tasks',
  projectUrl: 'https://github.com/users/example-org/projects/7',
  criteriaFilePath: 'criteria.md',
  skipLabelIds: [],
  newTaskLabelNames: [],
  newTaskLabelRules: [],
};
const ITEM_URL = 'https://github.com/example-org/example-tasks/issues/1';

const recordOf = (
  messageId: string,
  recordedAtIso: string,
  writtenByPerson?: boolean,
): InboundTriageRecord => ({
  recordedAtIso,
  category: 'action',
  issueUrl: null,
  ...(writtenByPerson === undefined ? {} : { writtenByPerson }),
  message: {
    messageId,
    channel: 'gmail',
    conversationId: `conversation-${messageId}`,
    senderAddress: 'counterparty@client-domain.test',
    sentAtIso: '2026-12-13T00:00:00.000Z',
    subject: 'Question',
    body: 'Please reply.',
    labelIds: [],
    isSentByMailbox: false,
    senderDisplayName: null,
  },
});

const stateWithPending = (
  record: InboundTriageRecord,
  writtenByPerson?: boolean,
): OpusCheckState => ({
  startedAtIso: '2026-12-13T00:00:00.000Z',
  checksCompleted: 0,
  lastCheckedAtIso: null,
  nextDueAtIso: '2026-12-13T01:00:00.000Z',
  stable: false,
  lastFailureAtIso: null,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  consumedRecordCount: 0,
  checkFingerprint: 'test-fingerprint',
  pendingFollowUps: [
    {
      message: record.message,
      correctCategory: 'action',
      correctIssueUrl: ITEM_URL,
      reason: 'category was judged incorrectly',
      ...(writtenByPerson === undefined ? {} : { writtenByPerson }),
    },
  ],
});

const runWithPending = async (options: {
  writtenByPerson?: boolean;
  recordedOn?: boolean;
}) => {
  const first = recordOf(
    'first',
    '2026-12-13T00:30:00.000Z',
    options.writtenByPerson,
  );
  const state = stateWithPending(first, options.writtenByPerson);
  const statusWake = { run: jest.fn(async () => ({ kind: 'woken' })) };
  const taskRepository = {
    findTaskByExactTitleUpdatedSince: jest.fn().mockResolvedValue(null),
    commentOnTask: jest.fn(async () => {}),
    createTask: jest.fn(),
    searchOpenTasksMentioning: jest.fn(),
    searchOpenTasksRecordingConversation: jest.fn(),
    inboundMessageRecordedOn: jest.fn(async () => options.recordedOn ?? false),
  };
  const useCase = new RunInboundTriageCheckUseCase({
    opusCheckStateRepository: {
      read: jest.fn(async () => state),
      write: jest.fn(async () => {}),
    },
    triageLogRepository: {
      readAll: jest.fn(async () => [first]),
    },
    triageRepository: {
      runTriage: jest.fn(async () => ({
        rawText: '[]',
        inputTokens: 1,
        outputTokens: 1,
      })),
    },
    taskRepository,
    inboundStatusWake: statusWake,
  });
  await useCase.execute({
    nowIso: '2026-12-13T01:00:00.000Z',
    opusModel: 'opus',
    rulesText: 'rules',
    criteriaText: 'criteria',
    project: PROJECT,
    dryRun: false,
    checkFingerprint: 'test-fingerprint',
  });
  return { statusWake, taskRepository };
};

describe('RunInboundTriageCheckUseCase correction and status wake', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('wakes the corrected item with a person message', async () => {
    const { statusWake, taskRepository } = await runWithPending({
      writtenByPerson: true,
    });
    expect(taskRepository.commentOnTask).toHaveBeenCalledTimes(1);
    expect(statusWake.run).toHaveBeenCalledWith(
      expect.objectContaining({ issueUrl: ITEM_URL, personToUs: true }),
    );
  });

  it('does not move the corrected item for an automatic notice', async () => {
    const { statusWake } = await runWithPending({ writtenByPerson: false });
    expect(statusWake.run).toHaveBeenCalledWith(
      expect.objectContaining({ personToUs: false }),
    );
  });

  it('does not call the wake when the comment was already recorded', async () => {
    const { statusWake, taskRepository } = await runWithPending({
      writtenByPerson: true,
      recordedOn: true,
    });
    expect(taskRepository.commentOnTask).not.toHaveBeenCalled();
    expect(statusWake.run).not.toHaveBeenCalled();
  });

  it('leaves the deterministic exclusions to decide for a record without the field and logs it', async () => {
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const { statusWake } = await runWithPending({});
    expect(statusWake.run).toHaveBeenCalledWith(
      expect.objectContaining({ issueUrl: ITEM_URL, personToUs: null }),
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('writtenByPerson'),
    );
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(ITEM_URL));
  });
});
