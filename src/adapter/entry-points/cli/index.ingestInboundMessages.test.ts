import { program } from './index';
import type { InboundMessageOutcome } from '../../../domain/usecases/ProcessInboundMessagesUseCase';

type IngestInboundMessagesFunction =
  typeof import('./ingestInboundMessages').ingestInboundMessages;
type InboundOutcomeRecorderOfFilesFunction =
  typeof import('./inboundOperations').inboundOutcomeRecorderOfFiles;
type PersistInboundIngestRecordsFunction =
  typeof import('./inboundOperations').persistInboundIngestRecords;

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
}));
jest.mock('../../repositories/NodeLocalCommandRunner', () => ({
  NodeLocalCommandRunner: jest.fn(),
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
