import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { IssueAttachmentUploadResult } from '../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import { LocalCommandIssueAttachmentRepository } from './LocalCommandIssueAttachmentRepository';

const ISSUE_URL = 'https://github.com/acme/repo/issues/9';
const NOW_EPOCH_MS = Date.UTC(2026, 11, 8, 3, 14, 0);
const RATE_LIMITED_ERROR =
  'asset upload policy request to https://github.com/upload/policies/assets was rate-limited (HTTP 429)';
const PERMANENT_POLICY_ERROR =
  'asset upload policy request to https://github.com/upload/policies/assets failed with HTTP 422';
const MARKER_NAME = 'UPLOAD_RATE_LIMIT_RETRY_AFTER';

type FileRecord = { error: string } | 'uploaded';

type BatchRun = {
  fileRecords: FileRecord[];
  extraStdoutLines?: string[];
  stderr?: string;
  exitCode?: number;
};

const runBatch = async (
  run: BatchRun,
): Promise<IssueAttachmentUploadResult[]> => {
  const root = await mkdtemp(join(tmpdir(), 'attachment-rate-limit-root-'));
  const repository = new LocalCommandIssueAttachmentRepository(
    {
      runCommand: async (_program, args) => {
        const paths = args.slice(1, -1);
        const recordLines = run.fileRecords.map((record, index) =>
          JSON.stringify(
            record === 'uploaded'
              ? {
                  filePath: paths[index],
                  status: 'uploaded',
                  markdown:
                    '![attachment](https://github.com/user-attachments/a)',
                }
              : {
                  filePath: paths[index],
                  status: 'failed',
                  error: record.error,
                },
          ),
        );
        return {
          stdout: [...(run.extraStdoutLines ?? []), ...recordLines].join('\n'),
          stderr: run.stderr ?? '',
          exitCode: run.exitCode ?? 3,
        };
      },
      spawnInteractive: jest.fn(),
    },
    () => 'default-token',
    root,
    () => undefined,
    () => NOW_EPOCH_MS,
  );
  const results = await repository.uploadAttachment({
    issueOrPullRequestUrl: ISSUE_URL,
    files: run.fileRecords.map((_record, index) => ({
      fileName: `file-${index}.png`,
      content: new Uint8Array([index]),
    })),
  });
  if (typeof results === 'string') {
    throw new Error('a batch upload must return per-file results');
  }
  return results;
};

const failedResult = (
  results: IssueAttachmentUploadResult[],
  index: number,
): Extract<IssueAttachmentUploadResult, { status: 'failed' }> => {
  const result = results[index];
  if (result.status !== 'failed') {
    throw new Error(`result ${index} is not a failed result`);
  }
  return result;
};

const timestampLine = (iso: string): string =>
  `gh-upload: rate limit recorded, not retryable until ${iso}.`;

