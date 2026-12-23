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
  type ConsoleOperationContext,
  type ConsoleOperationResponse,
} from './consoleOperationApi';
import { ConsoleAttachmentOutbox } from './consoleAttachmentOutbox';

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
              markdown: '![image.png](server-attachment:',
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
});
