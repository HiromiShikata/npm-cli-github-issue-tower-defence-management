import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'jest-mock-extended';

import type {
  IssueAttachmentRepository,
  IssueAttachmentUploadResult,
} from '../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import type { Issue } from '../../../domain/entities/Issue';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import {
  handleAttachmentUpload,
  handleComment,
  handleIssueCommentBodyUpdate,
  handleTriage,
  type ConsoleOperationContext,
  type ConsoleOperationResponse,
} from './consoleOperationApi';
import {
  ConsoleAttachmentOutbox,
  startConsoleAttachmentOutboxRetries,
} from './consoleAttachmentOutbox';

const issueUrl = 'https://github.com/o/r/issues/1';

type UploadResponseBody = { results: Array<{ markdown: string }> };

const isMarkdownResult = (value: unknown): value is { markdown: string } =>
  value !== null &&
  typeof value === 'object' &&
  'markdown' in value &&
  typeof value.markdown === 'string';

const isUploadResponseBody = (value: unknown): value is UploadResponseBody => {
  if (value === null || typeof value !== 'object' || !('results' in value))
    return false;
  const results: unknown = value.results;
  return Array.isArray(results) && results.every(isMarkdownResult);
};

const markdownFromUploadResponse = (
  response: ConsoleOperationResponse,
): string => {
  if (!isUploadResponseBody(response.body))
    throw new Error('upload response has no markdown');
  return response.body.results[0].markdown;
};

const placeholderIdOf = (text: string): string => {
  const id = text.match(/server-attachment:([0-9a-f-]+)/)?.[1];
  if (id === undefined) throw new Error('attachment id missing');
  return id;
};

