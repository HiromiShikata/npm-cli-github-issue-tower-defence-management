import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'jest-mock-extended';
import { ConsoleAttachmentOutbox } from './consoleAttachmentOutbox';
import { createWebServer, type WebServerOptions } from './webServer';
import type {
  IssueAttachmentUploadRequest,
  IssueAttachmentUploadResult,
} from '../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { ALLOWED_ATTACHMENT_EXTENSIONS } from '../../repositories/LocalCommandIssueAttachmentRepository';

const itemUrl = 'https://github.com/example/repository/issues/1';
const chunkPath = '/api/upload-chunk';
const statusPath = '/api/upload-chunk-status';
const day = 24 * 60 * 60 * 1000;
type ChunkOptions = WebServerOptions & {
  attachmentChunkDirectory: string;
  attachmentChunkNow: () => number;
};

const uploadResult = (fileName: string): IssueAttachmentUploadResult[] => [
  {
    fileName,
    status: 'uploaded',
    markdown: `![${fileName}](https://github.com/example/${fileName})`,
  },
];

const options = (
  directory: string,
  now: () => number,
  uploadAttachment: (
    request: IssueAttachmentUploadRequest,
  ) => Promise<string | IssueAttachmentUploadResult[]>,
  requestBodyMaxBytes = 1024 * 1024,
): ChunkOptions => ({
  accessToken: 'access-token',
  requestBodyMaxBytes,
  uiDistDir: '/tmp',
  consoleDataOutputDir: null,
  inTmuxDataDir: null,
  dashboardDir: null,
  dashboardDataDir: null,
  dashboardProjectNames: [],
  resolveGithubToken: () => 'github-token',
  issueRepository: mock<IssueRepository>(),
  resolveProject: async () => null,
  isPjcodeConfigured: () => true,
  isRepositoryConfigured: () => true,
  attachmentOutbox: new ConsoleAttachmentOutbox({ directory }),
  issueAttachmentRepository: { uploadAttachment },
  attachmentChunkDirectory: directory,
  attachmentChunkNow: now,
});

const request = async (
  server: ReturnType<typeof createWebServer>,
  path: string,
  body: unknown,
  token = 'access-token',
): Promise<{ status: number; body: unknown }> => {
  const encoded = JSON.stringify(body);
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server did not listen');
  return new Promise((resolve, reject) => {
    const client = http.request(
      {
        port: address.port,
        path,
        method: 'POST',
        headers: {
          'x-pv-token': token,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(encoded),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const contentType = response.headers['content-type'] ?? '';
          resolve({
            status: response.statusCode ?? 0,
            body:
              text && contentType.includes('application/json')
                ? JSON.parse(text)
                : text || null,
          });
        });
      },
    );
    client.on('error', reject);
    client.end(encoded);
  });
};

const listen = async (
  server: ReturnType<typeof createWebServer>,
): Promise<void> => new Promise((resolve) => server.listen(0, resolve));
const allowedFileName = `screen${ALLOWED_ATTACHMENT_EXTENSIONS[0] ?? '.png'}`;
const statusBody = (key: string): Record<string, unknown> => ({
  pjcode: 'project',
  url: itemUrl,
  fileName: allowedFileName,
  totalBytes: 3,
  uploadKey: key,
});
const chunkBody = (
  key: string,
  offset: number,
  contentBase64: string,
): Record<string, unknown> => ({ ...statusBody(key), offset, contentBase64 });

