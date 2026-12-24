import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import {
  handleComment,
  type ConsoleOperationContext,
} from './consoleOperationApi';
import { ConsoleAttachmentOutbox } from './consoleAttachmentOutbox';

const issueUrl = 'https://github.com/acme/repo/issues/101';
const attachmentId = 'aaaaaaaa-0000-4000-8000-000000000001';
const githubMarkdown =
  '![image.png](https://github.com/user-attachments/assets/101)';

const makeContext = (
  attachmentOutbox: ConsoleAttachmentOutbox,
  issueRepository: jest.Mocked<IssueRepository>,
): ConsoleOperationContext => ({
  resolveIssueRepository: () => issueRepository,
  resolveProject: async () => null,
  isPjcodeConfigured: () => true,
  isRepositoryConfigured: () => true,
  consoleDataOutputDir: null,
  issueAttachmentRepository: {
    uploadAttachment: jest.fn(),
  },
  attachmentOutbox,
  resolveProjectRepository: null,
  invalidateProject: null,
  updateProjectCacheEntry: null,
  patchItemIntoQueuedTab: null,
  resolveWorkflowProjectBinding: null,
  workflowRepositoryNameWithOwner: null,
});

describe('handleComment with an uploaded server attachment', () => {
  it('posts the uploaded GitHub markdown instead of the placeholder', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'console-comment-'));
    try {
      const dataPath = join(directory, 'data', attachmentId);
      await mkdir(join(directory, 'attachments'), { recursive: true });
      await mkdir(join(directory, 'data'), { recursive: true });
      await writeFile(dataPath, Buffer.from('uploaded-bytes'));
      await writeFile(
        join(directory, 'attachments', `${attachmentId}.json`),
        JSON.stringify({
          id: attachmentId,
          issueOrPullRequestUrl: issueUrl,
          fileName: 'image.png',
          filePath: dataPath,
          attempt: 0,
          nextAttemptAt: Number.MAX_SAFE_INTEGER,
          markdown: githubMarkdown,
          permanent: false,
        }),
      );

      const issueRepository = mock<IssueRepository>();
      issueRepository.createCommentByUrl.mockResolvedValue({
        id: 101,
        author: 'alice',
        body: githubMarkdown,
        createdAt: new Date('2026-12-24T00:00:00.000Z'),
      });
      const response = await handleComment(
        makeContext(
          new ConsoleAttachmentOutbox({ directory }),
          issueRepository,
        ),
        {
          pjcode: 'acme',
          url: issueUrl,
          body: `![image.png](server-attachment:${attachmentId})`,
        },
      );

      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        issueUrl,
        githubMarkdown,
      );
      expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
