import * as http2 from 'node:http2';
import * as https from 'node:https';
import { DEFAULT_WEB_PORT } from './webServer';
import {
  BYTES_BEFORE_OPERATIONS,
  createPacingFixture,
  FAST_LINK,
  IMAGE_BODY,
  IMAGE_BYTES,
  imagePath,
  loadWebServer,
  openSession,
  OPERATION_LIMIT_MS,
  removePacingFixture,
  SLOW_LINK,
  startShapedRelay,
  TOKEN,
  timedOperation,
  type PacingFixture,
  type WebServerModule,
} from './largeResponseLinkSimulation';

type Started = {
  webServer: WebServerModule;
  fixture: PacingFixture;
  server: Awaited<ReturnType<WebServerModule['startWebServer']>>;
};

const startPacedServer = async (): Promise<Started> => {
  const webServer = await loadWebServer('paced');
  const fixture = await createPacingFixture();
  const server = await webServer.startWebServer(fixture.serverOptions);
  return { webServer, fixture, server };
};

const stopStarted = async (started: Started): Promise<void> => {
  await started.webServer.stopWebServer(started.server);
  removePacingFixture(started.fixture);
};

const fetchImage = (
  session: http2.ClientHttp2Session,
  range: string | undefined,
): Promise<{
  status: number;
  headers: http2.IncomingHttpHeaders;
  body: Buffer;
}> =>
  new Promise((resolve, reject) => {
    const stream = session.request({
      ':path': imagePath(0),
      'x-pv-token': TOKEN,
      ...(range === undefined ? {} : { range }),
    });
    const chunks: Buffer[] = [];
    let status = 0;
    let headers: http2.IncomingHttpHeaders = {};
    stream.on('response', (received) => {
      headers = received;
      status = Number(received[':status']);
    });
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('error', reject);
    stream.on('end', () =>
      resolve({ status, headers, body: Buffer.concat(chunks) }),
    );
    stream.end();
  });