const waitForPersistedAttachmentRecord = async (
  directory: string,
  predicate: (record: Record<string, unknown>) => boolean,
): Promise<void> => {
  for (;;) {
    const names = await fs
      .readdir(join(directory, 'attachments'))
      .catch((): string[] => []);
    for (const name of names.filter((entry) => entry.endsWith('.json'))) {
      const record = await fs
        .readFile(join(directory, 'attachments', name), 'utf8')
        .then((value): unknown => JSON.parse(value))
        .catch((): unknown => null);
      if (
        record !== null &&
        typeof record === 'object' &&
        !Array.isArray(record) &&
        predicate(Object.fromEntries(Object.entries(record)))
      )
        return;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

const makeContext = (
  attachmentOutbox: ConsoleAttachmentOutbox,
  uploadAttachment: IssueAttachmentRepository['uploadAttachment'],
  issueRepository: jest.Mocked<IssueRepository> = mock<IssueRepository>(),
): ConsoleOperationContext => {
  issueRepository.createCommentByUrl.mockResolvedValue({
    id: 1,
    author: 'test-user',
    body: '',
    createdAt: new Date(0),
  });
  return {
    resolveIssueRepository: () => issueRepository,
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
  };
};

type UploadAttachment = IssueAttachmentRepository['uploadAttachment'];
const uploadMock = (): jest.MockedFunction<UploadAttachment> =>
  jest.fn<
    Promise<string | IssueAttachmentUploadResult[]>,
    [Parameters<UploadAttachment>[0]]
  >();

type ExecuteWrite = (
  path: string,
  body: Record<string, unknown>,
) => Promise<ConsoleOperationResponse>;

const originalRename = fs.rename;

const observeAttachmentRecordRenames = (delayMs = 0) => {
  let attachmentRecordRenames = 0;
  const waiters = new Map<number, () => void>();
  const renameSpy = jest
    .spyOn(fs, 'rename')
    .mockImplementation(async (source, target) => {
      if (
        String(target).endsWith('.json') &&
        String(target).includes('/attachments/') &&
        delayMs > 0
      )
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      const result = await originalRename(source, target);
      if (
        String(target).endsWith('.json') &&
        String(target).includes('/attachments/')
      ) {
        attachmentRecordRenames += 1;
        for (const [expected, resolve] of waiters) {
          if (attachmentRecordRenames >= expected) {
            waiters.delete(expected);
            resolve();
          }
        }
      }
      return result;
    });
  return {
    renameSpy,
    waitForAttachmentRecordRenames: (expected: number): Promise<void> => {
      if (attachmentRecordRenames >= expected) return Promise.resolve();
      return new Promise((resolve) => waiters.set(expected, resolve));
    },
  };
};

describe('console attachment outbox', () => {
  const executeWrite = (): jest.MockedFunction<ExecuteWrite> =>
    jest
      .fn<ReturnType<ExecuteWrite>, Parameters<ExecuteWrite>>()
      .mockResolvedValue({
        statusCode: 200,
        body: { ok: true },
      });

  test('posts the comment immediately while its attachment remains pending', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    const { renameSpy, waitForAttachmentRecordRenames } =
      observeAttachmentRecordRenames(100);
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const uploadAttachment = uploadMock()
        .mockRejectedValueOnce(new Error('GitHub unavailable'))
        .mockResolvedValueOnce([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image.png](https://github.com/user-attachments/image)',
          } satisfies IssueAttachmentUploadResult,
        ]) satisfies jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const issueRepository = mock<IssueRepository>();
      const context = makeContext(outbox, uploadAttachment, issueRepository);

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
            },
          ],
        },
      });

      const markdown = markdownFromUploadResponse(uploadResponse);
      await waitForAttachmentRecordRenames(2);
      const commentResponse = await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `See ${markdown}`,
      });
      expect(commentResponse.body).toMatchObject({ ok: true });
      expect(commentResponse.body).not.toHaveProperty('deferred');
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      const postedBody = issueRepository.createCommentByUrl.mock.calls[0]?.[1];
      const attachmentId = placeholderIdOf(markdown);
      expect(postedBody).toBe(
        `See (attachment upload pending: image.png; image will be attached later)<!-- server-attachment:${attachmentId} -->`,
      );
      expect(uploadAttachment).toHaveBeenCalledTimes(1);

      now += 60_000;
      const executeWrite = jest
        .fn<ReturnType<ExecuteWrite>, Parameters<ExecuteWrite>>()
        .mockResolvedValue({
          statusCode: 200,
          body: { ok: true },
        }) satisfies jest.MockedFunction<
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
      renameSpy?.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('posts the comment when the attachment upload never settles', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    let settleUpload: (value: string) => void = () => undefined;
    try {
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 10,
      });
      const uploadPending = new Promise<string>((resolve) => {
        settleUpload = resolve;
      });
      const uploadAttachment = uploadMock().mockImplementation(
        () => uploadPending,
      );
      const issueRepository = mock<IssueRepository>();
      const context = makeContext(outbox, uploadAttachment, issueRepository);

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
            },
          ],
        },
      });

      const markdown = markdownFromUploadResponse(uploadResponse);
      await waitForPersistedAttachmentRecord(
        directory,
        (record) => record.fileName === 'image.png',
      );
      const commentResponse = await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `See ${markdown}`,
      });
      expect(commentResponse.body).toMatchObject({ ok: true });
      expect(commentResponse.body).not.toHaveProperty('deferred');
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      const postedBody = issueRepository.createCommentByUrl.mock.calls[0]?.[1];
      const attachmentId = placeholderIdOf(markdown);
      expect(postedBody).toBe(
        `See (attachment upload pending: image.png; image will be attached later)<!-- server-attachment:${attachmentId} -->`,
      );
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
      settleUpload('![image.png](https://github.com/user-attachments/image)');
      await waitForPersistedAttachmentRecord(
        directory,
        (record) =>
          record.markdown ===
          '![image.png](https://github.com/user-attachments/image)',
      );
    } finally {
      settleUpload('');
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.each([
    '(attachment upload pending: image.png; image will be attached later)<!-- server-attachment:{id} -->',
    '(attachment upload pending: image.png; image will be attached later; server-attachment:{id})',
  ])('replaces the pending notice form %s after upload', async (notice) => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({ directory });
      const id = 'aaaaaaaa-0000-4000-8000-000000000001';
      await mkdir(join(directory, 'attachments'), { recursive: true });
      await writeFile(
        join(directory, 'attachments', `${id}.json`),
        JSON.stringify({
          id,
          issueOrPullRequestUrl: issueUrl,
          fileName: 'image.png',
          filePath: join(directory, 'data', id),
          attempt: 0,
          nextAttemptAt: 0,
          markdown: '![image.png](https://github.com/user-attachments/image)',
          permanent: false,
        }),
      );
      const resolved = await outbox.resolveText(notice.replace('{id}', id));
      expect(resolved.text).toBe(
        '![image.png](https://github.com/user-attachments/image)',
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('turns a pending notice into failure text when its attachment record is gone', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({ directory, now: () => 0 });
      const write = executeWrite();
      await outbox.deferWrite(
        '/api/comment',
        {
          body: '(attachment upload pending: image.png; image will be attached later)<!-- server-attachment:aaaaaaaa-0000-4000-8000-000000000001 -->',
        },
        ['aaaaaaaa-0000-4000-8000-000000000001'],
      );
      await outbox.processDue({
        uploadAttachment: uploadMock(),
        executeWrite: write,
      });
      expect(write).toHaveBeenCalledWith(
        '/api/comment',
        expect.objectContaining({
          body: '(attachment upload failed: image.png)',
        }),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('honours rate-limit retry times and exponentially backs off thrown failures without dropping files', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    const { renameSpy, waitForAttachmentRecordRenames } =
      observeAttachmentRecordRenames();
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const uploadAttachment = uploadMock()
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
        ) satisfies jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      await handleAttachmentUpload(makeContext(outbox, uploadAttachment), {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'a.txt', contentBase64: 'AQI=' }],
      });
      await waitForAttachmentRecordRenames(2);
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
      renameSpy.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('replaces only the pending image line after upload and does not repost the comment', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    const { renameSpy, waitForAttachmentRecordRenames } =
      observeAttachmentRecordRenames();
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const upload = uploadMock()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image.png](https://github.com/user-attachments/image)',
          },
        ]) satisfies jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const issueRepository = mock<IssueRepository>();
      const context = makeContext(outbox, upload, issueRepository);
      const uploadResponse = await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'image.png', contentBase64: 'AQI=' }],
      });
      const placeholder = markdownFromUploadResponse(uploadResponse);
      await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `Before edit\n${placeholder}\nAfter edit`,
      });

      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.createCommentByUrl.mock.calls[0]?.[1]).toContain(
        placeholder,
      );

      await waitForAttachmentRecordRenames(2);
      now += 60_000;
      const write = executeWrite();
      let resolveWrite: () => void = () => undefined;
      const writeCalled = new Promise<void>((resolve) => {
        resolveWrite = resolve;
      });
      write.mockImplementation(async () => {
        resolveWrite();
        return { statusCode: 200, body: { ok: true } };
      });
      const processDue = outbox.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });
      await waitForPersistedAttachmentRecord(
        directory,
        (record) =>
          record.markdown ===
          '![image.png](https://github.com/user-attachments/image)',
      );
      await writeCalled;
      await processDue;

      expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(
        '/api/comment',
        expect.objectContaining({
          body: 'Before edit\n![image.png](https://github.com/user-attachments/image)\nAfter edit',
        }),
      );
    } finally {
      renameSpy.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('removes a comment write without an identity after ten not-found attempts', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({ directory, now: () => now });
      await outbox.deferWrite(
        '/api/comment',
        { body: 'comment whose image is ready' },
        [],
      );
      const write = executeWrite().mockResolvedValue({
        statusCode: 404,
        body: { ok: false, error: 'comment not found' },
      });

      for (let attempt = 0; attempt < 10; attempt += 1) {
        await outbox.processDue({
          uploadAttachment: uploadMock(),
          executeWrite: write,
        });
        now += Math.min(30_000 * 2 ** attempt, 3_600_000);
      }

      expect(write).toHaveBeenCalledTimes(10);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('removes a review write without an identity after ten not-found attempts', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({ directory, now: () => now });
      await outbox.deferWrite(
        '/api/review',
        { action: 'replace_review_body', commentBody: 'review body' },
        [],
      );
      const write = executeWrite().mockResolvedValue({
        statusCode: 404,
        body: { ok: false, error: 'review not found' },
      });

      for (let attempt = 0; attempt < 10; attempt += 1) {
        await outbox.processDue({
          uploadAttachment: uploadMock(),
          executeWrite: write,
        });
        now += Math.min(30_000 * 2 ** attempt, 3_600_000);
      }

      expect(write).toHaveBeenCalledTimes(10);
      expect(await fs.readdir(join(directory, 'writes'))).toHaveLength(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('updates a stale comment at most once across repeated due passes', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({ directory });
      const upload = uploadMock();
      const issueRepository = mock<IssueRepository>();
      const attachmentId = 'aaaaaaaa-0000-4000-8000-000000000001';
      await mkdir(join(directory, 'attachments'), { recursive: true });
      await writeFile(
        join(directory, 'attachments', `${attachmentId}.json`),
        JSON.stringify({
          id: attachmentId,
          issueOrPullRequestUrl: issueUrl,
          fileName: 'image.png',
          filePath: join(directory, 'data', attachmentId),
          attempt: 0,
          nextAttemptAt: 0,
          markdown: '![image.png](https://github.com/user-attachments/image)',
          permanent: false,
        }),
      );
      issueRepository.getIssueByUrl.mockResolvedValue(
        mock<Issue>({
          url: issueUrl,
          org: 'o',
          repo: 'r',
          number: 1,
          title: 'Issue',
          body: '',
          labels: [],
          assignees: [],
          state: 'OPEN',
          itemId: 'item',
        }),
      );
      const pending = `(attachment upload pending: image.png; image will be attached later; server-attachment:${attachmentId})`;
      issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
        { id: 7, author: 'user', body: pending, createdAt: new Date(0) },
      ]);
      const context = makeContext(outbox, upload, issueRepository);
      await outbox.deferCommentBodyUpdate({
        issueUrl,
        commentId: 7,
        body: pending,
        attachmentIds: [attachmentId],
      });
      await outbox.processDue({
        uploadAttachment: uploadMock(),
        executeWrite: (path, body) =>
          path === '/api/comment'
            ? handleComment(context, body)
            : Promise.reject(new Error(`unexpected path: ${path}`)),
      });
      await outbox.processDue({
        uploadAttachment: uploadMock(),
        executeWrite: (path, body) =>
          path === '/api/comment'
            ? handleComment(context, body)
            : Promise.reject(new Error(`unexpected path: ${path}`)),
      });
      expect(issueRepository.updateIssueCommentBody).toHaveBeenCalledTimes(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('backs off a non-deleted-object 404 with the normal first retry delay', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      const now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({ directory, now: () => now });
      await outbox.deferWrite(
        '/api/triage',
        { issueUrl, action: 'set_status' },
        [],
      );
      const write = executeWrite().mockResolvedValue({
        statusCode: 404,
        body: { ok: false, error: 'issue not found' },
      });

      await outbox.processDue({
        uploadAttachment: uploadMock(),
        executeWrite: write,
      });

      const [writeFile] = await fs.readdir(join(directory, 'writes'));
      if (writeFile === undefined)
        throw new Error('deferred write was removed');
      const storedWrite: unknown = JSON.parse(
        await fs.readFile(join(directory, 'writes', writeFile), 'utf8'),
      );
      if (
        storedWrite === null ||
        typeof storedWrite !== 'object' ||
        !('nextAttemptAt' in storedWrite) ||
        typeof storedWrite.nextAttemptAt !== 'number'
      ) {
        throw new Error('stored write has no next attempt time');
      }
      expect(storedWrite.nextAttemptAt).toBe(now + 30_000);

      await outbox.processDue({
        uploadAttachment: uploadMock(),
        executeWrite: write,
      });
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('keeps a legacy persisted write and delivers it after the outbox restarts', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      const now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const upload = uploadMock().mockResolvedValue([
        {
          fileName: 'image.png',
          status: 'uploaded',
          markdown: '![image.png](https://github.com/user-attachments/image)',
        },
      ]);
      const context = makeContext(outbox, upload);
      const uploadResponse = await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'image.png', contentBase64: 'AQI=' }],
      });
      const markdown = markdownFromUploadResponse(uploadResponse);
      const [attachmentFile] = await fs.readdir(join(directory, 'attachments'));
      const attachmentId = attachmentFile.replace(/\.json$/, '');
      await fs.mkdir(join(directory, 'writes'), { recursive: true });
      await fs.writeFile(
        join(directory, 'writes', 'legacy-write.json'),
        JSON.stringify({
          id: 'legacy-write',
          path: '/api/comment',
          body: { body: `Legacy ${markdown}` },
          attachmentIds: [attachmentId],
          attempt: 0,
          nextAttemptAt: now,
        }),
      );

      const restarted = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
      });
      const write = executeWrite();
      await restarted.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });

      expect(write).toHaveBeenCalledTimes(1);
      expect(write.mock.calls[0]?.[1].body).toContain(
        '![image.png](https://github.com/user-attachments/image)',
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('delivers a persisted triage write with its resolved image after an outbox restart', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-triage-restart-'),
    );
    try {
      const first = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      const pendingUpload = uploadMock().mockImplementation(
        () => new Promise<IssueAttachmentUploadResult[]>(() => {}),
      );
      const uploadResponse = await handleAttachmentUpload(
        makeContext(first, pendingUpload),
        {
          pjcode: 'acme',
          url: issueUrl,
          files: [{ fileName: 'a.txt', contentBase64: 'AQI=' }],
        },
      );
      const placeholder = markdownFromUploadResponse(uploadResponse);
      const attachmentId = (await first.referencedIds(placeholder))[0];
      if (attachmentId === undefined) throw new Error('attachment id missing');
      await first.deferWrite(
        '/api/triage',
        {
          pjcode: 'acme',
          action: 'close',
          issueUrl,
          projectItemId: 'PVTI_close_contract',
          commentBody: `[a.txt](${placeholder.match(/server-attachment:[0-9a-f-]+/)?.[0]})`,
        },
        [attachmentId],
      );

      const restarted = new ConsoleAttachmentOutbox({ directory });
      const upload = uploadMock().mockResolvedValue([
        {
          fileName: 'a.txt',
          status: 'uploaded',
          markdown: '[a.txt](https://github.com/user-attachments/a)',
        },
      ]);
      const write = executeWrite();
      await restarted.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });

      expect(write).toHaveBeenCalledWith(
        '/api/triage',
        expect.objectContaining({
          commentBody: '[a.txt](https://github.com/user-attachments/a)',
        }),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('omits the comment body when a persisted triage retry already posted it', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-triage-retry-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({ directory });
      await outbox.deferWrite(
        '/api/triage',
        {
          action: 'close',
          issueUrl,
          projectItemId: 'PVTI_close_contract',
          commentBody: '[a.txt](server-attachment:attachment-id)',
        },
        [],
      );
      const write = executeWrite().mockResolvedValue({
        statusCode: 502,
        body: { ok: false, commentPosted: true, error: 'close failed' },
      });

      await outbox.processDue({
        uploadAttachment: uploadMock(),
        executeWrite: write,
      });

      const files = await fs.readdir(join(directory, 'writes'));
      const [writeFile] = files;
      if (writeFile === undefined) throw new Error('deferred write missing');
      const persisted: unknown = JSON.parse(
        await fs.readFile(join(directory, 'writes', writeFile), 'utf8'),
      );
      expect(persisted).toHaveProperty('body');
      expect(persisted).not.toHaveProperty('body.commentBody');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('logs a rate-limited upload failure but does not retry it before its retry time', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const upload = uploadMock().mockResolvedValueOnce([
        {
          fileName: 'image.png',
          status: 'failed',
          error: 'rate limited',
          permanent: false,
          rateLimited: true,
          retryNotBeforeEpochMs: now + 90_000,
        },
      ]);
      const context = makeContext(outbox, upload);
      await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'image.png', contentBase64: 'AQI=' }],
      });
      await waitForPersistedAttachmentRecord(
        directory,
        (record) => record.attempt === 1,
      );
      const callsBeforeRetry = upload.mock.calls.length;
      now += 89_999;
      await outbox.processDue({
        uploadAttachment: upload,
        executeWrite: executeWrite(),
      });

      expect(upload).toHaveBeenCalledTimes(callsBeforeRetry);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0]?.[0]).toBe(
        '[console-attachment-outbox] attachment upload failed:',
      );
      expect(errorSpy.mock.calls[0]?.[1]).toMatchObject({
        fileName: 'image.png',
      });
      expect(errorSpy.mock.calls[0]?.[2]).toEqual({
        fileName: 'image.png',
        status: 'failed',
        error: 'rate limited',
        permanent: false,
        rateLimited: true,
        retryNotBeforeEpochMs: 1_700_000_090_000,
      });
    } finally {
      errorSpy.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('returns immediately when inline upload wait is zero', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    let resolveUpload!: (result: IssueAttachmentUploadResult[]) => void;
    const { renameSpy, waitForAttachmentRecordRenames } =
      observeAttachmentRecordRenames(100);
    let uploadSettled = false;
    try {
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      let uploadStarted!: () => void;
      const uploadStartedPromise = new Promise<void>((resolve) => {
        uploadStarted = resolve;
      });
      const upload = uploadMock().mockImplementation(() => {
        uploadStarted();
        return new Promise<IssueAttachmentUploadResult[]>((resolve) => {
          resolveUpload = (result) => {
            uploadSettled = true;
            resolve(result);
          };
        });
      }) satisfies jest.MockedFunction<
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

      await uploadStartedPromise;
      const returnedImmediately = await responsePromise.then(
        () => !uploadSettled,
      );
      expect(returnedImmediately).toBe(true);
      const response = await responsePromise;
      expect(response.body).toMatchObject({ ok: true });
      resolveUpload([
        {
          fileName: 'a.txt',
          status: 'uploaded',
          markdown: '[a.txt](https://github.com/user-attachments/a)',
        },
      ]);
      await responsePromise;
      await waitForAttachmentRecordRenames(2);
    } finally {
      renameSpy?.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('a late upload is available to a restarted outbox for an immediate deferred write', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    let resolveUpload!: (result: IssueAttachmentUploadResult[]) => void;
    let uploadSettled = false;
    const { renameSpy, waitForAttachmentRecordRenames } =
      observeAttachmentRecordRenames(250);
    try {
      const first = new ConsoleAttachmentOutbox({
        directory,
        inlineUploadWaitMs: 0,
      });
      let uploadStarted!: () => void;
      const uploadStartedPromise = new Promise<void>((resolve) => {
        uploadStarted = resolve;
      });
      const upload = uploadMock()
        .mockImplementationOnce(() => {
          uploadStarted();
          return new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveUpload = (result) => {
              uploadSettled = true;
              resolve(result);
            };
          });
        })
        .mockResolvedValue([]) satisfies jest.MockedFunction<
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
      await uploadStartedPromise;
      const returnedImmediately = await responsePromise.then(
        () => !uploadSettled,
      );
      expect(returnedImmediately).toBe(true);
      const response = await responsePromise;
      const placeholder = markdownFromUploadResponse(response);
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
      await waitForAttachmentRecordRenames(2);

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
      renameSpy.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('completes a deferred replacement without writing when the pending line was removed', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-removed-line-'),
    );
    let resolveUpload!: (result: IssueAttachmentUploadResult[]) => void;
    const uploadAttachment = uploadMock().mockImplementation(
      () =>
        new Promise<IssueAttachmentUploadResult[]>((resolve) => {
          resolveUpload = resolve;
        }),
    );
    const issueRepository = mock<IssueRepository>();
    const issue = mock<Issue>({
      url: issueUrl,
      org: 'o',
      repo: 'r',
      number: 1,
      body: 'current issue body',
    });
    issueRepository.getIssueByUrl.mockResolvedValue(issue);
    issueRepository.getIssueOrPullRequestComments.mockResolvedValue([
      {
        id: 41,
        author: 'test-user',
        body: 'before\nsomeone removed the image\nafter',
        createdAt: new Date(0),
      },
    ]);
    const outbox = new ConsoleAttachmentOutbox({
      directory,
      inlineUploadWaitMs: 0,
    });
    try {
      const stored = await outbox.storeUpload(
        {
          issueOrPullRequestUrl: issueUrl,
          fileName: 'image.png',
          content: new Uint8Array([1]),
        },
        uploadAttachment,
      );
      const [attachmentId] = await outbox.referencedIds(stored.markdown);
      if (attachmentId === undefined) throw new Error('attachment id missing');
      const writeId = await outbox.deferWrite(
        '/api/comment',
        {
          issueUrl,
          commentId: 41,
          commentKind: 'issue',
          commentBodyUpdateFromOutbox: true,
          body: stored.markdown,
        },
        [attachmentId],
      );
      resolveUpload([
        {
          fileName: 'image.png',
          status: 'uploaded',
          markdown: '![image](https://github.com/user-attachments/image)',
        },
      ]);
      const executeWrite = jest.fn(
        async (requestPath: string, body: Record<string, unknown>) =>
          handleIssueCommentBodyUpdate(
            makeContext(outbox, uploadAttachment, issueRepository),
            body,
          ),
      );
      await outbox.processDue({ uploadAttachment, executeWrite });
      expect(executeWrite).toHaveBeenCalledWith(
        '/api/comment',
        expect.objectContaining({ commentId: 41 }),
      );
      expect(issueRepository.updateIssueCommentBody).not.toHaveBeenCalled();
      await expect(
        fs.access(join(directory, 'writes', `${writeId}.json`)),
      ).rejects.toThrow();
      await expect(
        fs.access(join(directory, 'completed-writes', `${writeId}.json`)),
      ).resolves.toBeUndefined();
    } finally {
      resolveUpload?.([]);
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('keeps concurrent uploads and deferred writes for a later processDue call', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    const { renameSpy, waitForAttachmentRecordRenames } =
      observeAttachmentRecordRenames();
    let resolveFirst!: (result: IssueAttachmentUploadResult[]) => void;
    let resolveSecond!: (result: IssueAttachmentUploadResult[]) => void;
    let secondUploadSettled = false;
    let firstUploadStarted!: () => void;
    let secondUploadStarted!: () => void;
    const firstUploadStartedPromise = new Promise<void>((resolve) => {
      firstUploadStarted = resolve;
    });
    const secondUploadStartedPromise = new Promise<void>((resolve) => {
      secondUploadStarted = resolve;
    });
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const upload = uploadMock()
        .mockRejectedValueOnce(new Error('initial failure'))
        .mockImplementationOnce(() => {
          firstUploadStarted();
          return new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveFirst = resolve;
          });
        })
        .mockImplementationOnce(() => {
          secondUploadStarted();
          return new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveSecond = (result) => {
              secondUploadSettled = true;
              resolve(result);
            };
          });
        }) satisfies jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const context = makeContext(outbox, upload);
      const firstResponse = await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'first.txt', contentBase64: 'AQI=' }],
      });
      const firstPlaceholder = markdownFromUploadResponse(firstResponse);
      await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `First ${firstPlaceholder}`,
      });
      await waitForAttachmentRecordRenames(2);
      now += 30_000;
      const write = executeWrite();
      const processing = outbox.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });
      await firstUploadStartedPromise;

      const secondResponsePromise = handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'second.txt', contentBase64: 'AgM=' }],
      });
      await secondUploadStartedPromise;
      const secondReturnedImmediately = await secondResponsePromise.then(
        () => !secondUploadSettled,
      );
      expect(secondReturnedImmediately).toBe(true);
      const secondResponse = await secondResponsePromise;
      const secondPlaceholder = markdownFromUploadResponse(secondResponse);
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
      await waitForAttachmentRecordRenames(4);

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
      renameSpy.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  const runDeferredWriteWithPendingUpload = async (
    filesystemDelayMs: number,
    releaseSecondBeforeProcessDue: boolean,
  ): Promise<void> => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    let resolveFirst!: (result: IssueAttachmentUploadResult[]) => void;
    const readdir = fs.readdir;
    const readdirSpy =
      filesystemDelayMs === 0
        ? null
        : jest
            .spyOn(fs, 'readdir')
            .mockImplementation(async (path, options) => {
              if (String(path).endsWith('/attachments'))
                await new Promise((resolve) =>
                  setTimeout(resolve, filesystemDelayMs),
                );
              return readdir(path, options);
            });
    const { renameSpy, waitForAttachmentRecordRenames } =
      observeAttachmentRecordRenames();
    try {
      const now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      let resolveSecondUpload!: (result: IssueAttachmentUploadResult[]) => void;
      const upload = uploadMock()
        .mockImplementationOnce(
          () =>
            new Promise<IssueAttachmentUploadResult[]>((resolve) => {
              resolveFirst = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<IssueAttachmentUploadResult[]>((resolve) => {
              resolveSecondUpload = resolve;
            }),
        ) satisfies jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const context = makeContext(outbox, upload);

      await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'first.txt', contentBase64: 'AQI=' }],
      });
      await waitForAttachmentRecordRenames(1);
      const secondResponse = await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'second.txt', contentBase64: 'AgM=' }],
      });
      const secondPlaceholder = markdownFromUploadResponse(secondResponse);
      const commentResponse = await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `Second ${secondPlaceholder}`,
      });
      expect(commentResponse.body).toMatchObject({ ok: true });
      expect(commentResponse.body).not.toHaveProperty('deferred');

      let resolveWrite!: () => void;
      const writeCalled = new Promise<void>((resolve) => {
        resolveWrite = resolve;
      });
      const write = executeWrite().mockImplementation(async () => {
        resolveWrite();
        return { statusCode: 200, body: { ok: true } };
      });
      const secondUploadResult = [
        {
          fileName: 'second.txt',
          status: 'uploaded' as const,
          markdown: '[second.txt](https://github.com/user-attachments/second)',
        },
      ];
      if (releaseSecondBeforeProcessDue)
        resolveSecondUpload(secondUploadResult);
      const processing = outbox.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });
      if (!releaseSecondBeforeProcessDue)
        resolveSecondUpload(secondUploadResult);
      await writeCalled;
      expect(write).toHaveBeenCalledWith(
        '/api/comment',
        expect.objectContaining({
          body: 'Second [second.txt](https://github.com/user-attachments/second)',
        }),
      );
      resolveFirst([]);
      await processing;
    } finally {
      readdirSpy?.mockRestore();
      renameSpy.mockRestore();
      resolveFirst?.([]);
      await rm(directory, { recursive: true, force: true });
    }
  };

  test.each([
    { name: 'without a filesystem delay', delayMs: 0 },
    { name: 'with the attachment listing delayed', delayMs: 100 },
  ])(
    'does not let an upload that never resolves block another deferred write $name',
    async ({ delayMs }) => {
      await runDeferredWriteWithPendingUpload(delayMs, true);
    },
  );

  test('does not let an upload that never resolves block another deferred write whose upload completes late', async () => {
    await runDeferredWriteWithPendingUpload(0, false);
  });

  test('does not let an upload that is still pending block another deferred write', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    let resolveFirst:
      ((result: IssueAttachmentUploadResult[]) => void) | undefined;
    let processing: Promise<void> | undefined;
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 1_000,
      });
      const attemptedFileNames = new Set<string>();
      const upload = uploadMock().mockImplementation((input) => {
        const fileName =
          'files' in input ? input.files[0].fileName : input.fileName;
        if (!attemptedFileNames.has(fileName)) {
          attemptedFileNames.add(fileName);
          return Promise.reject(new Error('transient upload failure'));
        }
        if (fileName === 'first.txt') {
          return new Promise<IssueAttachmentUploadResult[]>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve([
          {
            fileName: 'second.txt',
            status: 'uploaded',
            markdown:
              '[second.txt](https://github.com/user-attachments/second)',
          },
        ] satisfies IssueAttachmentUploadResult[]);
      }) satisfies jest.MockedFunction<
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
      const secondPlaceholder = markdownFromUploadResponse(secondResponse);
      await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `Second ${secondPlaceholder}`,
      });

      now += 60_000;
      let resolveWriteCalled!: () => void;
      const writeCalled = new Promise<void>((resolve) => {
        resolveWriteCalled = resolve;
      });
      const write = executeWrite().mockImplementation(async () => {
        resolveWriteCalled();
        return { statusCode: 200, body: { ok: true } };
      });
      processing = outbox.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });
      await writeCalled;
      expect(write).toHaveBeenCalledWith(
        '/api/comment',
        expect.objectContaining({
          body: 'Second [second.txt](https://github.com/user-attachments/second)',
        }),
      );
    } finally {
      resolveFirst?.([]);
      if (processing) await processing;
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('posts a comment immediately when its server attachment id is unknown', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    try {
      const outbox = new ConsoleAttachmentOutbox({ directory });
      const issueRepository = mock<IssueRepository>();
      const createCommentByUrl = issueRepository.createCommentByUrl;
      createCommentByUrl.mockResolvedValue({
        id: 1,
        author: 'alice',
        body: 'See server-attachment:unknown',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const context = {
        ...makeContext(outbox, uploadMock()),
        resolveIssueRepository: () => issueRepository,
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
    let abandonedUpload: jest.MockedFunction<UploadAttachment> | undefined;
    let abandonedProcessing: Promise<void> | undefined;
    const { renameSpy, waitForAttachmentRecordRenames } =
      observeAttachmentRecordRenames();
    let resolveAbandonedUpload!: (
      result: IssueAttachmentUploadResult[],
    ) => void;
    try {
      let now = 1_700_000_000_000;
      const first = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const initialUpload = uploadMock().mockRejectedValue(
        new Error('offline'),
      ) satisfies jest.MockedFunction<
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
      const placeholder = markdownFromUploadResponse(response);
      await handleComment(makeContext(first, initialUpload), {
        pjcode: 'acme',
        url: issueUrl,
        body: `See ${placeholder}`,
      });
      await waitForAttachmentRecordRenames(2);
      now += 30_000;

      let abandonedUploadStarted!: () => void;
      const abandonedUploadStartedPromise = new Promise<void>((resolve) => {
        abandonedUploadStarted = resolve;
      });
      abandonedUpload = uploadMock().mockImplementation(() => {
        abandonedUploadStarted();
        return new Promise<IssueAttachmentUploadResult[]>((resolve) => {
          resolveAbandonedUpload = resolve;
        });
      }) satisfies jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      abandonedProcessing = first.processDue({
        uploadAttachment: abandonedUpload,
        executeWrite: executeWrite(),
      });
      await abandonedUploadStartedPromise;
      expect(abandonedUpload).toHaveBeenCalledTimes(1);
      await rm(join(directory, 'process.lock'), { force: true });

      const restarted = new ConsoleAttachmentOutbox({ directory });
      const upload = uploadMock().mockResolvedValue([
        {
          fileName: 'a.txt',
          status: 'uploaded',
          markdown: '[a.txt](https://github.com/user-attachments/a)',
        },
      ]) satisfies jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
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
      renameSpy.mockRestore();
      resolveAbandonedUpload?.([]);
      if (abandonedProcessing) await abandonedProcessing;
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('a restarted outbox resumes a stored upload and replaces the pending image line', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    const { renameSpy, waitForAttachmentRecordRenames } =
      observeAttachmentRecordRenames();
    try {
      const now = 1_700_000_000_000;
      const first = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const firstUpload = jest
        .fn()
        .mockRejectedValue(new Error('offline')) satisfies jest.MockedFunction<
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
      const placeholder = markdownFromUploadResponse(response);
      await handleComment(makeContext(first, firstUpload), {
        pjcode: 'acme',
        url: issueUrl,
        body: `See ${placeholder}`,
      });
      await waitForAttachmentRecordRenames(2);

      const restarted = new ConsoleAttachmentOutbox({
        directory,
        now: () => now + 60_000,
      });
      const upload = uploadMock().mockResolvedValue([
        {
          fileName: 'a.txt',
          status: 'uploaded',
          markdown: '[a.txt](https://github.com/user-attachments/a)',
        },
      ]) satisfies jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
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
      renameSpy.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('posts triage immediately without an actionId when the project is unresolved', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    const { renameSpy, waitForAttachmentRecordRenames } =
      observeAttachmentRecordRenames();
    try {
      const now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const upload = uploadMock()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce([
          {
            fileName: 'a.txt',
            status: 'uploaded',
            markdown: '[a.txt](https://github.com/user-attachments/a)',
          },
        ]) satisfies jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const context = makeContext(outbox, upload);
      const uploadResponse = await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'a.txt', contentBase64: 'AQI=' }],
      });
      const placeholder = markdownFromUploadResponse(uploadResponse);
      await waitForAttachmentRecordRenames(2);
      const withAttachment = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl,
        projectItemId: 'PVTI_1',
        actionId: 'must-not-persist',
        commentBody: `See ${placeholder}`,
      });
      expect(
        (await fs.readdir(join(directory, 'writes')).catch(() => [])).length,
      ).toBe(0);
      expect(
        (await fs.readdir(join(directory, 'data'))).length,
      ).toBeGreaterThan(0);
      expect(
        (await fs.readdir(join(directory, 'attachments'))).length,
      ).toBeGreaterThan(0);

      const withoutAttachment = await handleTriage(context, {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl,
        projectItemId: 'PVTI_1',
        actionId: 'must-not-persist-either',
      });
      expect(withAttachment).toEqual(withoutAttachment);
    } finally {
      renameSpy.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('defers triage without an actionId and retries commentless after commentPosted', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    const { renameSpy, waitForAttachmentRecordRenames } =
      observeAttachmentRecordRenames();
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const upload = uploadMock()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce([
          {
            fileName: 'a.txt',
            status: 'uploaded',
            markdown: '[a.txt](https://github.com/user-attachments/a)',
          },
        ]) satisfies jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
      const context = makeContext(outbox, upload);
      const uploadResponse = await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'a.txt', contentBase64: 'AQI=' }],
      });
      const placeholder = markdownFromUploadResponse(uploadResponse);
      const attachmentId = placeholderIdOf(placeholder);
      await waitForAttachmentRecordRenames(2);
      await outbox.deferWrite(
        '/api/triage',
        {
          pjcode: 'acme',
          action: 'set_status',
          issueUrl,
          projectItemId: 'PVTI_1',
          statusName: 'Todo',
          commentBody: `See ${placeholder}`,
        },
        [attachmentId],
      );
      now += 60_000;
      let resolveFirstWrite: () => void = () => undefined;
      const firstWriteCalled = new Promise<void>((resolve) => {
        resolveFirstWrite = resolve;
      });
      const write = jest
        .fn<ReturnType<ExecuteWrite>, Parameters<ExecuteWrite>>()
        .mockImplementationOnce(async () => {
          resolveFirstWrite();
          return { statusCode: 502, body: { ok: false, commentPosted: true } };
        })
        .mockImplementationOnce(async () => ({
          statusCode: 200,
          body: { ok: true },
        }));
      const processDue = outbox.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });
      await waitForPersistedAttachmentRecord(
        directory,
        (record) =>
          record.markdown === '[a.txt](https://github.com/user-attachments/a)',
      );
      await firstWriteCalled;
      await processDue;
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
      renameSpy.mockRestore();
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
      const upload = uploadMock().mockResolvedValue([
        {
          fileName: 'a.txt',
          status: 'failed',
          error: 'invalid',
          permanent: true,
        },
      ]) satisfies jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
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
      expect(await fs.readdir(join(directory, 'data'))).toEqual([]);
      expect(await fs.readdir(join(directory, 'attachments'))).toHaveLength(1);
      await outbox.processDue({
        uploadAttachment: upload,
        executeWrite: executeWrite(),
      });
      expect(upload).toHaveBeenCalledTimes(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('keeps a completed attachment for drafts after seven days from upload', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-retention-'),
    );
    try {
      let now = 1_700_000_000_000;
      const upload = uploadMock().mockResolvedValue([
        {
          fileName: 'a.txt',
          status: 'uploaded',
          markdown: '[a.txt](https://github.com/user-attachments/a)',
        },
      ]);
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const issueRepository = mock<IssueRepository>();
      issueRepository.createCommentByUrl.mockResolvedValue({
        id: 1,
        author: 'alice',
        body: 'draft [a.txt](https://github.com/user-attachments/a)',
        createdAt: new Date(0),
      });
      const context = makeContext(outbox, upload, issueRepository);
      const stored = await outbox.storeUpload(
        {
          issueOrPullRequestUrl: issueUrl,
          fileName: 'a.txt',
          content: new Uint8Array([1]),
        },
        upload,
      );
      await waitForPersistedAttachmentRecord(
        directory,
        (record) =>
          record.markdown === '[a.txt](https://github.com/user-attachments/a)',
      );
      const [recordFile] = await fs.readdir(join(directory, 'attachments'));
      if (recordFile === undefined)
        throw new Error('attachment record missing');
      const attachmentId = recordFile.replace(/\.json$/, '');
      await outbox.deferWrite(
        '/api/comment',
        { url: issueUrl, pjcode: 'acme', body: `draft ${stored.markdown}` },
        [attachmentId],
      );
      const executeWrite = jest
        .fn<ReturnType<ExecuteWrite>, Parameters<ExecuteWrite>>()
        .mockResolvedValue({ statusCode: 200, body: { ok: true } });
      await outbox.processDue({
        uploadAttachment: upload,
        executeWrite,
      });
      expect(executeWrite).toHaveBeenCalledWith(
        '/api/comment',
        expect.objectContaining({
          body: 'draft [a.txt](https://github.com/user-attachments/a)',
        }),
      );
      expect(await fs.readdir(join(directory, 'attachments'))).toContain(
        recordFile,
      );
      expect(await fs.readdir(join(directory, 'data'))).toEqual([]);

      await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `draft ${stored.markdown}`,
      });
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        issueUrl,
        'draft [a.txt](https://github.com/user-attachments/a)',
      );

      now += 7 * 24 * 60 * 60 * 1000 + 1;
      await outbox.processDue({
        uploadAttachment: upload,
        executeWrite: executeWrite,
      });
      expect(await fs.readdir(join(directory, 'attachments'))).toContain(
        recordFile,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test.each([
    {
      draft: (attachmentId: string) =>
        `![image.png](server-attachment:${attachmentId})`,
      expected: '![image.png](https://github.com/user-attachments/image)',
    },
    {
      draft: (attachmentId: string) =>
        `(attachment upload pending: image.png; image will be attached later)<!-- server-attachment:${attachmentId} -->`,
      expected: '![image.png](https://github.com/user-attachments/image)',
    },
  ])(
    'resolves a finished upload from a draft after seven days without a held write',
    async ({ draft, expected }) => {
      const directory = await mkdtemp(
        join(tmpdir(), 'console-attachment-outbox-draft-retention-'),
      );
      try {
        let now = 1_700_000_000_000;
        const upload = uploadMock().mockResolvedValue([
          {
            fileName: 'image.png',
            status: 'uploaded',
            markdown: '![image.png](https://github.com/user-attachments/image)',
          },
        ]);
        const outbox = new ConsoleAttachmentOutbox({
          directory,
          now: () => now,
          inlineUploadWaitMs: 0,
        });
        const response = await handleAttachmentUpload(
          makeContext(outbox, upload),
          {
            pjcode: 'acme',
            url: issueUrl,
            files: [{ fileName: 'image.png', contentBase64: 'AQI=' }],
          },
        );
        const placeholder = markdownFromUploadResponse(response);
        const attachmentId = placeholderIdOf(placeholder);

        await waitForPersistedAttachmentRecord(
          directory,
          (record) =>
            record.markdown ===
            '![image.png](https://github.com/user-attachments/image)',
        );
        await outbox.processDue({
          uploadAttachment: upload,
          executeWrite: executeWrite(),
        });

        now += 8 * 24 * 60 * 60 * 1000;
        await outbox.processDue({
          uploadAttachment: upload,
          executeWrite: executeWrite(),
        });

        await expect(outbox.resolveText(draft(attachmentId))).resolves.toHaveProperty(
          'text',
          expected,
        );
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  test('keeps a permanent failure record after seven days from applying its failure text', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-failure-retention-'),
    );
    try {
      let now = 1_700_000_000_000;
      const upload = uploadMock().mockResolvedValue([
        {
          fileName: 'a.txt',
          status: 'failed',
          error: 'invalid file',
          permanent: true,
        },
      ]);
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const issueRepository = mock<IssueRepository>();
      issueRepository.createCommentByUrl.mockResolvedValue({
        id: 1,
        author: 'alice',
        body: 'draft (attachment upload failed: a.txt)',
        createdAt: new Date(0),
      });
      const context = makeContext(outbox, upload, issueRepository);
      const stored = await outbox.storeUpload(
        {
          issueOrPullRequestUrl: issueUrl,
          fileName: 'a.txt',
          content: new Uint8Array([1]),
        },
        upload,
      );
      await waitForPersistedAttachmentRecord(
        directory,
        (record) => record.markdown === '(attachment upload failed: a.txt)',
      );
      const [recordFile] = await fs.readdir(join(directory, 'attachments'));
      if (recordFile === undefined)
        throw new Error('attachment record missing');
      await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `draft ${stored.markdown}`,
      });
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        issueUrl,
        'draft (attachment upload failed: a.txt)',
      );
      await outbox.processDue({
        uploadAttachment: upload,
        executeWrite: executeWrite(),
      });
      expect(await fs.readdir(join(directory, 'attachments'))).toContain(
        recordFile,
      );
      now += 7 * 24 * 60 * 60 * 1000 + 1;
      await outbox.processDue({
        uploadAttachment: upload,
        executeWrite: executeWrite(),
      });
      expect(await fs.readdir(join(directory, 'attachments'))).toContain(
        recordFile,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('posts a comment with a permanent upload failure marker and keeps the file', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    const { renameSpy, waitForAttachmentRecordRenames } =
      observeAttachmentRecordRenames();
    try {
      const now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
        inlineUploadWaitMs: 0,
      });
      const upload = uploadMock().mockResolvedValue([
        {
          fileName: 'a.txt',
          status: 'failed',
          error: 'invalid file',
          permanent: true,
        },
      ]);
      const issueRepository = mock<IssueRepository>();
      const context = makeContext(outbox, upload, issueRepository);
      const uploadResponse = await handleAttachmentUpload(context, {
        pjcode: 'acme',
        url: issueUrl,
        files: [{ fileName: 'a.txt', contentBase64: 'AQI=' }],
      });
      const placeholder = markdownFromUploadResponse(uploadResponse);
      await waitForAttachmentRecordRenames(1);
      const placeholderMatch = placeholder.match(
        /server-attachment:([0-9a-f-]+)/,
      );
      if (placeholderMatch === null) throw new Error('missing placeholder id');
      await waitForAttachmentRecordRenames(2);
      await handleComment(context, {
        pjcode: 'acme',
        url: issueUrl,
        body: `See ${placeholder}`,
      });
      expect(await outbox.markdownFor(placeholderMatch[1])).toBe(
        '(attachment upload failed: a.txt)',
      );
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        issueUrl,
        'See (attachment upload failed: a.txt)',
      );
      expect(
        issueRepository.createCommentByUrl.mock.calls[0]?.[1],
      ).not.toContain('server-attachment:');

      const write = executeWrite();
      await outbox.processDue({
        uploadAttachment: upload,
        executeWrite: write,
      });

      expect(write).not.toHaveBeenCalled();
      const storedFiles = await fs.readdir(join(directory, 'data'));
      expect(storedFiles).toHaveLength(1);
    } finally {
      renameSpy.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });

  test('does not execute a write again after its successful removal fails', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-attachment-outbox-'),
    );
    const remove = jest.spyOn(fs, 'rm').mockImplementationOnce(async () => {
      throw new Error('disk temporarily unavailable');
    });
    try {
      let now = 1_700_000_000_000;
      const outbox = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
      });
      await outbox.deferWrite('/api/comment', { body: 'hello' }, []);
      const write = executeWrite();
      await outbox.processDue({
        uploadAttachment: uploadMock(),
        executeWrite: write,
      });
      now += 60_000;
      await outbox.processDue({
        uploadAttachment: uploadMock(),
        executeWrite: write,
      });

      const restarted = new ConsoleAttachmentOutbox({
        directory,
        now: () => now,
      });
      await restarted.processDue({
        uploadAttachment: uploadMock(),
        executeWrite: write,
      });
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      remove.mockRestore();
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
      const upload = uploadMock().mockResolvedValue([
        {
          fileName: 'a.txt',
          status: 'uploaded',
          markdown: '[a.txt](https://github.com/user-attachments/a)',
        },
      ]) satisfies jest.MockedFunction<
        IssueAttachmentRepository['uploadAttachment']
      >;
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
        { uploadAttachment: uploadMock(), executeWrite: executeWrite() },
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
