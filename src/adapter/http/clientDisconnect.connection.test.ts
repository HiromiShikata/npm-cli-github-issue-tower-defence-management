import * as http from 'node:http';
import * as http2 from 'node:http2';
import * as net from 'node:net';
import { finished, Readable } from 'node:stream';
import { isClientDisconnect } from './clientDisconnect';
import { readBoundedRequestBody } from './boundedRequestBody';
import { readConsoleWebPushSubscriptionBody } from '../entry-points/console/webPush/consoleWebPushSubscriptionRequest';

type Observed = {
  error: unknown;
  request: { readableEnded: boolean; aborted: boolean };
};

const listen = (server: http.Server | http2.Http2Server): Promise<number> =>
  new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('unexpected server address');
      }
      resolve(address.port);
    });
  });

const waitFor = <T>(promise: Promise<T>, milliseconds: number): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(
        () => reject(new Error('timed out waiting for the request error')),
        milliseconds,
      ),
    ),
  ]);

describe('client disconnect while the request body is being read', () => {
  it('HTTP/2: a body cut mid-stream rejects and is classified as a client disconnect', async () => {
    let clientSession: http2.ClientHttp2Session | undefined;
    const observed = new Promise<Observed>((resolve) => {
      const server = http2.createServer();
      server.on('request', (request, response) => {
        request.once('data', () => clientSession?.destroy());
        readBoundedRequestBody(request)
          .then(() => undefined)
          .catch((error: unknown) => {
            resolve({
              error,
              request: {
                readableEnded: request.readableEnded,
                aborted: request.aborted,
              },
            });
            response.destroy();
            server.close();
          });
      });
      void listen(server).then((port) => {
        const session = http2.connect(`http://127.0.0.1:${port}`);
        clientSession = session;
        session.on('error', () => undefined);
        const stream = session.request({
          ':method': 'POST',
          ':path': '/partial',
        });
        stream.on('error', () => undefined);
        stream.write('{"partial"');
      });
    });

    const result = await waitFor(observed, 5000);

    expect(result.error).toMatchObject({
      code: 'ERR_STREAM_PREMATURE_CLOSE',
    });
    expect({
      ...result.request,
      isDisconnect: isClientDisconnect(result.error, result.request),
    }).toEqual({ readableEnded: false, aborted: true, isDisconnect: true });
  });

  it('HTTP/2: the web push subscription body reader rejects when the body is cut mid-stream', async () => {
    let clientSession: http2.ClientHttp2Session | undefined;
    const observed = new Promise<Observed>((resolve) => {
      const server = http2.createServer();
      server.on('request', (request, response) => {
        request.once('data', () => clientSession?.destroy());
        readConsoleWebPushSubscriptionBody(request)
          .then(() => undefined)
          .catch((error: unknown) => {
            resolve({
              error,
              request: {
                readableEnded: request.readableEnded,
                aborted: request.aborted,
              },
            });
            response.destroy();
            server.close();
          });
      });
      void listen(server).then((port) => {
        const session = http2.connect(`http://127.0.0.1:${port}`);
        clientSession = session;
        session.on('error', () => undefined);
        const stream = session.request({
          ':method': 'POST',
          ':path': '/subscription',
        });
        stream.on('error', () => undefined);
        stream.write('{"endpoint":');
      });
    });

    const result = await waitFor(observed, 5000);

    expect(result.error).toMatchObject({
      code: 'ERR_STREAM_PREMATURE_CLOSE',
    });
    expect({
      ...result.request,
      isDisconnect: isClientDisconnect(result.error, result.request),
    }).toEqual({ readableEnded: false, aborted: true, isDisconnect: true });
  });

  it('HTTP/1.1: a body cut mid-stream rejects and is classified as a client disconnect', async () => {
    const observed = new Promise<Observed>((resolve) => {
      const server = http.createServer();
      server.on('request', (request, response) => {
        readBoundedRequestBody(request)
          .then(() => undefined)
          .catch((error: unknown) => {
            resolve({
              error,
              request: {
                readableEnded: request.readableEnded,
                aborted: request.aborted,
              },
            });
            response.destroy();
            server.close();
          });
      });
      void listen(server).then((port) => {
        const socket = net.createConnection(port, '127.0.0.1', () => {
          socket.write(
            [
              'POST /partial HTTP/1.1',
              'Host: 127.0.0.1',
              'Content-Length: 1000',
              '',
              '{"partial"',
            ].join('\r\n'),
          );
          setTimeout(() => socket.destroy(), 150);
        });
        socket.on('error', () => undefined);
      });
    });

    const result = await waitFor(observed, 5000);

    expect(isClientDisconnect(result.error, result.request)).toBe(true);
  });

  it('a server-side ERR_STREAM_PREMATURE_CLOSE after the whole body was read is not a client disconnect', async () => {
    const observed = new Promise<Observed>((resolve) => {
      const server = http2.createServer();
      server.on('request', (request, response) => {
        readBoundedRequestBody(request)
          .then(() => {
            const serverSide = new Readable({ read: () => undefined });
            finished(serverSide, (error) => {
              resolve({
                error,
                request: {
                  readableEnded: request.readableEnded,
                  aborted: request.aborted,
                },
              });
              response.destroy();
              server.close();
            });
            serverSide.destroy();
          })
          .catch(() => undefined);
      });
      void listen(server).then((port) => {
        const session = http2.connect(`http://127.0.0.1:${port}`);
        session.on('error', () => undefined);
        const stream = session.request({
          ':method': 'POST',
          ':path': '/complete',
        });
        stream.on('error', () => undefined);
        stream.end('{"complete":true}');
        stream.on('close', () => session.destroy());
      });
    });

    const result = await waitFor(observed, 5000);

    expect(result.error).toMatchObject({
      code: 'ERR_STREAM_PREMATURE_CLOSE',
    });
    expect(result.request.readableEnded).toBe(true);
    expect(isClientDisconnect(result.error, result.request)).toBe(false);
  });
});
