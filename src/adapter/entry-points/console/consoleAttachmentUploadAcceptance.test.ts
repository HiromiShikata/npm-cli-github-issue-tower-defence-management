import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { LocalCommandIssueAttachmentRepository } from '../../repositories/LocalCommandIssueAttachmentRepository';
import {
  attachmentMarkdownFromResult,
  ConsoleAttachmentPermanentFailureError,
  postConsoleAttachment,
} from './ui/src/features/console/lib/consoleApi';
import type { ConsoleOperationContext } from './consoleOperationApi';
import { handleAttachmentUpload } from './consoleOperationApi';
import { ConsoleAttachmentOutbox } from './consoleAttachmentOutbox';
import type { IssueAttachmentUploadResult } from '../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';

type AttachmentUploadRequest = {
  issueOrPullRequestUrl: string;
  files: { fileName: string; content: Uint8Array }[];
};

type AttachmentUploadResult =
  | { fileName: string; status: 'uploaded'; markdown: string }
  | { fileName: string; status: 'failed'; error: string; permanent: boolean };

const uploadContext = (
  uploadAttachment: (
    request: AttachmentUploadRequest,
  ) => Promise<AttachmentUploadResult[]>,
): ConsoleOperationContext => ({
  resolveIssueRepository: () => {
    throw new Error('issue repository is not used by attachment upload');
  },
  resolveProject: async () => null,
  isPjcodeConfigured: () => true,
  isRepositoryConfigured: () => true,
  consoleDataOutputDir: null,
  issueAttachmentRepository: {
    uploadAttachment: async (request) => {
      if (!('files' in request)) {
        throw new Error('single-file upload is not used by this test');
      }
      return uploadAttachment(request);
    },
  },
  resolveProjectRepository: null,
  invalidateProject: null,
  updateProjectCacheEntry: null,
  patchItemIntoQueuedTab: null,
  resolveWorkflowProjectBinding: null,
  workflowRepositoryNameWithOwner: null,
});

describe('multi-file console attachment upload contract', () => {
  it('accepts one request containing every file and returns one result per file', async () => {
    const uploadAttachment = {
      uploadAttachment: jest.fn(async (request: AttachmentUploadRequest) =>
        request.files.map((file) => ({
          fileName: file.fileName,
          status: 'uploaded' as const,
          markdown:
            file.fileName === 'first.png'
              ? '![first.png](https://github.com/user-attachments/first)'
              : '[second.txt](https://github.com/user-attachments/second)',
        })),
      ),
    };

    const response = await handleAttachmentUpload(
      uploadContext(uploadAttachment.uploadAttachment),
      {
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        files: [
          { fileName: 'first.png', contentBase64: 'AQI=' },
          { fileName: 'second.txt', contentBase64: 'AwQ=' },
        ],
      },
    );

    expect(response).toEqual({
      statusCode: 200,
      body: {
        ok: true,
        results: [
          {
            fileName: 'first.png',
            status: 'uploaded',
            markdown: '![first.png](https://github.com/user-attachments/first)',
          },
          {
            fileName: 'second.txt',
            status: 'uploaded',
            markdown:
              '[second.txt](https://github.com/user-attachments/second)',
          },
        ],
      },
    });
    expect(uploadAttachment.uploadAttachment).toHaveBeenCalledTimes(1);
    expect(uploadAttachment.uploadAttachment).toHaveBeenCalledWith({
      issueOrPullRequestUrl: 'https://github.com/o/r/issues/1',
      files: [
        { fileName: 'first.png', content: new Uint8Array([1, 2]) },
        { fileName: 'second.txt', content: new Uint8Array([3, 4]) },
      ],
    });
  });

  it('returns success and failure results for all files without stopping after one failure', async () => {
    const response = await handleAttachmentUpload(
      uploadContext(async (request) =>
        request.files.map((file) =>
          file.fileName === 'first.png'
            ? {
                fileName: file.fileName,
                status: 'uploaded' as const,
                markdown:
                  '![first.png](https://github.com/user-attachments/first)',
              }
            : file.fileName === 'broken.png'
              ? {
                  fileName: file.fileName,
                  status: 'failed' as const,
                  error: 'upload failed',
                  permanent: false,
                }
              : {
                  fileName: file.fileName,
                  status: 'failed' as const,
                  error: 'command stderr',
                  permanent: false,
                },
        ),
      ),
      {
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        files: [
          { fileName: 'first.png', contentBase64: 'AQI=' },
          { fileName: 'broken.png', contentBase64: 'AwQ=' },
          { fileName: 'last.png', contentBase64: 'BQY=' },
        ],
      },
    );

    expect(response).toEqual({
      statusCode: 200,
      body: {
        ok: true,
        results: [
          {
            fileName: 'first.png',
            status: 'uploaded',
            markdown: '![first.png](https://github.com/user-attachments/first)',
          },
          {
            fileName: 'broken.png',
            status: 'failed',
            error: 'upload failed',
            permanent: false,
          },
          {
            fileName: 'last.png',
            status: 'failed',
            error: 'command stderr',
            permanent: false,
          },
        ],
      },
    });
  });

  it('returns a timeout failure for each file not reported by the server backstop', async () => {
    const response = await handleAttachmentUpload(
      uploadContext(async (request) =>
        request.files.map((file) => ({
          fileName: file.fileName,
          status: 'failed' as const,
          error: 'upload timed out',
          permanent: false,
        })),
      ),
      {
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        files: [
          { fileName: 'waiting.png', contentBase64: 'AQI=' },
          { fileName: 'also-waiting.png', contentBase64: 'AwQ=' },
        ],
      },
    );

    expect(response).toEqual({
      statusCode: 200,
      body: {
        ok: true,
        results: [
          {
            fileName: 'waiting.png',
            status: 'failed',
            error: 'upload timed out',
            permanent: false,
          },
          {
            fileName: 'also-waiting.png',
            status: 'failed',
            error: 'upload timed out',
            permanent: false,
          },
        ],
      },
    });
  });
});

