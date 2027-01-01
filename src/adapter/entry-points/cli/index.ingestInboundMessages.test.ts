import { program } from './index';
import type { InboundMessageOutcome } from '../../../domain/usecases/ProcessInboundMessagesUseCase';

type IngestInboundMessagesFunction =
  typeof import('./ingestInboundMessages').ingestInboundMessages;
type InboundOutcomeRecorderOfFilesFunction =
  typeof import('./inboundOperations').inboundOutcomeRecorderOfFiles;
type PersistInboundIngestRecordsFunction =
  typeof import('./inboundOperations').persistInboundIngestRecords;
type ReadInboundOperationsConfigFunction =
  typeof import('./inboundOperations').readInboundOperationsConfig;

const mockIngestInboundMessages = jest.fn<
  ReturnType<IngestInboundMessagesFunction>,
  Parameters<IngestInboundMessagesFunction>
>();
const mockInboundOutcomeRecorderOfFiles = jest.fn<
  ReturnType<InboundOutcomeRecorderOfFilesFunction>,
  Parameters<InboundOutcomeRecorderOfFilesFunction>
>();
const mockPersistInboundIngestRecords = jest.fn<
  ReturnType<PersistInboundIngestRecordsFunction>,
  Parameters<PersistInboundIngestRecordsFunction>
>();
const mockReadInboundOperationsConfig = jest.fn<
  ReturnType<ReadInboundOperationsConfigFunction>,
  Parameters<ReadInboundOperationsConfigFunction>
>();

jest.mock('./ingestInboundMessages', () => ({
  ...jest.requireActual<typeof import('./ingestInboundMessages')>(
    './ingestInboundMessages',
  ),
  ingestInboundMessages: (
    ...args: Parameters<IngestInboundMessagesFunction>
  ): ReturnType<IngestInboundMessagesFunction> =>
    mockIngestInboundMessages(...args),
}));
jest.mock('./inboundOperations', () => ({
  ...jest.requireActual<typeof import('./inboundOperations')>(
    './inboundOperations',
  ),
  inboundOutcomeRecorderOfFiles: (
    ...args: Parameters<InboundOutcomeRecorderOfFilesFunction>
  ): ReturnType<InboundOutcomeRecorderOfFilesFunction> =>
    mockInboundOutcomeRecorderOfFiles(...args),
  persistInboundIngestRecords: (
    ...args: Parameters<PersistInboundIngestRecordsFunction>
  ): ReturnType<PersistInboundIngestRecordsFunction> =>
    mockPersistInboundIngestRecords(...args),
  readInboundOperationsConfig: (
    ...args: Parameters<ReadInboundOperationsConfigFunction>
  ): ReturnType<ReadInboundOperationsConfigFunction> =>
    mockReadInboundOperationsConfig(...args),
  readInboundOwnMailboxDomains: () => [],
}));
jest.mock('../../repositories/NodeLocalCommandRunner', () => ({
  NodeLocalCommandRunner: jest.fn(),
}));
jest.mock('./inboundTriageTokenListJsonPath', () => ({
  inboundTriageTokenListJsonPathOf: () => '/tmp/tokens.json',
}));

