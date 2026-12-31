import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as http2 from 'node:http2';
import * as https from 'node:https';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import * as tls from 'node:tls';
import { CERTIFICATE_RENEWAL_INTERVAL_MS } from './dockerLegoCertificate';
import { drainWebServer, startWebServer, stopWebServer } from './webServer';

let trustedTestCertificate: Buffer;

const token = 'http2-test-token';
const body = '<!doctype html><title>test console</title>';

const reserveHttpsPort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('HTTPS port probe did not return an address'));
        return;
      }
      probe.close(() => resolve(address.port));
    });
  });

const request = (
  port: number,
  secure: boolean,
  headers: http.OutgoingHttpHeaders = {},
  requestPath = '/',
) =>
  new Promise<{
    status: number;
    body: string;
    headers: http.IncomingHttpHeaders;
    version: string;
  }>((resolve, reject) => {
    const transport = secure ? https : http;
    const options: https.RequestOptions & tls.ConnectionOptions = {
      host: '127.0.0.1',
      port,
      path: requestPath,
      headers,
      ca: trustedTestCertificate,
      servername: 'localhost',
      ALPNProtocols: ['http/1.1'],
    };
    const outgoing = transport.request(options, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () =>
        resolve({
          status: response.statusCode ?? 0,
          body: Buffer.concat(chunks).toString(),
          headers: response.headers,
          version: response.httpVersion,
        }),
      );
    });
    outgoing.on('error', reject);
    outgoing.end();
  });

const requestHttp2 = async (
  port: number,
  requestPath: string,
  headers: http2.OutgoingHttpHeaders = {},
) => {
  const session = http2.connect(`https://127.0.0.1:${port}`, {
    ca: trustedTestCertificate,
    servername: 'localhost',
    ALPNProtocols: ['h2'],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      session.once('connect', () => resolve());
      session.once('error', reject);
    });
    expect(session.alpnProtocol).toBe('h2');
    return await new Promise<{
      status: number;
      body: string;
      headers: http2.IncomingHttpHeaders;
    }>((resolve, reject) => {
      const stream = session.request({ ':path': requestPath, ...headers });
      let responseHeaders: http2.IncomingHttpHeaders = {};
      const chunks: Buffer[] = [];
      stream.on('response', (value) => {
        responseHeaders = value;
      });
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('error', reject);
      stream.on('end', () =>
        resolve({
          status: Number(responseHeaders[':status']),
          body: Buffer.concat(chunks).toString(),
          headers: responseHeaders,
        }),
      );
      stream.end();
    });
  } finally {
    session.destroy();
  }
};

const createSelfSignedCertificate = (
  directory: string,
  name: string,
): { keyPath: string; certificatePath: string; fingerprint256: string } => {
  const keyPath = path.join(directory, `${name}.key`);
  const certificatePath = path.join(directory, `${name}.crt`);
  execFileSync('openssl', [
    'ecparam',
    '-genkey',
    '-name',
    'prime256v1',
    '-out',
    keyPath,
  ]);
  execFileSync('openssl', [
    'req',
    '-new',
    '-x509',
    '-key',
    keyPath,
    '-out',
    certificatePath,
    '-days',
    '1',
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ]);
  const fingerprint256 = new crypto.X509Certificate(
    fs.readFileSync(certificatePath),
  ).fingerprint256;
  return { keyPath, certificatePath, fingerprint256 };
};

const peerFingerprint256 = (
  port: number,
  alpnProtocol: 'h2' | 'http/1.1',
): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = tls.connect(
      {
        host: '127.0.0.1',
        port,
        ca: trustedTestCertificate,
        servername: 'localhost',
        ALPNProtocols: [alpnProtocol],
      },
      () => {
        const fingerprint = socket.getPeerCertificate().fingerprint256;
        socket.destroy();
        resolve(fingerprint);
      },
    );
    socket.once('error', reject);
  });