describe('single-file client upload reaches the server as a per-file result', () => {
  const POLICY_FAILURE =
    'asset upload policy request to https://github.com/upload/policies/assets failed with HTTP 422';

  it('reports a policy 422 of a single-file client request as a permanent per-file failure the client raises as permanent', async () => {
    const originalFetch = globalThis.fetch;
    const sentBodies: string[] = [];
    const uploadFetch = jest.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (typeof init?.body === 'string') sentBodies.push(init.body);
        return new Response(JSON.stringify({ ok: true, results: [] }));
      },
    );
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === '/api/upload-chunk-status'
        ? new Response('{}', {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })
        : uploadFetch(input, init)) as typeof fetch;
    try {
      await postConsoleAttachment({
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        fileName: 'huge.png',
        contentBase64: 'AQI=',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
    const clientBodyText = sentBodies[0];
    const parsedClientBody: unknown = JSON.parse(clientBodyText);
    if (
      parsedClientBody === null ||
      typeof parsedClientBody !== 'object' ||
      Array.isArray(parsedClientBody)
    ) {
      throw new Error('the client request body is not a JSON object');
    }
    const clientBody = Object.fromEntries(Object.entries(parsedClientBody));
    const repository = new LocalCommandIssueAttachmentRepository(
      {
        runCommand: async (_program, args) => ({
          stdout: JSON.stringify({
            filePath: args[1],
            status: 'failed',
            error: POLICY_FAILURE,
          }),
          stderr: '',
          exitCode: 3,
        }),
        spawnInteractive: jest.fn(),
      },
      () => 'token',
      await mkdtemp(join(tmpdir(), 'attachment-test-root-')),
      () => undefined,
    );

    const response = await handleAttachmentUpload(
      {
        ...uploadContext(async () => []),
        issueAttachmentRepository: repository,
      },
      clientBody,
    );

    expect(response.statusCode).toBe(200);
    const responseBody: unknown = response.body;
    const results =
      responseBody !== null &&
      typeof responseBody === 'object' &&
      'results' in responseBody
        ? responseBody.results
        : undefined;
    expect(results).toEqual([
      {
        fileName: 'huge.png',
        status: 'failed',
        error: POLICY_FAILURE,
        permanent: true,
      },
    ]);
    expect(() => attachmentMarkdownFromResult(JSON.stringify(results))).toThrow(
      ConsoleAttachmentPermanentFailureError,
    );
  });

  it('returns permanent single-file failures in the route response body', async () => {
    const results: IssueAttachmentUploadResult[] = [
      {
        fileName: 'huge.png',
        status: 'failed',
        error: POLICY_FAILURE,
        permanent: true,
      },
    ];
    const response = await handleAttachmentUpload(
      {
        ...uploadContext(async () => []),
        attachmentOutbox: new ConsoleAttachmentOutbox({
          directory: await mkdtemp(join(tmpdir(), 'attachment-outbox-')),
        }),
        issueAttachmentRepository: {
          uploadAttachment: async () => results,
        },
      },
      {
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        fileName: 'huge.png',
        contentBase64: 'AQI=',
      },
    );

    expect(response).toEqual({
      statusCode: 200,
      body: { ok: false, results },
    });
  });
});