describe('ingestInboundMessages CLI command', () => {
  const options = {
    configFilePath: '/tmp/config.yaml',
    projectCode: 'example',
    messagesFilePath: '/tmp/messages.json',
    tokenConfigFilePath: '/tmp/tokens.yaml',
  };
  const recordedOutcome: InboundMessageOutcome = {
    messageKey: 'gmail:recorded',
    outcome: 'ignored',
  };
  const unrecordedOutcome: InboundMessageOutcome = {
    messageKey: 'gmail:unrecorded',
    outcome: 'failed',
    reason: 'retry',
  };
  const outcomes = [recordedOutcome, unrecordedOutcome];
  let recorderNowIso = '';

  beforeEach(() => {
    jest.clearAllMocks();
    process.exitCode = undefined;
    mockReadInboundOperationsConfig.mockReturnValue({
      operations: {
        stateDirectoryPath: '/tmp/state',
        opusCheck: {
          model: 'model',
          rulesFilePath: '/tmp/rules',
        },
        slack: null,
        projects: [
          {
            projectCode: 'example',
            projectUrl: 'https://github.com/example-owner/example-project',
          },
        ],
      },
      ingest: {
        stateFilePath: '/tmp/processed.json',
        triageModel: 'model',
        counterpartyKeyRules: {
          serviceDomains: [],
          notificationPlatformDomains: [],
          portalRelayDomains: [],
          dealNumberSubjectPatterns: [],
          dealNumberTextPattern: null,
          dealCodePattern: null,
          platformRoomNoticeSubjectPattern: null,
          platformRoomIdTextPattern: null,
          platformRoomIdBodyPattern: null,
        },
        projects: [
          {
            projectCode: 'example',
            taskRepository: 'example-owner/example-tasks',
            projectUrl: 'https://github.com/orgs/example/projects/1',
            criteriaFilePath: '/tmp/criteria',
            skipLabelIds: [],
            newTaskLabelNames: [],
            newTaskLabelRules: [],
          },
        ],
      },
      ownerSenderIds: [],
      ownerReplyTaskBodyNote: null,
      interimReplyDueCommentTemplate: null,
      interimReplyLive: false,
    });
    mockInboundOutcomeRecorderOfFiles.mockImplementation(
      (recorderOptions: { nowIso: string }) => {
        recorderNowIso = recorderOptions.nowIso;
        return {
          recordBeforeMark: jest.fn().mockResolvedValue(undefined),
          unrecordedOutcomesOf: jest.fn().mockReturnValue([unrecordedOutcome]),
        };
      },
    );
    mockIngestInboundMessages.mockResolvedValue({
      outcomes,
      triageUsages: [{ inputTokens: 1, outputTokens: 2 }],
      failedCount: 1,
    });
    mockPersistInboundIngestRecords.mockResolvedValue(undefined);
  });

  it('records through the hook before marking and persists only unrecorded outcomes with one nowIso', async () => {
    const recordBeforeMark = jest.fn().mockResolvedValue(undefined);
    mockInboundOutcomeRecorderOfFiles.mockImplementation(
      (recorderOptions: { nowIso: string }) => {
        recorderNowIso = recorderOptions.nowIso;
        return {
          recordBeforeMark,
          unrecordedOutcomesOf: jest.fn().mockReturnValue([unrecordedOutcome]),
        };
      },
    );
    mockIngestInboundMessages.mockImplementation(
      async (...args: Parameters<IngestInboundMessagesFunction>) => {
        const hook = args[5];
        if (hook === undefined) throw new Error('missing recorder hook');
        await hook([recordedOutcome]);
        return { outcomes, triageUsages: [], failedCount: 1 };
      },
    );

    await program.parseAsync([
      'node',
      'test',
      'ingestInboundMessages',
      '--configFilePath',
      options.configFilePath,
      '--projectCode',
      options.projectCode,
      '--messagesFilePath',
      options.messagesFilePath,
      '--tokenConfigFilePath',
      options.tokenConfigFilePath,
    ]);

    expect(mockIngestInboundMessages).toHaveBeenCalledWith(
      options,
      expect.anything(),
      undefined,
      undefined,
      expect.anything(),
      recordBeforeMark,
    );
    expect(recordBeforeMark).toHaveBeenCalledWith([recordedOutcome]);
    expect(mockInboundOutcomeRecorderOfFiles).toHaveBeenCalledWith(
      expect.objectContaining({
        configFilePath: options.configFilePath,
        projectCode: options.projectCode,
        messagesFilePath: options.messagesFilePath,
      }),
    );
    expect(recorderNowIso).not.toBe('');
    expect(mockPersistInboundIngestRecords).toHaveBeenCalledWith({
      configFilePath: options.configFilePath,
      projectCode: options.projectCode,
      messagesFilePath: options.messagesFilePath,
      outcomes: [unrecordedOutcome],
      nowIso: recorderNowIso,
    });
  });

  it('rejects when ingestInboundMessages rejects', async () => {
    const error = new Error('ingest failed');
    mockIngestInboundMessages.mockRejectedValue(error);

    await expect(
      program.parseAsync([
        'node',
        'test',
        'ingestInboundMessages',
        '--configFilePath',
        options.configFilePath,
        '--projectCode',
        options.projectCode,
        '--messagesFilePath',
        options.messagesFilePath,
      ]),
    ).rejects.toBe(error);
    expect(mockPersistInboundIngestRecords).not.toHaveBeenCalled();
  });
});
