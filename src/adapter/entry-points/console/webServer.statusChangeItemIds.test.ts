import * as http from 'node:http';
import { startWebServer, stopWebServer } from './webServer';

const request = (
  server: http.Server,
  method: string,
  path: string,
  body?: unknown,
  token?: string,
) =>
  new Promise<{ statusCode: number; body: string }>((resolve, reject) => {
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server is not listening');
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const request = http.request(
      {
        host: '127.0.0.1',
        port: address.port,
        path,
        method,
        headers: {
          ...(payload === undefined
            ? {}
            : {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(payload),
              }),
          ...(token === undefined ? {} : { 'x-pv-token': token }),
        },
      },
      (response) => {
        const chunks: Uint8Array[] = [];
        response.on('data', (chunk: Uint8Array) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            statusCode: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    request.on('error', reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });

const itemIdsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => `PVTI_${index + 1}`);

describe('web server status change endpoint with projectId and itemIds', () => {
  it('answers 202 for a valid items body, 400 for each malformed items body, and 401 without a token', async () => {
    const server = await startWebServer({
      accessToken: 'auth-value',
      port: 0,
      uiDistDir: process.cwd(),
      consoleDataOutputDir: null,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      resolveProject: async () => null,
      isPjcodeConfigured: () => false,
    });
    try {
      expect(
        (
          await request(
            server,
            'POST',
            '/api/statuschange',
            { projectId: 'PVT_1', itemIds: ['PVTI_1'] },
            'auth-value',
          )
        ).statusCode,
      ).toBe(202);
      const malformed: Array<{ name: string; body: unknown }> = [
        {
          name: 'empty itemIds',
          body: { projectId: 'PVT_1', itemIds: [] },
        },
        {
          name: '101 itemIds',
          body: { projectId: 'PVT_1', itemIds: itemIdsOf(101) },
        },
        {
          name: 'non-string item id',
          body: { projectId: 'PVT_1', itemIds: ['PVTI_1', 3] },
        },
        {
          name: 'missing projectId',
          body: { itemIds: ['PVTI_1'] },
        },
      ];
      for (const testCase of malformed) {
        const result = await request(
          server,
          'POST',
          '/api/statuschange',
          testCase.body,
          'auth-value',
        );
        expect({ name: testCase.name, statusCode: result.statusCode }).toEqual({
          name: testCase.name,
          statusCode: 400,
        });
      }
      expect(
        (
          await request(server, 'POST', '/api/statuschange', {
            projectId: 'PVT_1',
            itemIds: ['PVTI_1'],
          })
        ).statusCode,
      ).toBe(401);
    } finally {
      if (server.listening) await stopWebServer(server);
    }
  });
});