describe('chunk upload web routes', () => {
  it('appends chunks and returns the legacy upload body on the final chunk', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'console-chunk-route-'));
    const uploadAttachment = jest.fn(
      async (request: IssueAttachmentUploadRequest) => {
        if (!('files' in request)) throw new Error('expected batch upload');
        expect(request.files[0]?.content).toEqual(new Uint8Array([1, 2, 3]));
        return uploadResult('screen.png');
      },
    );
    const server = createWebServer(
      options(directory, Date.now, uploadAttachment),
    );
    await listen(server);
    try {
      await expect(
        request(server, statusPath, statusBody('key')),
      ).resolves.toMatchObject({
        status: 200,
        body: { receivedBytes: 0, result: null },
      });
      await expect(
        request(server, chunkPath, chunkBody('key', 0, 'AQI=')),
      ).resolves.toMatchObject({
        status: 200,
        body: { receivedBytes: 2, result: null },
      });
      await expect(
        request(server, chunkPath, chunkBody('key', 2, 'Aw==')),
      ).resolves.toMatchObject({
        status: 200,
        body: {
          receivedBytes: 3,
          result: { ok: true, results: uploadResult('screen.png') },
        },
      });
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('reports the real offset and does not write a wrong-offset chunk', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'console-chunk-offset-'));
    const uploadAttachment = jest.fn(async () => uploadResult('screen.png'));
    const server = createWebServer(
      options(directory, () => 1, uploadAttachment),
    );
    await listen(server);
    try {
      await request(server, chunkPath, chunkBody('offset', 0, 'AQI='));
      await expect(
        request(server, chunkPath, chunkBody('offset', 0, 'Aw==')),
      ).resolves.toMatchObject({ status: 200, body: { receivedBytes: 2 } });
      await request(server, chunkPath, chunkBody('offset', 2, 'Aw=='));
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('continues after a server restart and remembers a completed result without retaining bytes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'console-chunk-restart-'));
    const uploadAttachment = jest.fn(async () => uploadResult('screen.png'));
    const first = createWebServer(
      options(directory, () => 1, uploadAttachment),
    );
    await listen(first);
    await request(first, chunkPath, chunkBody('restart', 0, 'AQI='));
    first.close();
    const second = createWebServer(
      options(directory, () => 1, uploadAttachment),
    );
    await listen(second);
    try {
      await expect(
        request(second, statusPath, statusBody('restart')),
      ).resolves.toMatchObject({ body: { receivedBytes: 2 } });
      await request(second, chunkPath, chunkBody('restart', 2, 'Aw=='));
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
      second.close();
      const third = createWebServer(
        options(directory, () => 1, uploadAttachment),
      );
      await listen(third);
      try {
        await expect(
          request(third, statusPath, statusBody('restart')),
        ).resolves.toMatchObject({
          body: { receivedBytes: 3, result: { ok: true } },
        });
        const files = (await readdir(directory, { withFileTypes: true }))
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name);
        expect(files.length).toBeGreaterThan(0);
        const contents = await Promise.all(
          files.map((name) => readFile(join(directory, name))),
        );
        expect(
          contents.some((content) => content.includes(Buffer.from([1, 2, 3]))),
        ).toBe(false);
      } finally {
        third.close();
      }
    } finally {
      second.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('serializes concurrent screens using one uploadKey and returns one result', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-chunk-concurrent-'),
    );
    const uploadAttachment = jest.fn(async () => uploadResult('screen.png'));
    const server = createWebServer(
      options(directory, () => 1, uploadAttachment),
    );
    await listen(server);
    try {
      const results = await Promise.all([
        request(server, chunkPath, chunkBody('same', 0, 'AQID')),
        request(server, chunkPath, chunkBody('same', 0, 'AQID')),
      ]);
      expect(results[0]).toEqual(results[1]);
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('returns the completed upload to a lower-offset second screen without reuploading', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-chunk-completed-replay-'),
    );
    const uploadAttachment = jest.fn(async () => uploadResult('screen.png'));
    const server = createWebServer(
      options(directory, () => 1, uploadAttachment),
    );
    await listen(server);
    try {
      await expect(
        request(server, chunkPath, chunkBody('completed-replay', 0, 'AQID')),
      ).resolves.toMatchObject({
        body: { receivedBytes: 3, result: { ok: true } },
      });
      await expect(
        request(server, chunkPath, chunkBody('completed-replay', 0, 'AQ==')),
      ).resolves.toMatchObject({
        body: {
          receivedBytes: 3,
          result: { ok: true, results: uploadResult('screen.png') },
        },
      });
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('expires unfinished bytes at thirty days using the injected clock', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'console-chunk-expiry-'));
    let now = 1;
    const server = createWebServer(
      options(
        directory,
        () => now,
        jest.fn(async () => uploadResult('screen.png')),
      ),
    );
    await listen(server);
    try {
      await request(server, chunkPath, chunkBody('expiry', 0, 'AQI='));
      now += 30 * day - 1;
      await expect(
        request(server, statusPath, statusBody('expiry')),
      ).resolves.toMatchObject({ body: { receivedBytes: 2 } });
      now += 1;
      await expect(
        request(server, statusPath, statusBody('expiry')),
      ).resolves.toMatchObject({ body: { receivedBytes: 0 } });
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('expires a remembered result after thirty days and keeps a second operation link usable', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-chunk-result-expiry-'),
    );
    let now = 1;
    const server = createWebServer(
      options(
        directory,
        () => now,
        jest.fn(async () => uploadResult('screen.png')),
      ),
    );
    await listen(server);
    try {
      await request(server, chunkPath, chunkBody('result-expiry', 0, 'AQID'));
      const before = await request(
        server,
        statusPath,
        statusBody('result-expiry'),
      );
      expect(before).toMatchObject({ body: { result: { ok: true } } });
      now += 30 * day;
      await expect(
        request(server, statusPath, statusBody('result-expiry')),
      ).resolves.toMatchObject({ body: { receivedBytes: 0, result: null } });
      const second = await request(server, chunkPath, {
        ...chunkBody('result-expiry', 0, 'AQID'),
        uploadKey: 'second-operation',
      });
      expect(second).toMatchObject({ body: { result: { ok: true } } });
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects invalid authentication, extension, size, chunk, and path input without escaping the directory', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'console-chunk-validation-'),
    );
    const serverOptions = options(
      directory,
      () => 1,
      jest.fn(async () => uploadResult('screen.png')),
      32,
    );
    serverOptions.isRepositoryConfigured = () => true;
    const server = createWebServer(serverOptions);
    await listen(server);
    try {
      serverOptions.requestBodyMaxBytes = 1024;
      await expect(
        request(server, statusPath, statusBody('safe'), 'wrong-token'),
      ).resolves.toMatchObject({ status: 401 });
      await expect(
        request(server, chunkPath, {
          ...chunkBody('../escape', 0, 'AQI='),
          fileName: 'screen.exe',
        }),
      ).resolves.toMatchObject({ status: 400 });
      serverOptions.requestBodyMaxBytes = 32;
      await expect(
        request(server, chunkPath, {
          ...chunkBody('safe', 0, 'AQI='),
          totalBytes: 1000,
        }),
      ).resolves.toMatchObject({ status: 413 });
      serverOptions.requestBodyMaxBytes = 1024 * 1024;
      await expect(
        request(server, chunkPath, {
          ...chunkBody('safe-key', 0, Buffer.alloc(262145).toString('base64')),
        }),
      ).resolves.toMatchObject({ status: 400 });
      await expect(
        request(server, chunkPath, { ...chunkBody('bad/key', 0, 'AQI=') }),
      ).resolves.toMatchObject({ status: 400 });
      await expect(
        request(server, statusPath, {
          ...statusBody('safe'),
          fileName: 'screen.exe',
        }),
      ).resolves.toMatchObject({ status: 400 });
      serverOptions.isRepositoryConfigured = () => false;
      await expect(
        request(server, statusPath, statusBody('safe')),
      ).resolves.toMatchObject({ status: 403 });
      expect(
        (await readdir(directory)).every((name) => !name.includes('..')),
      ).toBe(true);
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('retains bytes after a transient failure and finishes with an empty final retry', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'console-chunk-transient-'));
    let attempts = 0;
    const uploadAttachment = jest.fn(
      async (): Promise<IssueAttachmentUploadResult[]> => {
        attempts += 1;
        const transientFailure: IssueAttachmentUploadResult[] = [
          {
            fileName: 'screen.png',
            status: 'failed',
            error: 'temporary',
            permanent: false,
          },
        ];
        return attempts === 1 ? transientFailure : uploadResult('screen.png');
      },
    );
    const serverOptions = options(directory, () => 1, uploadAttachment);
    serverOptions.attachmentOutbox = undefined;
    const server = createWebServer(serverOptions);
    await listen(server);
    try {
      await request(server, chunkPath, chunkBody('transient', 0, 'AQID'));
      await expect(
        request(server, chunkPath, {
          ...chunkBody('transient', 3, ''),
          totalBytes: 3,
        }),
      ).resolves.toMatchObject({ body: { result: { ok: true } } });
      expect(uploadAttachment).toHaveBeenCalledTimes(2);
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps the current single-request upload route working for an old client', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'console-legacy-upload-'));
    const uploadAttachment = jest.fn(
      async (request: IssueAttachmentUploadRequest) => {
        if (!('files' in request)) throw new Error('expected batch upload');
        return uploadResult(request.files[0]?.fileName ?? 'screen.png');
      },
    );
    const server = createWebServer(
      options(directory, () => 1, uploadAttachment),
    );
    await listen(server);
    try {
      await expect(
        request(server, '/api/upload', {
          pjcode: 'project',
          url: itemUrl,
          files: [{ fileName: 'screen.png', contentBase64: 'AQI=' }],
        }),
      ).resolves.toMatchObject({
        status: 200,
        body: { ok: true, results: uploadResult('screen.png') },
      });
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
    } finally {
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
