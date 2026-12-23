import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  IssueAttachmentRepository,
  IssueAttachmentUploadResult,
} from '../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import {
  handleAttachmentUpload,
  handleComment,
  handleTriage,
  type ConsoleOperationContext,
  type ConsoleOperationResponse,
} from './consoleOperationApi';
import {
  ConsoleAttachmentOutbox,
  startConsoleAttachmentOutboxRetries,
} from './consoleAttachmentOutbox';

const issueUrl = 'https://github.com/o/r/issues/1';

const makeContext = (
  attachmentOutbox: ConsoleAttachmentOutbox,
  uploadAttachment: IssueAttachmentRepository['uploadAttachment'],
): ConsoleOperationContext => ({
  resolveIssueRepository: () => {
    throw new Error('issue repository is not used by this test');
  },
  resolveProject: async () => null,
  isPjcodeConfigured: () => true,
  isRepositoryConfigured: () => true,
  consoleDataOutputDir: null,
  issueAttachmentRepository: { uploadAttachment },
  attachmentOutbox,
  resolveProjectRepository: null,
  invalidateProject: null,
  updateProjectCacheEntry: null,
  patchItemIntoQueuedTab: null,
  resolveWorkflowProjectBinding: null,
  workflowRepositoryNameWithOwner: null,
});

