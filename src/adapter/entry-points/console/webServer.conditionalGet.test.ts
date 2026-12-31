import { expect } from '@jest/globals';
import { mock } from 'jest-mock-extended';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';

import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { IssueTitleStateCache } from './consoleReadApi';
import { startWebServer, stopWebServer } from './webServer';

const testToken = 'conditional-get-test-token';

type TestResponse = {
  statusCode: number;
  body: Buffer;
  headers: http.IncomingHttpHeaders;
};

const requestServer = (
  server: http.Server,
  requestPath: string,
  headers: http.OutgoingHttpHeaders = {},
): Promise<TestResponse> => {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('server is not listening on a TCP port');
  }
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port: address.port, path: requestPath, headers },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks),
            headers: response.headers,
          }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
};

const writeListJson = (dataDir: string, value: unknown): void => {
  const directory = path.join(dataDir, 'acme', 'stories');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'list.json'), JSON.stringify(value));
};

const listPath = `/projects/acme/stories/list.json?k=${testToken}`;

describe('webServer conditional GET of console data', () => {
  let temporaryDirectory: string;
  let dataDir: string;
  let server: http.Server;

  beforeEach(async () => {
    temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-conditional-get-'),
    );
    dataDir = path.join(temporaryDirectory, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    writeListJson(dataDir, { items: [{ id: 1, title: 'first' }] });
    server = await startWebServer({
      accessToken: testToken,
      repositoryNameWithOwner: 'test-owner/test-repo',
      uiDistDir: path.join(temporaryDirectory, 'ui-dist'),
      consoleDataOutputDir: dataDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
    });
  });

  afterEach(async () => {
    await stopWebServer(server);
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  it('serves the stored list.json body unchanged with a 200', async () => {
    const response = await requestServer(server, listPath);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body.toString('utf-8'))).toEqual({
      items: [{ id: 1, title: 'first' }],
    });
    expect(response.headers['content-type']).toBe(
      'application/json; charset=utf-8',
    );
  });

  it('keeps a missing list.json as a non-cacheable 404', async () => {
    const response = await requestServer(
      server,
      `/projects/acme/prs/list.json?k=${testToken}`,
    );
    expect(response.statusCode).toBe(404);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers.etag).toBeUndefined();
  });

  it('sends a strong ETag and private, no-cache for list.json', async () => {
    const response = await requestServer(server, listPath);
    expect(response.headers.etag).toMatch(/^"[^"]+"$/);
    expect(response.headers.etag).not.toMatch(/^W\//);
    expect(response.headers['cache-control']).toBe('private, no-cache');
    expect(response.headers.vary).toContain('Accept-Encoding');
  });

  it('answers 304 with an empty body when If-None-Match matches', async () => {
    const first = await requestServer(server, listPath);
    const second = await requestServer(server, listPath, {
      'If-None-Match': String(first.headers.etag),
    });
    expect(second.statusCode).toBe(304);
    expect(second.body.length).toBe(0);
    expect(second.headers.etag).toBe(first.headers.etag);
    expect(second.headers['cache-control']).toBe('private, no-cache');
    expect(second.headers.vary).toContain('Accept-Encoding');
  });

  it('answers 304 when the matching tag is one of several listed', async () => {
    const first = await requestServer(server, listPath);
    const second = await requestServer(server, listPath, {
      'If-None-Match': `"other", ${String(first.headers.etag)}`,
    });
    expect(second.statusCode).toBe(304);
  });

  it('answers 200 with a new ETag when the content changed', async () => {
    const first = await requestServer(server, listPath);
    writeListJson(dataDir, { items: [{ id: 1, title: 'changed' }] });
    const second = await requestServer(server, listPath, {
      'If-None-Match': String(first.headers.etag),
    });
    expect(second.statusCode).toBe(200);
    expect(second.headers.etag).not.toBe(first.headers.etag);
    expect(JSON.parse(second.body.toString('utf-8'))).toEqual({
      items: [{ id: 1, title: 'changed' }],
    });
  });

  it('never answers 304 to an unauthenticated request', async () => {
    const first = await requestServer(server, listPath);
    const second = await requestServer(
      server,
      '/projects/acme/stories/list.json',
      { 'If-None-Match': String(first.headers.etag) },
    );
    expect(second.statusCode).not.toBe(304);
    expect(second.statusCode).not.toBe(200);
    expect(second.headers.etag).toBeUndefined();
    expect(second.body.toString('utf-8')).not.toContain('first');
  });

  it('never answers 304 to a wrong token', async () => {
    const first = await requestServer(server, listPath);
    const second = await requestServer(
      server,
      '/projects/acme/stories/list.json?k=wrong',
      { 'If-None-Match': String(first.headers.etag) },
    );
    expect(second.statusCode).not.toBe(304);
    expect(second.statusCode).not.toBe(200);
  });

  describe('compression interplay', () => {
    it('derives a different ETag per content encoding', async () => {
      const identity = await requestServer(server, listPath);
      const gzip = await requestServer(server, listPath, {
        'Accept-Encoding': 'gzip',
      });
      expect(gzip.headers['content-encoding']).toBe('gzip');
      expect(gzip.headers.etag).toBeDefined();
      expect(gzip.headers.etag).not.toBe(identity.headers.etag);
      expect(JSON.parse(zlib.gunzipSync(gzip.body).toString('utf-8'))).toEqual({
        items: [{ id: 1, title: 'first' }],
      });
    });

    it('answers 304 to a gzip request carrying the gzip ETag', async () => {
      const first = await requestServer(server, listPath, {
        'Accept-Encoding': 'gzip',
      });
      const second = await requestServer(server, listPath, {
        'Accept-Encoding': 'gzip',
        'If-None-Match': String(first.headers.etag),
      });
      expect(second.statusCode).toBe(304);
      expect(second.body.length).toBe(0);
      expect(second.headers['content-encoding']).toBeUndefined();
    });

    it('answers 200 when the ETag of another encoding is presented', async () => {
      const identity = await requestServer(server, listPath);
      const second = await requestServer(server, listPath, {
        'Accept-Encoding': 'gzip',
        'If-None-Match': String(identity.headers.etag),
      });
      expect(second.statusCode).toBe(200);
      expect(second.headers['content-encoding']).toBe('gzip');
    });
  });

  describe('If-None-Match forms', () => {
    it.each([
      { name: 'wildcard', build: () => '*', expected: 304 },
      {
        name: 'weak-prefixed copy of the tag',
        build: (etag: string) => `W/${etag}`,
        expected: 304,
      },
      {
        name: 'unrelated tag',
        build: () => '"unrelated"',
        expected: 200,
      },
    ])('answers $expected for $name', async ({ build, expected }) => {
      const first = await requestServer(server, listPath);
      const second = await requestServer(server, listPath, {
        'If-None-Match': build(String(first.headers.etag)),
      });
      expect(second.statusCode).toBe(expected);
    });
  });

  describe('read API JSON', () => {
    const projectsPath = `/api/projects?k=${testToken}`;

    it('revalidates /api/projects with an ETag and 304', async () => {
      const first = await requestServer(server, projectsPath);
      expect(first.statusCode).toBe(200);
      expect(first.headers['cache-control']).toBe('private, no-cache');
      const second = await requestServer(server, projectsPath, {
        'If-None-Match': String(first.headers.etag),
      });
      expect(second.statusCode).toBe(304);
      expect(second.body.length).toBe(0);
    });

    it('does not answer 304 to an unauthenticated /api/projects request', async () => {
      const first = await requestServer(server, projectsPath);
      const second = await requestServer(server, '/api/projects', {
        'If-None-Match': String(first.headers.etag),
      });
      expect(second.statusCode).not.toBe(304);
      expect(second.statusCode).not.toBe(200);
    });

    it('keeps an error response non-cacheable and without an ETag', async () => {
      const response = await requestServer(
        server,
        `/api/projectreadmeconfig?k=${testToken}`,
      );
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.headers.etag).toBeUndefined();
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });
});

describe('webServer conditional GET of read-only detail endpoints', () => {
  let temporaryDirectory: string;
  let server: http.Server;

  beforeEach(async () => {
    temporaryDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-conditional-detail-'),
    );
    const issueRepository = mock<IssueRepository>();
    issueRepository.getIssueOrPullRequestBody.mockResolvedValue('body text');
    issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
    issueRepository.getIssueOrPullRequestState.mockResolvedValue({
      title: 'Issue title',
      state: 'OPEN',
      merged: false,
      isPullRequest: false,
      stateReason: '',
    });
    server = await startWebServer({
      accessToken: testToken,
      repositoryNameWithOwner: 'test-owner/test-repo',
      uiDistDir: path.join(temporaryDirectory, 'ui-dist'),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository,
      issueTitleStateCache: new IssueTitleStateCache(),
      port: 0,
    });
  });

  afterEach(async () => {
    await stopWebServer(server);
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  it.each([
    { endpoint: '/api/itembody', payload: { body: 'body text' } },
    { endpoint: '/api/comments', payload: { comments: [] } },
  ])(
    'revalidates $endpoint with an ETag and answers 304 on a match',
    async ({ endpoint, payload }) => {
      const detailPath = `${endpoint}?k=${testToken}&url=https://github.com/o/r/issues/1`;
      const first = await requestServer(server, detailPath);
      expect(first.statusCode).toBe(200);
      expect(JSON.parse(first.body.toString('utf-8'))).toEqual(payload);
      expect(first.headers['cache-control']).toBe('private, no-cache');
      const second = await requestServer(server, detailPath, {
        'If-None-Match': String(first.headers.etag),
      });
      expect(second.statusCode).toBe(304);
      expect(second.body.length).toBe(0);
    },
  );

  it('revalidates /api/issuetitle with an ETag and answers 304 on a match', async () => {
    const detailPath = `/api/issuetitle?k=${testToken}&url=https://github.com/o/r/issues/1`;
    const first = await requestServer(server, detailPath);
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toBe('private, no-cache');
    const second = await requestServer(server, detailPath, {
      'If-None-Match': String(first.headers.etag),
    });
    expect(second.statusCode).toBe(304);
    expect(second.body.length).toBe(0);
  });
});