describe('LocalCommandIssueAttachmentRepository rate-limited failure reporting', () => {
  it.each<{
    name: string;
    run: BatchRun;
    expectedRateLimited: boolean;
    expectedRetryNotBeforeEpochMs: number | null;
  }>([
    {
      name: 'an error text carrying HTTP 429 and no reported wait',
      run: { fileRecords: [{ error: RATE_LIMITED_ERROR }] },
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: null,
    },
    {
      name: 'HTTP 429 only in the stderr of the command',
      run: {
        fileRecords: [{ error: 'upload failed' }],
        stderr: 'asset upload was rate-limited (HTTP 429)',
      },
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: null,
    },
    {
      name: 'a retry-after marker line in seconds',
      run: {
        fileRecords: [{ error: RATE_LIMITED_ERROR }],
        extraStdoutLines: [`${MARKER_NAME}\t120`],
      },
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: NOW_EPOCH_MS + 120_000,
    },
    {
      name: 'a not-retryable-until timestamp in the stderr',
      run: {
        fileRecords: [{ error: RATE_LIMITED_ERROR }],
        stderr: timestampLine('2026-12-08T03:30:00Z'),
      },
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: Date.UTC(2026, 11, 8, 3, 30, 0),
    },
    {
      name: 'a timestamp later than the marker, which wins',
      run: {
        fileRecords: [{ error: RATE_LIMITED_ERROR }],
        extraStdoutLines: [`${MARKER_NAME}\t60`],
        stderr: timestampLine('2026-12-08T03:30:00Z'),
      },
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: Date.UTC(2026, 11, 8, 3, 30, 0),
    },
    {
      name: 'a marker later than the timestamp, which wins',
      run: {
        fileRecords: [{ error: RATE_LIMITED_ERROR }],
        extraStdoutLines: [`${MARKER_NAME}\t3600`],
        stderr: timestampLine('2026-12-08T03:20:00Z'),
      },
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: NOW_EPOCH_MS + 3_600_000,
    },
    {
      name: 'a marker whose seconds are not a number',
      run: {
        fileRecords: [{ error: RATE_LIMITED_ERROR }],
        extraStdoutLines: [`${MARKER_NAME}\tsoon`],
      },
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: null,
    },
    {
      name: 'a timestamp that is not in the reported format',
      run: {
        fileRecords: [{ error: RATE_LIMITED_ERROR }],
        stderr: 'not retryable until tomorrow.',
      },
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: null,
    },
  ])(
    'reports $name',
    async ({ run, expectedRateLimited, expectedRetryNotBeforeEpochMs }) => {
      const results = await runBatch(run);

      const failed = failedResult(results, 0);
      expect(failed.permanent).toBe(false);
      expect(failed.rateLimited === true).toBe(expectedRateLimited);
      expect(failed.retryNotBeforeEpochMs ?? null).toBe(
        expectedRetryNotBeforeEpochMs,
      );
    },
  );

  it('flags only the files whose error is a 429 and gives the reported wait only to them', async () => {
    const results = await runBatch({
      fileRecords: [
        'uploaded',
        { error: RATE_LIMITED_ERROR },
        { error: 'upload failed with HTTP 500' },
        { error: PERMANENT_POLICY_ERROR },
      ],
      extraStdoutLines: [`${MARKER_NAME}\t90`],
    });

    expect(results[0]).toEqual({
      fileName: 'file-0.png',
      status: 'uploaded',
      markdown: '![file-0.png](https://github.com/user-attachments/a)',
    });
    expect(failedResult(results, 1)).toMatchObject({
      permanent: false,
      rateLimited: true,
      retryNotBeforeEpochMs: NOW_EPOCH_MS + 90_000,
    });
    const serverError = failedResult(results, 2);
    expect(serverError.permanent).toBe(false);
    expect(serverError.rateLimited === true).toBe(false);
    expect(serverError.retryNotBeforeEpochMs).toBeUndefined();
    const permanentFailure = failedResult(results, 3);
    expect(permanentFailure.permanent).toBe(true);
    expect(permanentFailure.rateLimited === true).toBe(false);
    expect(permanentFailure.retryNotBeforeEpochMs).toBeUndefined();
  });

  it('applies the reported wait to every rate-limited file even when only some per-file errors carry the timestamp', async () => {
    const results = await runBatch({
      fileRecords: [
        { error: RATE_LIMITED_ERROR },
        { error: RATE_LIMITED_ERROR },
      ],
      stderr: timestampLine('2026-12-08T03:45:00Z'),
    });

    const expected = Date.UTC(2026, 11, 8, 3, 45, 0);
    expect(failedResult(results, 0).retryNotBeforeEpochMs).toBe(expected);
    expect(failedResult(results, 1).retryNotBeforeEpochMs).toBe(expected);
  });

  it('keeps parsing the per-file records when a marker line is among the stdout lines', async () => {
    const results = await runBatch({
      fileRecords: ['uploaded', { error: RATE_LIMITED_ERROR }],
      extraStdoutLines: [`${MARKER_NAME}\t30`],
    });

    expect(results[0].status).toBe('uploaded');
    expect(failedResult(results, 1).error).toBe(RATE_LIMITED_ERROR);
  });
});
