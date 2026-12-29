import http from 'node:http';
import { createConsoleStatusChangeNotifier } from '../../repositories/HttpConsoleStatusChangeNotifier';

describe('startSpecificationTask status-change notification', () => {
  it('posts one issue URL with the console token', async () => {
    const requests: Array<{ body: string; token: string | undefined }> = [];
    const server = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        requests.push({ body, token: request.headers['x-pv-token'] });
        response.end();
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server address missing');

    try {
      await createConsoleStatusChangeNotifier({
        inTmuxConsoleBaseUrl: `http://127.0.0.1:${address.port}`,
        consoleAccessToken: 'test-console-token',
      }).notifyStatusChanged('https://github.com/example/repo/issues/1');
      expect(requests).toEqual([
        {
          body: '{"urls":["https://github.com/example/repo/issues/1"]}',
          token: 'test-console-token',
        },
      ]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});
