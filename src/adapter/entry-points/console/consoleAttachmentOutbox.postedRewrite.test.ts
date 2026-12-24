import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConsoleAttachmentOutbox } from './consoleAttachmentOutbox';
import type { ConsoleOperationResponse } from './consoleOperationApi';

const issueUrl = 'https://github.com/acme/repo/issues/101';
const secondIssueUrl = 'https://github.com/acme/repo/issues/102';
const attachmentId = 'aaaaaaaa-0000-4000-8000-000000000001';
const secondAttachmentId = 'aaaaaaaa-0000-4000-8000-000000000002';
const githubUrl = 'https://github.com/user-attachments/assets/101';
const secondGithubUrl = 'https://github.com/user-attachments/assets/102';
const postedRewriteIssueUrl =
  'https://github.com/example/project/issues/placeholder';

type PostedComment = { commentId: number; body: string };
type ContractDependencies = Omit<
  Parameters<ConsoleAttachmentOutbox['processDue']>[0],
  'listPostedComments'
> & {
  listPostedComments: (
    issueOrPullRequestUrl: string,
  ) => Promise<PostedComment[]>;
};

const success: ConsoleOperationResponse = {
  statusCode: 200,
  body: { ok: true },
};

const seedUploadedAttachment = async (
  directory: string,
  id: string,
  markdown: string,
  issueOrPullRequestUrl: string,
): Promise<void> => {
  const dataPath = join(directory, 'data', id);
  await mkdir(join(directory, 'attachments'), { recursive: true });
  await mkdir(join(directory, 'data'), { recursive: true });
  await writeFile(dataPath, Buffer.from('uploaded-bytes'));
  await writeFile(
    join(directory, 'attachments', `${id}.json`),
    JSON.stringify({
      id,
      issueOrPullRequestUrl,
      fileName: 'image.png',
      filePath: dataPath,
      attempt: 0,
      nextAttemptAt: Number.MAX_SAFE_INTEGER,
      markdown,
      permanent: false,
    }),
  );
};

const createDirectory = async (): Promise<string> =>
  mkdtemp(join(tmpdir(), 'console-attachment-repair-'));

const dependenciesFor = (
  listPostedComments: ContractDependencies['listPostedComments'],
) => {
  const edit = jest
    .fn<Promise<ConsoleOperationResponse>, [string, Record<string, unknown>]>()
    .mockResolvedValue(success);
  const dependencies: ContractDependencies = {
    uploadAttachment: jest.fn(),
    executeWrite: edit,
    listPostedComments,
  };
  return {
    edit,
    dependencies,
  };
};