describe('console large image response bodies under pacing', () => {
  it('keeps the default web port at 9980', () => {
    expect(DEFAULT_WEB_PORT).toBe(9980);
  });

  it('sends the full 400 KB image byte for byte with its headers', async () => {
    const started = await startPacedServer();
    const session = await openSession(
      started.fixture.httpsPort,
      started.fixture.certificate,
    );
    try {
      const response = await fetchImage(session, undefined);
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toBe('image/png');
      expect(response.headers['content-length']).toBe(String(IMAGE_BYTES));
      expect(response.headers.etag).toEqual(expect.any(String));
      expect(response.body.equals(IMAGE_BODY)).toBe(true);
    } finally {
      session.destroy();
      await stopStarted(started);
    }
  });

  test.each([
    {
      name: 'a range larger than the first 64 KB budget',
      range: 'bytes=0-262143',
      status: 206,
      contentRange: 'bytes 0-262143/409600',
      start: 0,
      end: 262143,
    },
    {
      name: 'a range inside the body',
      range: 'bytes=100-199',
      status: 206,
      contentRange: 'bytes 100-199/409600',
      start: 100,
      end: 199,
    },
    {
      name: 'an open-ended range',
      range: 'bytes=400000-',
      status: 206,
      contentRange: 'bytes 400000-409599/409600',
      start: 400000,
      end: 409599,
    },
    {
      name: 'a suffix range',
      range: 'bytes=-1000',
      status: 206,
      contentRange: 'bytes 408600-409599/409600',
      start: 408600,
      end: 409599,
    },
  ])(
    'answers $name with the same bytes and Content-Range as the unpaced server',
    async ({ range, status, contentRange, start, end }) => {
      const started = await startPacedServer();
      const session = await openSession(
        started.fixture.httpsPort,
        started.fixture.certificate,
      );
      try {
        const response = await fetchImage(session, range);
        expect(response.status).toBe(status);
        expect(response.headers['content-range']).toBe(contentRange);
        expect(response.headers['content-length']).toBe(
          String(end - start + 1),
        );
        expect(response.body.equals(IMAGE_BODY.subarray(start, end + 1))).toBe(
          true,
        );
      } finally {
        session.destroy();
        await stopStarted(started);
      }
    },
  );

  it('answers an unsatisfiable range with 416 and the body size', async () => {
    const started = await startPacedServer();
    const session = await openSession(
      started.fixture.httpsPort,
      started.fixture.certificate,
    );
    try {
      const response = await fetchImage(session, 'bytes=409600-');
      expect(response.status).toBe(416);
      expect(response.headers['content-range']).toBe('bytes */409600');
      expect(response.body.length).toBe(0);
    } finally {
      session.destroy();
      await stopStarted(started);
    }
  });

  it('answers the same image over HTTP/1.1 with an unchanged body and headers', async () => {
    const started = await startPacedServer();
    try {
      const response = await new Promise<{
        status: number | undefined;
        contentLength: string | undefined;
        body: Buffer;
      }>((resolve, reject) => {
        const request = https.request(
          {
            host: '127.0.0.1',
            port: started.fixture.httpsPort,
            path: imagePath(0),
            headers: { 'x-pv-token': TOKEN },
            ca: started.fixture.certificate,
            servername: 'localhost',
          },
          (incoming) => {
            const chunks: Buffer[] = [];
            incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
            incoming.on('end', () =>
              resolve({
                status: incoming.statusCode,
                contentLength: incoming.headers['content-length'],
                body: Buffer.concat(chunks),
              }),
            );
          },
        );
        request.on('error', reject);
        request.end();
      });
      expect(response.status).toBe(200);
      expect(response.contentLength).toBe(String(IMAGE_BYTES));
      expect(response.body.equals(IMAGE_BODY)).toBe(true);
    } finally {
      await stopStarted(started);
    }
  });

  it('answers operations within 1000 ms after an image request is cancelled mid-body', async () => {
    const started = await startPacedServer();
    const relay = await startShapedRelay(started.fixture.httpsPort, FAST_LINK);
    const session = await openSession(relay.port, started.fixture.certificate);
    try {
      await new Promise<void>((resolve, reject) => {
        const stream = session.request({
          ':path': imagePath(1),
          'x-pv-token': TOKEN,
        });
        stream.on('error', () => undefined);
        stream.on('data', () => {
          stream.close(http2.constants.NGHTTP2_CANCEL);
          resolve();
        });
        stream.on('error', reject);
        stream.end();
      });
      const latency = await timedOperation(session);
      expect(latency).toBeLessThan(OPERATION_LIMIT_MS);
    } finally {
      session.destroy();
      await relay.close();
      await stopStarted(started);
    }
  });

  it('stops the server within 5 seconds while a client whose connection dropped still has a paced body pending', async () => {
    const started = await startPacedServer();
    const relay = await startShapedRelay(started.fixture.httpsPort, SLOW_LINK);
    const session = await openSession(relay.port, started.fixture.certificate);
    try {
      await new Promise<void>((resolve, reject) => {
        const stream = session.request({
          ':path': imagePath(2),
          'x-pv-token': TOKEN,
        });
        let received = 0;
        stream.on('error', () => undefined);
        stream.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received >= BYTES_BEFORE_OPERATIONS / 8) resolve();
        });
        stream.on('error', reject);
        stream.end();
      });
      session.destroy();
      await relay.close();
      const stopping = Date.now();
      await started.webServer.stopWebServer(started.server);
      expect(Date.now() - stopping).toBeLessThan(5000);
    } finally {
      removePacingFixture(started.fixture);
    }
  }, 60_000);

  it('stops the server within 5 seconds while a paced body is still pending for a connected client', async () => {
    const started = await startPacedServer();
    const relay = await startShapedRelay(started.fixture.httpsPort, SLOW_LINK);
    const session = await openSession(relay.port, started.fixture.certificate);
    try {
      await new Promise<void>((resolve, reject) => {
        const stream = session.request({
          ':path': imagePath(3),
          'x-pv-token': TOKEN,
        });
        let received = 0;
        stream.on('error', () => undefined);
        stream.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received >= BYTES_BEFORE_OPERATIONS / 8) resolve();
        });
        stream.on('error', reject);
        stream.end();
      });
      const stopping = Date.now();
      await started.webServer.stopWebServer(started.server);
      expect(Date.now() - stopping).toBeLessThan(5000);
    } finally {
      session.destroy();
      await relay.close();
      removePacingFixture(started.fixture);
    }
  }, 60_000);
});