const postChunked = (
  protocol: 'http/1.1' | 'h2',
  port: number,
  requestPath: string,
  headers: Record<string, string>,
  chunks: Buffer[],
): Promise<{ status: number; body: string }> => {
  if (protocol === 'http/1.1') {
    return new Promise((resolve, reject) => {
      const options: https.RequestOptions & tls.ConnectionOptions = {
        host: '127.0.0.1',
        port,
        path: requestPath,
        method: 'POST',
        ca: trustedTestCertificate,
        servername: 'localhost',
        ALPNProtocols: ['http/1.1'],
        headers,
      };
      const outgoing = https.request(options, (response) => {
        const received: Buffer[] = [];
        response.on('data', (chunk: Buffer) => received.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(received).toString(),
          }),
        );
      });
      outgoing.on('error', reject);
      for (const chunk of chunks) outgoing.write(chunk);
      outgoing.end();
    });
  }
  return (async () => {
    const session = http2.connect(`https://127.0.0.1:${port}`, {
      ca: trustedTestCertificate,
      servername: 'localhost',
      ALPNProtocols: ['h2'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        session.once('connect', () => resolve());
        session.once('error', reject);
      });
      return await new Promise<{ status: number; body: string }>(
        (resolve, reject) => {
          const stream = session.request({
            ':method': 'POST',
            ':path': requestPath,
            ...headers,
          });
          let status = 0;
          const received: Buffer[] = [];
          stream.on('response', (value) => {
            status = Number(value[':status']);
          });
          stream.on('data', (chunk: Buffer) => received.push(chunk));
          stream.on('error', reject);
          stream.on('end', () =>
            resolve({ status, body: Buffer.concat(received).toString() }),
          );
          for (const chunk of chunks) stream.write(chunk);
          stream.end();
        },
      );
    } finally {
      session.destroy();
    }
  })();
};