describe('posted server attachment placeholder repair', () => {
  it('rewrites a posted placeholder to the uploaded GitHub markdown', async () => {
    const directory = await createDirectory();
    try {
      await seedUploadedAttachment(
        directory,
        attachmentId,
        `![image.png](${githubUrl})`,
        issueUrl,
      );
      const listPostedComments = jest
        .fn<Promise<PostedComment[]>, [string]>()
        .mockResolvedValue([
          {
            commentId: 101,
            body: `![image](server-attachment:${attachmentId})`,
          },
        ]);
      const { edit, dependencies } = dependenciesFor(listPostedComments);
      await new ConsoleAttachmentOutbox({ directory }).processDue(dependencies);

      expect(listPostedComments).toHaveBeenCalledWith(issueUrl);
      expect(edit).toHaveBeenCalledWith('/api/issuecommentbody', {
        issueUrl,
        commentId: 101,
        body: `![image](${githubUrl})`,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rewrites only real attachment markdown in posted comments', async () => {
    const cases = [
      {
        body: `Mention server-attachment:${attachmentId} as text.`,
        expectedBody: null,
      },
      {
        body: `\`server-attachment:${attachmentId}\``,
        expectedBody: null,
      },
      {
        body: `\`\`server-attachment:${attachmentId}\`\``,
        expectedBody: null,
      },
      {
        body: `\`\`\`markdown\n> ![quoted](server-attachment:${attachmentId})\n\`\`\``,
        expectedBody: null,
      },
      {
        body: `![real](server-attachment:${attachmentId})\n\`\`\`markdown\n> ![quoted](server-attachment:${attachmentId})\n\`\`\``,
        expectedBody: `![real](${githubUrl})\n\`\`\`markdown\n> ![quoted](server-attachment:${attachmentId})\n\`\`\``,
      },
    ];

    for (const testCase of cases) {
      const directory = await createDirectory();
      try {
        await seedUploadedAttachment(
          directory,
          attachmentId,
          `![image.png](${githubUrl})`,
          postedRewriteIssueUrl,
        );
        const listPostedComments = jest
          .fn<Promise<PostedComment[]>, [string]>()
          .mockResolvedValue([
            {
              commentId: 1,
              body: testCase.body,
            },
          ]);
        const { edit, dependencies } = dependenciesFor(listPostedComments);

        await new ConsoleAttachmentOutbox({ directory }).processDue(
          dependencies,
        );

        expect(edit).toHaveBeenCalledTimes(
          testCase.expectedBody === null ? 0 : 1,
        );
        if (testCase.expectedBody !== null)
          expect(edit).toHaveBeenCalledWith('/api/issuecommentbody', {
            issueUrl: postedRewriteIssueUrl,
            commentId: 1,
            body: testCase.expectedBody,
          });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  it('does not list an attachment again after a restart', async () => {
    const directory = await createDirectory();
    try {
      await seedUploadedAttachment(
        directory,
        attachmentId,
        `![image.png](${githubUrl})`,
        issueUrl,
      );
      const listPostedComments = jest
        .fn<Promise<PostedComment[]>, [string]>()
        .mockResolvedValue([
          {
            commentId: 101,
            body: `![image](server-attachment:${attachmentId})`,
          },
        ]);
      const first = dependenciesFor(listPostedComments).dependencies;
      await new ConsoleAttachmentOutbox({ directory }).processDue(first);
      const second = dependenciesFor(listPostedComments).dependencies;
      await new ConsoleAttachmentOutbox({ directory }).processDue(second);

      expect(listPostedComments).toHaveBeenCalledTimes(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('continues other work and retries a failed listing after backoff', async () => {
    const directory = await createDirectory();
    try {
      let now = 1_700_000_000_000;
      await seedUploadedAttachment(
        directory,
        attachmentId,
        `![image.png](${githubUrl})`,
        issueUrl,
      );
      await seedUploadedAttachment(
        directory,
        secondAttachmentId,
        `![image.png](${secondGithubUrl})`,
        secondIssueUrl,
      );
      await mkdir(join(directory, 'writes'), { recursive: true });
      await writeFile(
        join(directory, 'writes', 'deferred.json'),
        JSON.stringify({
          id: 'deferred',
          path: '/api/comment',
          body: {
            url: issueUrl,
            body: `![image](server-attachment:${attachmentId})`,
          },
          attachmentIds: [attachmentId],
          attempt: 0,
          nextAttemptAt: now,
        }),
      );
      const listPostedComments = jest
        .fn<Promise<PostedComment[]>, [string]>()
        .mockImplementation(async (url) => {
          if (url === secondIssueUrl) throw new Error('GitHub unavailable');
          return [
            {
              commentId: 101,
              body: `![image](server-attachment:${attachmentId})`,
            },
          ];
        });
      const { edit, dependencies } = dependenciesFor(listPostedComments);
      const outbox = new ConsoleAttachmentOutbox({ directory, now: () => now });
      await outbox.processDue(dependencies);

      expect(edit).toHaveBeenCalledWith(
        '/api/comment',
        expect.objectContaining({ body: `![image](${githubUrl})` }),
      );
      expect(edit).toHaveBeenCalledWith('/api/issuecommentbody', {
        issueUrl,
        commentId: 101,
        body: `![image](${githubUrl})`,
      });

      const firstCallCount = listPostedComments.mock.calls.length;
      now += 30_000 - 1;
      await outbox.processDue(dependencies);
      expect(listPostedComments).toHaveBeenCalledTimes(firstCallCount);
      now += 1;
      await outbox.processDue(dependencies);
      expect(listPostedComments).toHaveBeenCalledTimes(firstCallCount + 1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('removes an attachment after its deferred write and posted comments are handled', async () => {
    const directory = await createDirectory();
    try {
      const dataPath = join(directory, 'data', attachmentId);
      const attachmentPath = join(
        directory,
        'attachments',
        `${attachmentId}.json`,
      );
      await mkdir(join(directory, 'attachments'), { recursive: true });
      await mkdir(join(directory, 'data'), { recursive: true });
      await mkdir(join(directory, 'writes'), { recursive: true });
      await writeFile(dataPath, Buffer.from('uploaded-bytes'));
      await writeFile(
        attachmentPath,
        JSON.stringify({
          id: attachmentId,
          issueOrPullRequestUrl: issueUrl,
          fileName: 'image.png',
          filePath: dataPath,
          attempt: 0,
          nextAttemptAt: Number.MAX_SAFE_INTEGER,
          markdown: `![image.png](${githubUrl})`,
          permanent: false,
        }),
      );
      await writeFile(
        join(directory, 'writes', 'deferred.json'),
        JSON.stringify({
          id: 'deferred',
          path: '/api/comment',
          body: {
            url: issueUrl,
            body: `![image](server-attachment:${attachmentId})`,
          },
          attachmentIds: [attachmentId],
          attempt: 0,
          nextAttemptAt: 0,
        }),
      );
      const listPostedComments = jest
        .fn<Promise<PostedComment[]>, [string]>()
        .mockResolvedValue([
          {
            commentId: 101,
            body: `![image](server-attachment:${attachmentId})`,
          },
        ]);
      const { edit, dependencies } = dependenciesFor(listPostedComments);

      await new ConsoleAttachmentOutbox({ directory, now: () => 0 }).processDue(
        dependencies,
      );

      expect(edit).toHaveBeenCalledWith('/api/comment', {
        url: issueUrl,
        body: `![image](${githubUrl})`,
      });
      expect(edit).toHaveBeenCalledWith('/api/issuecommentbody', {
        issueUrl,
        commentId: 101,
        body: `![image](${githubUrl})`,
      });
      await expect(access(attachmentPath)).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(access(dataPath)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
