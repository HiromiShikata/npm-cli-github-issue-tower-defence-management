import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import type {
  LiveSessionCreateResult,
  LiveSessionRepository,
} from '../../../domain/usecases/adapter-interfaces/LiveSessionRepository';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { startWebServer, stopWebServer } from './webServer';

const token = 'console-request-body-test-token';
const requestBodyMaxBytes = 1024;

class RecordingLiveSessionRepository implements LiveSessionRepository {
  readonly calls: string[] = [];

  createFromSdpOffer(sdpOffer: string): Promise<LiveSessionCreateResult> {
    this.calls.push(sdpOffer);
    return Promise.resolve({
      type: 'created',
      sdpAnswer: 'ANSWER-SDP',
      sessionId: 'live_request_body_test',
    });
  }
}

const postRaw = (
  server: http.Server,
  requestPath: string,
  payload: Buffer,
  contentType = 'application/json',
): Promise<{
  statusCode: number;
  body: string;
  connection: string | undefined;
}> => {
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('server is not listening');
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path: `${requestPath}?k=${token}`,
        method: 'POST',
        headers: {
          'Content-Type': contentType,
          'Content-Length': payload.byteLength,
        },
      },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            connection: response.headers.connection,
          }),
        );
      },
    );
    req.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EPIPE' || error.code === 'ECONNRESET') return;
      reject(error);
    });
    req.end(payload);
  });
};

describe('console HTTP request body limit', () => {
  let dataDirectory: string;
  let server: http.Server;

  beforeEach(async () => {
    dataDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-request-body-http-'),
    );
    server = await startWebServer({
      accessToken: token,
      repositoryNameWithOwner:
        'HiromiShikata/npm-cli-github-issue-tower-defence-management',
      uiDistDir: path.join(dataDirectory, 'ui-dist'),
      consoleDataOutputDir: dataDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository: mock<IssueRepository>(),
      resolveProject: async () => null,
      isPjcodeConfigured: () => false,
      port: 0,
      requestBodyMaxBytes,
    });
  });

  afterEach(async () => {
    await stopWebServer(server);
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });

  it('answers an authenticated body one byte over the limit with HTTP 413 and closes the connection', async () => {
    const oversized = Buffer.alloc(requestBodyMaxBytes + 1, 0x61);

    const result = await postRaw(server, '/api/upload', oversized);

    expect(result.statusCode).toBe(413);
    expect(JSON.parse(result.body)).toEqual({
      error: 'request body is too large',
    });
    expect(result.connection).toBe('close');
  });

  it('answers an oversized SDP offer on the live sessions route with HTTP 413 before relaying it', async () => {
    await stopWebServer(server);
    const liveSessionRepository = new RecordingLiveSessionRepository();
    server = await startWebServer({
      accessToken: token,
      repositoryNameWithOwner:
        'HiromiShikata/npm-cli-github-issue-tower-defence-management',
      uiDistDir: path.join(dataDirectory, 'ui-dist'),
      consoleDataOutputDir: dataDirectory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      issueRepository: mock<IssueRepository>(),
      resolveProject: async () => null,
      isPjcodeConfigured: () => false,
      liveSessionRepository,
      port: 0,
      requestBodyMaxBytes,
    });
    const oversized = Buffer.alloc(requestBodyMaxBytes + 1, 0x61);

    const result = await postRaw(
      server,
      '/api/live/sessions',
      oversized,
      'application/sdp',
    );

    expect(result.statusCode).toBe(413);
    expect(JSON.parse(result.body)).toEqual({
      error: 'request body is too large',
    });
    expect(result.connection).toBe('close');
    expect(liveSessionRepository.calls).toEqual([]);
  });

  it('still parses a normal authenticated body and reaches the operation handler', async () => {
    const result = await postRaw(server, '/api/upload', Buffer.from('{}'));

    expect(result.statusCode).toBe(400);
    expect(JSON.parse(result.body)).toEqual({ error: 'url is required' });
  });
});