describe('console HTTPS protocol negotiation', () => {
  let directory: string;
  let httpsPort: number;
  let server: Awaited<ReturnType<typeof startWebServer>>;
  let releaseReads: () => void;
  let readsStarted: number;
  let releaseWrite: () => void;
  let writeStarted: Promise<void>;
  let holdWrite: boolean;

  beforeEach(async () => {
    readsStarted = 0;
    holdWrite = false;
    const readsGate = new Promise<void>((resolve) => {
      releaseReads = resolve;
    });
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let signalWrite: () => void = () => {};
    writeStarted = new Promise<void>((resolve) => {
      signalWrite = resolve;
    });
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-http2-'));
    const certificateDirectory = path.join(directory, 'acme', 'certificates');
    const uiDirectory = path.join(directory, 'ui');
    const dataDirectory = path.join(directory, 'data');
    fs.mkdirSync(path.join(dataDirectory, 'acme', 'prs'), { recursive: true });
    fs.writeFileSync(
      path.join(dataDirectory, 'acme', 'prs', 'list.json'),
      JSON.stringify({
        items: [{ projectItemId: 'item-1', title: 'Initial item' }],
      }),
    );
    fs.mkdirSync(certificateDirectory, { recursive: true });
    fs.mkdirSync(uiDirectory, { recursive: true });
    fs.writeFileSync(path.join(uiDirectory, 'index.html'), body);
    fs.writeFileSync(path.join(uiDirectory, 'tdpm.txt'), 'test dashboard');
    const key = path.join(certificateDirectory, '127.0.0.1.key');
    const certificate = path.join(certificateDirectory, '127.0.0.1.crt');
    execFileSync('openssl', [
      'ecparam',
      '-genkey',
      '-name',
      'prime256v1',
      '-out',
      key,
    ]);
    execFileSync('openssl', [
      'req',
      '-new',
      '-x509',
      '-key',
      key,
      '-out',
      certificate,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ]);
    trustedTestCertificate = fs.readFileSync(certificate);
    httpsPort = await reserveHttpsPort();
    server = await startWebServer({
      accessToken: token,
      uiDistDir: uiDirectory,
      consoleDataOutputDir: dataDirectory,
      inTmuxDataDir: null,
      dashboardDir: uiDirectory,
      resolveGithubToken: () => 'github-token',
      imageFetcher: async (url) => {
        if (url.includes('slow-image')) {
          readsStarted += 1;
          await readsGate;
        }
        return {
          status: 200,
          contentType: 'image/png',
          body: Buffer.alloc(100, 7),
        };
      },
      attachmentMediaFetcher: async () => ({
        status: 206,
        contentType: 'video/webm',
        headers: { 'content-length': '4', 'content-range': 'bytes 0-3/8' },
        body: Readable.from([Buffer.from('test')]),
      }),
      liveSessionRepository: {
        createFromSdpOffer: async () => {
          signalWrite();
          if (holdWrite) await writeGate;
          return {
            type: 'created',
            sdpAnswer: 'ANSWER-SDP',
            sessionId: 'test-session',
          };
        },
      },
      requestBodyMaxBytes: 1024,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory: path.join(directory, 'acme'),
      runLegoCommand: async () => ({ exitCode: 0, output: '' }),
    });
  });

  afterEach(async () => {
    releaseReads();
    releaseWrite();
    await stopWebServer(server);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it.each([
    { offered: ['h2', 'http/1.1'], expected: 'h2' },
    { offered: ['http/1.1'], expected: 'http/1.1' },
  ])(
    'negotiates $expected when the client offers $offered',
    async ({ offered, expected }) => {
      const socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
        const connection = tls.connect(
          {
            host: '127.0.0.1',
            port: httpsPort,
            ca: trustedTestCertificate,
            servername: 'localhost',
            ALPNProtocols: offered,
          },
          () => resolve(connection),
        );
        connection.once('error', reject);
      });
      try {
        expect(socket.alpnProtocol).toBe(expected);
        const response =
          expected === 'h2'
            ? await requestHttp2(httpsPort, '/')
            : await request(httpsPort, true);
        expect(response.status).toBe(200);
        expect(response.body).toBe(body);
      } finally {
        socket.destroy();
      }
    },
  );

  it('logs a client cut mid body over HTTP/2 as a disconnect, not a console error', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const consoleInfoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => {});
    try {
      await new Promise<void>((resolve, reject) => {
        const session = http2.connect(`https://127.0.0.1:${httpsPort}`, {
          ca: trustedTestCertificate,
          servername: 'localhost',
          ALPNProtocols: ['h2'],
        });
        session.on('error', reject);
        session.once('connect', () => {
          const stream = session.request({
            ':method': 'POST',
            ':path': `/api/clientdiagnostics?k=${token}`,
            'content-type': 'application/json',
          });
          stream.on('error', () => undefined);
          stream.write('{"partial"');
          setTimeout(() => {
            session.destroy();
            resolve();
          }, 300);
        });
      });
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(consoleErrorSpy).not.toHaveBeenCalledWith(
        'console request failed',
        expect.anything(),
      );
      expect(consoleInfoSpy).toHaveBeenCalledWith(
        'console request: client disconnected (ERR_STREAM_PREMATURE_CLOSE)',
        expect.stringContaining('/api/clientdiagnostics'),
      );
    } finally {
      consoleErrorSpy.mockRestore();
      consoleInfoSpy.mockRestore();
    }
  });

  it('answers HTTP/1.1 clients with the console page', async () => {
    const response = await request(httpsPort, true);
    expect(response.status).toBe(200);
    expect(response.body).toBe(body);
    expect(response.version).toBe('1.1');
  });

  it.each(['http/1.1', 'h2'] as const)(
    'authorizes cookie, header and query tokens over %s',
    async (protocol) => {
      const cases = [
        {
          path: '/tdpm.txt',
          headers: { cookie: `pv_token=${token}` },
          status: 200,
        },
        {
          path: '/tdpm.txt',
          headers: { 'x-pv-token': token },
          status: 200,
        },
        { path: `/tdpm.txt?k=${token}`, headers: {}, status: 200 },
        { path: '/tdpm.txt', headers: {}, status: 401 },
      ];
      for (const testCase of cases) {
        const response =
          protocol === 'h2'
            ? await requestHttp2(httpsPort, testCase.path, testCase.headers)
            : await request(httpsPort, true, testCase.headers, testCase.path);
        expect(response.status).toBe(testCase.status);
      }
    },
  );

  it.each(['http/1.1', 'h2'] as const)(
    'serves a ranged image over %s',
    async (protocol) => {
      const requestPath = `/api/img?url=${encodeURIComponent('https://github.com/user-attachments/assets/image-1')}&itemUrl=${encodeURIComponent('https://github.com/example-owner/example-repo/issues/1')}`;
      const headers = { 'x-pv-token': token, range: 'bytes=0-9' };
      const response =
        protocol === 'h2'
          ? await requestHttp2(httpsPort, requestPath, headers)
          : await request(httpsPort, true, headers, requestPath);
      expect(response.status).toBe(206);
      expect(response.headers['content-range']).toBe('bytes 0-9/100');
      expect(Buffer.from(response.body)).toEqual(Buffer.alloc(10, 7));
    },
  );

  it.each(['http/1.1', 'h2'] as const)(
    'delivers a list stream chunk before the response ends over %s',
    async (protocol) => {
      const requestPath = '/projects/acme/lists/stream';
      if (protocol === 'h2') {
        const session = http2.connect(`https://127.0.0.1:${httpsPort}`, {
          ca: trustedTestCertificate,
          servername: 'localhost',
          ALPNProtocols: ['h2'],
        });
        try {
          await new Promise<void>((resolve, reject) => {
            session.once('connect', resolve);
            session.once('error', reject);
          });
          expect(session.alpnProtocol).toBe('h2');
          const stream = session.request({
            ':path': requestPath,
            'x-pv-token': token,
          });
          try {
            const firstChunk = await new Promise<Buffer>((resolve, reject) => {
              stream.once('data', resolve);
              stream.once('error', reject);
            });
            expect(firstChunk.length).toBeGreaterThan(0);
            expect(stream.readableEnded).toBe(false);
          } finally {
            stream.destroy();
          }
        } finally {
          session.destroy();
        }
      } else {
        const streamOptions: https.RequestOptions & tls.ConnectionOptions = {
          host: '127.0.0.1',
          port: httpsPort,
          path: requestPath,
          ca: trustedTestCertificate,
          servername: 'localhost',
          ALPNProtocols: ['http/1.1'],
          headers: { 'x-pv-token': token },
        };
        const outgoing = https.get(streamOptions);
        try {
          const response = await new Promise<http.IncomingMessage>(
            (resolve, reject) => {
              outgoing.once('response', resolve);
              outgoing.once('error', reject);
            },
          );
          expect(response.statusCode).toBe(200);
          const firstChunk = await new Promise<Buffer>((resolve, reject) => {
            response.once('data', resolve);
            response.once('error', reject);
          });
          expect(firstChunk.length).toBeGreaterThan(0);
          expect(response.readableEnded).toBe(false);
        } finally {
          outgoing.destroy();
        }
      }
    },
  );

  it('keeps the plain HTTP listener on HTTP/1.1 without h2c upgrade', async () => {
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server is not listening');
    const response = await request(address.port, false, {
      connection: 'Upgrade, HTTP2-Settings',
      upgrade: 'h2c',
      'http2-settings': 'AAMAAABk',
    });
    expect(response.status).toBe(200);
    expect(response.body).toBe(body);
    expect(response.version).toBe('1.1');
    expect(response.headers.upgrade).toBeUndefined();
  });
  it('answers an action while six HTTP/2 reads remain open', async () => {
    const session = http2.connect(`https://127.0.0.1:${httpsPort}`, {
      ca: trustedTestCertificate,
      servername: 'localhost',
      ALPNProtocols: ['h2'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        session.once('connect', resolve);
        session.once('error', reject);
      });
      expect(session.alpnProtocol).toBe('h2');
      const reads = Array.from({ length: 6 }, (_, index) => {
        const readUrl = encodeURIComponent(
          `https://github.com/user-attachments/assets/slow-image-${index}`,
        );
        const itemUrl = encodeURIComponent(
          'https://github.com/example-owner/example-repo/issues/1',
        );
        const stream = session.request({
          ':path': `/api/img?url=${readUrl}&itemUrl=${itemUrl}`,
          'x-pv-token': token,
        });
        stream.on('error', () => {});
        stream.resume();
        stream.end();
        return stream;
      });
      const deadline = Date.now() + 2000;
      while (readsStarted < 6 && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 10));
      expect(readsStarted).toBe(6);
      const started = Date.now();
      const response = await new Promise<number>((resolve, reject) => {
        const stream = session.request({
          ':method': 'POST',
          ':path': '/api/live/sessions',
          'x-pv-token': token,
          'content-type': 'application/sdp',
        });
        const timer = setTimeout(
          () => reject(new Error('action response exceeded 2000 ms')),
          2000,
        );
        stream.on('response', (headers) => {
          clearTimeout(timer);
          resolve(Number(headers[':status']));
        });
        stream.on('error', reject);
        stream.end('test-offer');
      });
      expect(response).toBe(201);
      expect(Date.now() - started).toBeLessThan(2000);
      expect(reads.every((stream) => !stream.closed)).toBe(true);
    } finally {
      releaseReads();
      session.destroy();
    }
  });

  it('drains an accepted HTTP/2 write and closes the session', async () => {
    holdWrite = true;
    const session = http2.connect(`https://127.0.0.1:${httpsPort}`, {
      ca: trustedTestCertificate,
      servername: 'localhost',
      ALPNProtocols: ['h2'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        session.once('connect', resolve);
        session.once('error', reject);
      });
      expect(session.alpnProtocol).toBe('h2');
      const stream = session.request({
        ':method': 'POST',
        ':path': '/api/live/sessions',
        'x-pv-token': token,
        'content-type': 'application/sdp',
      });
      const response = new Promise<number>((resolve, reject) => {
        let status = 0;
        stream.on('response', (headers) => {
          status = Number(headers[':status']);
        });
        stream.on('error', reject);
        stream.on('end', () => resolve(status));
        stream.resume();
      });
      stream.end('test-offer');
      await writeStarted;
      const closed = new Promise<void>((resolve) =>
        session.once('close', resolve),
      );
      const draining = drainWebServer(server, { timeoutMs: 2000 });
      releaseWrite();
      expect(await response).toBe(201);
      await Promise.race([
        draining,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('drain exceeded timeout')), 2200),
        ),
      ]);
      await Promise.race([
        closed,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error('HTTP/2 session stayed open')),
            2200,
          ),
        ),
      ]);
      expect(session.closed || session.destroyed).toBe(true);
    } finally {
      releaseWrite();
      session.destroy();
    }
  });

  it('HTTP/1.1 over HTTPS: stop does not wait for an in-flight live-session create', async () => {
    holdWrite = true;
    const options: https.RequestOptions & tls.ConnectionOptions = {
      host: '127.0.0.1',
      port: httpsPort,
      path: '/api/live/sessions',
      method: 'POST',
      ca: trustedTestCertificate,
      servername: 'localhost',
      ALPNProtocols: ['http/1.1'],
      headers: { 'x-pv-token': token, 'content-type': 'application/sdp' },
    };
    const outgoing = https.request(options);
    const outcome = new Promise<string>((resolve) => {
      outgoing.once('error', () => resolve('error'));
      outgoing.once('close', () => resolve('closed'));
      outgoing.once('response', (response) => {
        response.resume();
        response.once('end', () => resolve('completed'));
        response.once('aborted', () => resolve('closed'));
        response.once('error', () => resolve('error'));
      });
    });
    outgoing.end('test-offer');
    let timer: NodeJS.Timeout | undefined;
    try {
      await writeStarted;
      await Promise.race([
        stopWebServer(server),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('stop exceeded timeout')),
            2200,
          );
        }),
      ]);
      expect(['error', 'closed']).toContain(await outcome);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      releaseWrite();
      outgoing.destroy();
    }
  });

  it('restart on the same port serves a stream and a pressed action over HTTP/2 and HTTP/1.1', async () => {
    await stopWebServer(server);
    server = await startWebServer({
      accessToken: token,
      uiDistDir: path.join(directory, 'ui'),
      consoleDataOutputDir: path.join(directory, 'data'),
      inTmuxDataDir: null,
      dashboardDir: path.join(directory, 'ui'),
      liveSessionRepository: {
        createFromSdpOffer: async () => ({
          type: 'created',
          sdpAnswer: 'ANSWER-SDP',
          sessionId: 'test-session',
        }),
      },
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory: path.join(directory, 'acme'),
      runLegoCommand: async () => ({ exitCode: 0, output: '' }),
    });
    for (const protocol of ['h2', 'http/1.1'] as const) {
      const response = await postChunked(
        protocol,
        httpsPort,
        '/api/live/sessions',
        { 'x-pv-token': token, 'content-type': 'application/sdp' },
        [Buffer.from('test-offer')],
      );
      expect(response.status).toBe(201);
    }
  });

  it('closes an HTTP/1.1 keep-alive connection on stop', async () => {
    const agent = new https.Agent({
      keepAlive: true,
      ca: trustedTestCertificate,
      servername: 'localhost',
      ALPNProtocols: ['http/1.1'],
    });
    try {
      const socket = await new Promise<net.Socket>((resolve, reject) => {
        const outgoing = https.get(
          { host: '127.0.0.1', port: httpsPort, path: '/', agent },
          (response) => {
            const connection = response.socket;
            response.resume();
            response.on('end', () =>
              connection
                ? resolve(connection)
                : reject(new Error('missing socket')),
            );
          },
        );
        outgoing.on('error', reject);
      });
      expect(socket.destroyed).toBe(false);
      const closed = new Promise<void>((resolve) =>
        socket.once('close', () => resolve()),
      );
      await stopWebServer(server);
      await closed;
      expect(socket.destroyed).toBe(true);
    } finally {
      agent.destroy();
    }
  });

  it.each(['http/1.1', 'h2'] as const)(
    'returns JSON for an oversized body over %s',
    async (protocol) => {
      const payload = Buffer.alloc(1025, 0x61);
      const headers = {
        'x-pv-token': token,
        'content-type': 'application/json',
        'content-length': String(payload.length),
      };
      const result =
        protocol === 'h2'
          ? await (async () => {
              const session = http2.connect(`https://127.0.0.1:${httpsPort}`, {
                ca: trustedTestCertificate,
                servername: 'localhost',
                ALPNProtocols: ['h2'],
              });
              try {
                await new Promise<void>((resolve, reject) => {
                  session.once('connect', resolve);
                  session.once('error', reject);
                });
                expect(session.alpnProtocol).toBe('h2');
                return await new Promise<{
                  status: number;
                  body: string;
                  headers: http2.IncomingHttpHeaders;
                }>((resolve, reject) => {
                  const stream = session.request({
                    ':method': 'POST',
                    ':path': '/api/upload',
                    ...headers,
                  });
                  let responseHeaders: http2.IncomingHttpHeaders = {};
                  const chunks: Buffer[] = [];
                  stream.on('response', (value) => {
                    responseHeaders = value;
                  });
                  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
                  stream.on('end', () =>
                    resolve({
                      status: Number(responseHeaders[':status']),
                      body: Buffer.concat(chunks).toString(),
                      headers: responseHeaders,
                    }),
                  );
                  stream.on('error', reject);
                  stream.end(payload);
                });
              } finally {
                session.destroy();
              }
            })()
          : await new Promise<{
              status: number;
              body: string;
              headers: http.IncomingHttpHeaders;
            }>((resolve, reject) => {
              const options: https.RequestOptions & tls.ConnectionOptions = {
                host: '127.0.0.1',
                port: httpsPort,
                path: '/api/upload',
                method: 'POST',
                ca: trustedTestCertificate,
                servername: 'localhost',
                ALPNProtocols: ['http/1.1'],
                headers,
              };
              const outgoing = https.request(options, (response) => {
                const chunks: Buffer[] = [];
                response.on('data', (chunk: Buffer) => chunks.push(chunk));
                response.on('end', () =>
                  resolve({
                    status: response.statusCode ?? 0,
                    body: Buffer.concat(chunks).toString(),
                    headers: response.headers,
                  }),
                );
              });
              outgoing.on('error', reject);
              outgoing.end(payload);
            });
      expect(result.status).toBe(413);
      expect(JSON.parse(result.body)).toEqual({
        error: 'request body is too large',
      });
      expect(result.headers.connection).toBe(
        protocol === 'h2' ? undefined : 'close',
      );
    },
  );

  it('answers a chunked upload over HTTP/2 as it does over HTTP/1.1', async () => {
    const headers = {
      'x-pv-token': token,
      'content-type': 'application/json',
    };
    const chunks = [
      Buffer.from('{"fileName":"note.txt",'),
      Buffer.from('"mimeType":"text/plain",'),
      Buffer.from('"contentBase64":"aGVsbG8="}'),
    ];
    const overHttp1 = await postChunked(
      'http/1.1',
      httpsPort,
      '/api/upload',
      headers,
      chunks,
    );
    expect(overHttp1.status).not.toBe(413);
    const overHttp2 = await postChunked(
      'h2',
      httpsPort,
      '/api/upload',
      headers,
      chunks,
    );
    expect(overHttp2).toEqual(overHttp1);
  });

  it.each(['http/1.1', 'h2'] as const)(
    'presents the renewed certificate on a new connection without restart over %s',
    async (protocol) => {
      jest.useFakeTimers();
      const renewalDirectory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-http2-renew-'),
      );
      const uiDirectory = path.join(renewalDirectory, 'ui');
      const acmeDataDirectory = path.join(renewalDirectory, 'acme');
      const certificateDirectory = path.join(acmeDataDirectory, 'certificates');
      fs.mkdirSync(uiDirectory, { recursive: true });
      fs.mkdirSync(certificateDirectory, { recursive: true });
      fs.writeFileSync(path.join(uiDirectory, 'index.html'), body);
      const initial = createSelfSignedCertificate(renewalDirectory, 'initial');
      const renewed = createSelfSignedCertificate(renewalDirectory, 'renewed');
      const installCertificate = (source: {
        keyPath: string;
        certificatePath: string;
      }): void => {
        fs.copyFileSync(
          source.keyPath,
          path.join(certificateDirectory, '127.0.0.1.key'),
        );
        fs.copyFileSync(
          source.certificatePath,
          path.join(certificateDirectory, '127.0.0.1.crt'),
        );
        trustedTestCertificate = fs.readFileSync(source.certificatePath);
      };
      installCertificate(initial);
      let renewalCommandCount = 0;
      const runLegoCommand = jest.fn(async (args: string[]) => {
        if (args.includes('--renew-days')) {
          renewalCommandCount += 1;
          if (renewalCommandCount > 1) installCertificate(renewed);
        }
        return { exitCode: 0, output: '' };
      });
      const renewalPort = await reserveHttpsPort();
      const renewalServer = await startWebServer({
        accessToken: token,
        uiDistDir: uiDirectory,
        consoleDataOutputDir: null,
        inTmuxDataDir: null,
        dashboardDir: null,
        dashboardDataDir: null,
        dashboardProjectNames: [],
        port: 0,
        httpsPort: renewalPort,
        acmeIpAddress: '127.0.0.1',
        acmeDataDirectory,
        runLegoCommand,
      });
      const alpnProtocol = protocol === 'h2' ? 'h2' : 'http/1.1';
      try {
        expect(await peerFingerprint256(renewalPort, alpnProtocol)).toBe(
          initial.fingerprint256,
        );
        jest.advanceTimersByTime(CERTIFICATE_RENEWAL_INTERVAL_MS);
        await jest.runOnlyPendingTimersAsync();
        expect(renewalCommandCount).toBeGreaterThan(1);
        expect(await peerFingerprint256(renewalPort, alpnProtocol)).toBe(
          renewed.fingerprint256,
        );
        const response =
          protocol === 'h2'
            ? await requestHttp2(renewalPort, '/')
            : await request(renewalPort, true);
        expect(response.status).toBe(200);
        expect(response.body).toBe(body);
      } finally {
        await stopWebServer(renewalServer);
        jest.useRealTimers();
        fs.rmSync(renewalDirectory, { recursive: true, force: true });
      }
    },
  );

  it.each(['http/1.1', 'h2'] as const)(
    'serves a ranged attachment media response over %s',
    async (protocol) => {
      const mediaPath = `/api/media?url=${encodeURIComponent('https://github.com/user-attachments/assets/video-1')}&itemUrl=${encodeURIComponent('https://github.com/example-owner/example-repo/issues/1')}`;
      const headers = { 'x-pv-token': token, range: 'bytes=0-3' };
      const response =
        protocol === 'h2'
          ? await requestHttp2(httpsPort, mediaPath, headers)
          : await request(httpsPort, true, headers, mediaPath);
      expect(response.status).toBe(206);
      expect(response.body).toBe('test');
      expect(response.headers['content-range']).toBe('bytes 0-3/8');
      expect(response.headers['accept-ranges']).toBe('bytes');
    },
  );
});
