import * as http from 'node:http';

describe('fetch authorization on a cross-origin redirect', () => {
  it('observes the authorization header received by the redirected server', async () => {
    let receivedAuthorization: string | undefined;
    let receivedRange: string | undefined;
    const serverB = http.createServer((request, response) => {
      receivedAuthorization = request.headers.authorization;
      receivedRange = request.headers.range;
      response.writeHead(200);
      response.end('ok');
    });
    await new Promise<void>((resolve) =>
      serverB.listen(0, '127.0.0.1', resolve),
    );

    const serverBAddress = serverB.address();
    if (serverBAddress === null || typeof serverBAddress === 'string') {
      serverB.close();
      throw new Error('server B is not listening');
    }

    const serverA = http.createServer((_request, response) => {
      response.writeHead(302, {
        Location: `http://127.0.0.1:${serverBAddress.port}/redirected`,
      });
      response.end();
    });
    await new Promise<void>((resolve) =>
      serverA.listen(0, '127.0.0.1', resolve),
    );

    const serverAAddress = serverA.address();
    if (serverAAddress === null || typeof serverAAddress === 'string') {
      serverA.close();
      serverB.close();
      throw new Error('server A is not listening');
    }

    try {
      await fetch(`http://127.0.0.1:${serverAAddress.port}/start`, {
        headers: { Authorization: 'token secret', Range: 'bytes=0-1' },
        redirect: 'follow',
      });
      expect(receivedAuthorization).toBeUndefined();
      expect(receivedRange).toBe('bytes=0-1');
    } finally {
      await Promise.all([
        new Promise<void>((resolve) => serverA.close(() => resolve())),
        new Promise<void>((resolve) => serverB.close(() => resolve())),
      ]);
    }
  });
});