describe('console attachment outbox', () => {
  const executeWrite = (): jest.MockedFunction<
    (
      path: string,
      body: Record<string, unknown>,
    ) => Promise<ConsoleOperationResponse>
  > =>
    jest.fn().mockResolvedValue({
      statusCode: 200,
      body: { ok: true },
    });

  test('accepts an attachment before upload finishes and later writes a deferred comment', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const uploadAttachment = jest
        .fn()
        .mockRejectedValueOnce(new Error('GitHub unavailable'))
        .mockResolvedValueOnce([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image.png](https://github.com/user-attachments/image)',
          } satisfies IssueAttachmentUploadResult,
        ]) as jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const context = makeContext(outbox, uploadAttachment);

      const uploadResponse = await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'image.png', contentBase64: 'AQI=' }],
      });
      expect(uploadResponse).toMatchObject({
        statusCode: 200,
        body: {
          ok: true,
          results: [
            {
              fileName: 'image.png',
              status: 'uploaded',
              markdown: expect.stringMatching(
                /^!\[image\.png\]\(server-attachment:[^)]+\)$/,
              ),
            },
          ],
        },
      });

      const markdown = (
        uploadResponse.body as { results: [{ markdown: string }] }
      ).results[0].markdown;
      const commentResponse = await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `See ${markdown}`,
      });
      expect(commentResponse.body).toMatchObject({ ok: true, deferred: true });
      expect(uploadAttachment).toHaveBeenCalledTimes(1);

      now += 60_000;
      const executeWrite = jest.fn().mockResolvedValue({
        statusCode: 200,
        body: { ok: true },
      }) as jest.MockedFunction<
        (
          path: string,
          body: Record<string, unknown>,
        ) => Promise<ConsoleOperationResponse>
      >;
      await outbox.processDue({ uploadAttachment, executeWrite });

      expect(executeWrite).toHaveBeenCalledWith(
        '/api/comment',
        expect.objectContaining({
          body: 'See ![image.png](https://github.com/user-attachments/image)',
        }),
      );
      expect(uploadAttachment).toHaveBeenCalledTimes(2);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('honours rate-limit retry times and exponentially backs off thrown failures without dropping files', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const uploadAttachment = jest
        .fn()
        .mockResolvedValueOnce([
          {
            fileName: 'a.txt',
            status: 'failed',
            error: 'rate limited',
            permanent: false,
            rateLimited: true,
            retryNotBeforeEpochMs: now + 90_000,
          },
        ])
        .mockRejectedValue(
          new Error('still unavailable'),
        ) as jest.MockedFunction<IssueAttachmentRepository['uploadAttachment']>;
      await handleAttachmentUpload(makeContext(outbox, uploadAttachment), {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'a.txt', contentBase64: 'AQI=' }],
      });
      const writes = executeWrite();
      now += 89_999;
      await outbox.processDue({ uploadAttachment, executeWrite: writes });
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
      now += 1;
      await outbox.processDue({ uploadAttachment, executeWrite: writes });
      expect(uploadAttachment).toHaveBeenCalledTimes(2);

      const backoffs = [
        60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000, 3_600_000,
        3_600_000, 3_600_000,
      ];
      for (const delay of backoffs) {
        const callsBeforeDelay = uploadAttachment.mock.calls.length;
        now += delay - 1;
        await outbox.processDue({ uploadAttachment, executeWrite: writes });
        expect(uploadAttachment).toHaveBeenCalledTimes(callsBeforeDelay);
        now += 1;
        await outbox.processDue({ uploadAttachment, executeWrite: writes });
        expect(uploadAttachment).toHaveBeenCalledTimes(callsBeforeDelay + 1);
      }
      expect(uploadAttachment).toHaveBeenCalled();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('returns immediately when inline upload wait is zero', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    let resolveUpload!: (result: IssueAttachmentUploadResult[]) => void;
    try {
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const upload = jest.fn(
        () =>
          new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveUpload = resolve;
          }),
      ) as unknown as jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const responsePromise = handleAttachmentUpload(
        makeContext(outbox, upload),
        {
          pjcode: 'acme',
          url: issueUrl,
          files: [{ fileName: 'a.txt', contentBase64: 'AQI=' }],
        },
      );

      const returnedImmediately = await Promise.race([
        responsePromise.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
      ]);
      expect(returnedImmediately).toBe(true);
      resolveUpload([
        {
          fileName: 'a.txt',
          status: 'uploaded',
          markdown: '[a.txt](https://github.com/user-attachments/a)',
        },
      ]);
      await responsePromise;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('a late upload is available to a restarted outbox for an immediate deferred write', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    let resolveUpload!: (result: IssueAttachmentUploadResult[]) => void;
    try {
      const first = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const upload = jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<IssueAttachmentUploadResult[]>((resolve) => {
              resolveUpload = resolve;
            }),
        )
        .mockResolvedValue([]) as jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const responsePromise = handleAttachmentUpload(
        makeContext(first, upload),
        {
          pjcode: 'acme',
          url: issueUrl,
          files: [{ fileName: 'image.png', contentBase64: 'AQI=' }],
        },
      );
      const returnedImmediately = await Promise.race([
        responsePromise.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
      ]);
      expect(returnedImmediately).toBe(true);
      const response = await responsePromise;
      const placeholder = (response.body as { results: [{ markdown: string }] })
        .results[0].markdown;
      await handleComment(makeContext(first, upload), {
        pjcode: 'acme',
        url: issueUrl,
        body: `See ${placeholder}`,
      });
      resolveUpload([
        {
          fileName: 'image.png',
          status: 'uploaded',
          markdown: '![image.png](https://github.com/user-attachments/image)',
        },
      ]);
      await new Promise((resolve) => setTimeout(resolve, 200));

      const restarted = new ConsoleAttachmentOutbox({ directory });
      const write = executeWrite();
      await restarted.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });

      expect(upload).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(
        '/api/comment',
        expect.objectContaining({
          body: 'See ![image.png](https://github.com/user-attachments/image)',
        }),
      );
    } finally {
      resolveUpload?.([]);
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('keeps concurrent uploads and deferred writes for a later processDue call', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    let resolveFirst!: (result: IssueAttachmentUploadResult[]) => void;
    let resolveSecond!: (result: IssueAttachmentUploadResult[]) => void;
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const upload = jest
        .fn()
        .mockRejectedValueOnce(new Error('initial failure'))
        .mockImplementationOnce(
          () =>
            new Promise<IssueAttachmentUploadResult[]>((resolve) => {
              resolveFirst = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<IssueAttachmentUploadResult[]>((resolve) => {
              resolveSecond = resolve;
            }),
        ) as jest.MockedFunction<IssueAttachmentRepository['uploadAttachment']>;
      const context = makeContext(outbox, upload);
      const firstResponse = await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'first.txt', contentBase64: 'AQI=' }],
      });
      const firstPlaceholder = (
        firstResponse.body as { results: [{ markdown: string }] }
      ).results[0].markdown;
      await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `First ${firstPlaceholder}`,
      });
      now += 30_000;
      const write = executeWrite();
      const processing = outbox.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });
      for (
        let attempt = 0;
        upload.mock.calls.length < 2 && attempt < 20;
        attempt++
      )
        await new Promise((resolve) => setTimeout(resolve, 10));

      const secondResponsePromise = handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'second.txt', contentBase64: 'AgM=' }],
      });
      const secondReturnedImmediately = await Promise.race([
        secondResponsePromise.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
      ]);
      expect(secondReturnedImmediately).toBe(true);
      const secondResponse = await secondResponsePromise;
      const secondPlaceholder = (
        secondResponse.body as { results: [{ markdown: string }] }
      ).results[0].markdown;
      await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `Second ${secondPlaceholder}`,
      });
      resolveSecond([
        {
          fileName: 'second.txt',
          status: 'uploaded',
          markdown: '[second.txt](https://github.com/user-attachments/second)',
        },
      ]);
      resolveFirst([
        {
          fileName: 'first.txt',
          status: 'uploaded',
          markdown: '[first.txt](https://github.com/user-attachments/first)',
        },
      ]);
      await processing;

      await new Promise((resolve) => setTimeout(resolve, 200));
      await outbox.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });
      expect(
        write.mock.calls.filter(
          ([, body]) =>
            body.body ===
            'First [first.txt](https://github.com/user-attachments/first)',
        ),
      ).toHaveLength(1);
      expect(
        write.mock.calls.filter(
          ([, body]) =>
            body.body ===
            'Second [second.txt](https://github.com/user-attachments/second)',
        ),
      ).toHaveLength(1);
    } finally {
      resolveFirst?.([]);
      resolveSecond?.([]);
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('does not let an upload that never resolves block another deferred write', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    let resolveFirst!: (result: IssueAttachmentUploadResult[]) => void;
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const upload = jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<IssueAttachmentUploadResult[]>((resolve) => {
              resolveFirst = resolve;
            }),
        )
        .mockResolvedValueOnce([
          {
            fileName: 'second.txt',
            status: 'uploaded',
            markdown:
              '[second.txt](https://github.com/user-attachments/second)',
          },
        ]) as jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const context = makeContext(outbox, upload);

      await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'first.txt', contentBase64: 'AQI=' }],
      });
      const secondResponse = await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'second.txt', contentBase64: 'AgM=' }],
      });
      const secondPlaceholder = (
        secondResponse.body as { results: [{ markdown: string }] }
      ).results[0].markdown;
      await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `Second ${secondPlaceholder}`,
      });

      const write = executeWrite();
      const processing = outbox.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });
      for (
        let attempt = 0;
        write.mock.calls.length === 0 && attempt < 30;
        attempt++
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(write).toHaveBeenCalledWith(
        '/api/comment',
        expect.objectContaining({
          body: 'Second [second.txt](https://github.com/user-attachments/second)',
        }),
      );
      resolveFirst([]);
      await processing;
    } finally {
      resolveFirst?.([]);
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('posts a comment immediately when its server attachment id is unknown', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({ directory });
      const createCommentByUrl = jest.fn().mockResolvedValue({
        id: 1,
        author: 'alice',
        body: 'See server-attachment:unknown',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const context = {
        ...makeContext(outbox, jest.fn()),
        resolveIssueRepository: () =>
          ({ createCommentByUrl }) as unknown as ReturnType<
            ConsoleOperationContext['resolveIssueRepository']
          >,
      };

      const response = await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: 'See server-attachment:unknown',
      });

      expect(response.body).toMatchObject({ ok: true, comment: { id: 1 } });
      expect(createCommentByUrl).toHaveBeenCalledWith(
        issueUrl,
        'See server-attachment:unknown',
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('a new instance recovers work after processDue is abandoned mid-upload', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      let now = 1_700_000_000_000;
      const first = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const initialUpload = jest
        .fn()
        .mockRejectedValue(new Error('offline')) as jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const response = await handleAttachmentUpload(
        makeContext(first, initialUpload),
        {
          pjcode: 'acme',
          url: issueUrl,
          files: [{ fileName: 'a.txt', contentBase64: 'AQI=' }],
        },
      );
      const placeholder = (response.body as { results: [{ markdown: string }] })
        .results[0].markdown;
      await handleComment(makeContext(first, initialUpload), {
        pjcode: 'acme',
        url: issueUrl,
        body: `See ${placeholder}`,
      });
      now += 30_000;

      const abandonedUpload = jest.fn(
        () => new Promise<IssueAttachmentUploadResult[]>(() => undefined),
      ) as unknown as jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      void first.processDue({
        uploadAttachment: abandonedUpload,
        executeWrite: executeWrite(),
      });
      for (
        let attempt = 0;
        abandonedUpload.mock.calls.length === 0 && attempt < 20;
        attempt++
      )
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(abandonedUpload).toHaveBeenCalledTimes(1);
      await rm(join(directory, 'process.lock'), { force: true });

      const restarted = new ConsoleAttachmentOutbox({ directory });
      const upload = jest.fn().mockResolvedValue([
        {
          fileName: 'a.txt',
          status: 'uploaded',
          markdown: '[a.txt](https://github.com/user-attachments/a)',
        },
      ]) as jest.MockedFunction<IssueAttachmentRepository['uploadAttachment']>;
      const write = executeWrite();
      await restarted.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });
      expect(upload).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(
        '/api/comment',
        expect.objectContaining({
          body: 'See [a.txt](https://github.com/user-attachments/a)',
        }),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('a restarted outbox resumes a stored upload and deferred write', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      let now = 1_700_000_000_000;
      const first = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const firstUpload = jest
        .fn()
        .mockRejectedValue(new Error('offline')) as jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const response = await handleAttachmentUpload(
        makeContext(first, firstUpload),
        {
          pjcode: 'acme',
          url: issueUrl,
          files: [{ fileName: 'a.txt', contentBase64: 'AQI=' }],
        },
      );
      const placeholder = (response.body as { results: [{ markdown: string }] })
        .results[0].markdown;
      await handleComment(makeContext(first, firstUpload), {
        pjcode: 'acme',
        url: issueUrl,
        body: `See ${placeholder}`,
      });

      const restarted = new ConsoleAttachmentOutbox({
        directory,
        now: () => now + 60_000,
      });
      const upload = jest.fn().mockResolvedValue([
        {
          fileName: 'a.txt',
          status: 'uploaded',
          markdown: '[a.txt](https://github.com/user-attachments/a)',
        },
      ]) as jest.MockedFunction<IssueAttachmentRepository['uploadAttachment']>;
      const write = executeWrite();
      await restarted.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });
      expect(upload).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(
        '/api/comment',
        expect.objectContaining({
          body: 'See [a.txt](https://github.com/user-attachments/a)',
        }),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('defers triage without an actionId and retries commentless after commentPosted', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const upload = jest
        .fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce([
          {
            fileName: 'a.txt',
            status: 'uploaded',
            markdown: '[a.txt](https://github.com/user-attachments/a)',
          },
        ]) as jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const context = makeContext(outbox, upload);
      const uploadResponse = await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'a.txt', contentBase64: 'AQI=' }],
      });
      const placeholder = (
        uploadResponse.body as { results: [{ markdown: string }] }
      ).results[0].markdown;
      const triage = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl,
        projectItemId: 'PVTI_1',
        actionId: 'must-not-persist',
        commentBody: `See ${placeholder}`,
      });
      expect(triage.body).toMatchObject({ ok: true, deferred: true });
      expect(triage.body).not.toHaveProperty('actionId');
      const write = jest
        .fn()
        .mockResolvedValueOnce({
          statusCode: 502,
          body: { ok: false, commentPosted: true },
        })
        .mockResolvedValueOnce({
          statusCode: 200,
          body: { ok: true },
        }) as jest.MockedFunction<
        (
          path: string,
          body: Record<string, unknown>,
        ) => Promise<ConsoleOperationResponse>
      >;
      now += 60_000;
      await outbox.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });
      expect(write.mock.calls[0][0]).toBe('/api/triage');
      expect(write.mock.calls[0][1]).toEqual(
        expect.objectContaining({
          commentBody: 'See [a.txt](https://github.com/user-attachments/a)',
        }),
      );
      now += 30_000;
      await outbox.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });
      expect(write.mock.calls[1][1]).not.toHaveProperty('commentBody');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('returns permanent upload failures immediately and does not retain them', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 5000,
      });
      const upload = jest.fn().mockResolvedValue([
        {
          fileName: 'a.txt',
          status: 'failed',
          error: 'invalid',
          permanent: true,
        },
      ]) as jest.MockedFunction<IssueAttachmentRepository['uploadAttachment']>;
      const response = await handleAttachmentUpload(
        makeContext(outbox, upload),
        {
          pjcode: 'acme',
          url: issueUrl,
          files: [{ fileName: 'a.txt', contentBase64: 'AQI=' }],
        },
      );
      expect(response.body).toEqual({
        ok: true,
        results: [
          {
            fileName: 'a.txt',
            status: 'failed',
            error: 'invalid',
            permanent: true,
          },
        ],
      });
      await outbox.processDue({
        uploadAttachment: upload,
        executeWrite: executeWrite(),
      });
      expect(upload).toHaveBeenCalledTimes(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('returns the real markdown when upload succeeds within the inline wait', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 1000,
      });
      const upload = jest.fn().mockResolvedValue([
        {
          fileName: 'a.txt',
          status: 'uploaded',
          markdown: '[a.txt](https://github.com/user-attachments/a)',
        },
      ]) as jest.MockedFunction<IssueAttachmentRepository['uploadAttachment']>;
      const response = await handleAttachmentUpload(
        makeContext(outbox, upload),
        {
          pjcode: 'acme',
          url: issueUrl,
          files: [{ fileName: 'a.txt', contentBase64: 'AQI=' }],
        },
      );
      expect(response.body).toEqual({
        ok: true,
        results: [
          {
            fileName: 'a.txt',
            status: 'uploaded',
            markdown: '[a.txt](https://github.com/user-attachments/a)',
          },
        ],
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('retries on an unref timer until stopped', async () => {
    jest.useFakeTimers();
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({ directory });
      const processDue = jest
        .spyOn(outbox, 'processDue')
        .mockResolvedValue(undefined);
      const stop = startConsoleAttachmentOutboxRetries(
        outbox,
        { uploadAttachment: jest.fn(), executeWrite: executeWrite() },
        100,
      );
      jest.advanceTimersByTime(301);
      await Promise.resolve();
      expect(processDue).toHaveBeenCalledTimes(3);
      stop();
      jest.advanceTimersByTime(500);
      expect(processDue).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
