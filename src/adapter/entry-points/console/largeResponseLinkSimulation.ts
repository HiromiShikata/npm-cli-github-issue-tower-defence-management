import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http2 from 'node:http2';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import type { startWebServer } from './webServer';

export type WebServerModule = typeof import('./webServer');
export type WebServerOptions = Parameters<typeof startWebServer>[0];
export type LinkProfile = { roundTripMs: number; bitsPerSecond: number };

export const TOKEN = 'large-response-pacing-token';
export const IMAGE_COUNT = 20;
export const IMAGE_BYTES = 400 * 1024;
export const IMAGE_BODY = Buffer.from(
  Array.from({ length: IMAGE_BYTES }, (_, index) => index % 251),
);
export const OPERATION_COUNT = 10;
export const OPERATION_LIMIT_MS = 1000;
export const OPERATION_INTERVAL_MS = 500;
export const OPERATION_TIMEOUT_MS = 90_000;
export const BYTES_BEFORE_OPERATIONS = 512 * 1024;
export const BROWSER_CONNECTION_WINDOW_BYTES = 16 * 1024 * 1024;
export const SLOW_LINK: LinkProfile = {
  roundTripMs: 260,
  bitsPerSecond: 1_500_000,
};
export const FAST_LINK: LinkProfile = {
  roundTripMs: 5,
  bitsPerSecond: 100_000_000,
};
const RELAY_MAX_QUEUED_BYTES = 64 * 1024;
const UNPACED_PACER_MODULE = {
  endResponseBody: (response: { end(body: Buffer): unknown }, body: Buffer) =>
    response.end(body),
  writeResponseBodyPaced: async (
    response: { write(chunk: Buffer): unknown },
    chunk: Buffer,
  ): Promise<boolean> => {
    response.write(chunk);
    return true;
  },
};

export type PacingFixture = {
  directory: string;
  httpsPort: number;
  certificate: Buffer;
  serverOptions: WebServerOptions;
};

export const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

// Loads webServer in its own module registry. The unpaced variant replaces
// largeResponsePacer with a stub that writes every body at once, which is the
// behaviour before pacing was added.
export const loadWebServer = async (
  pacing: 'paced' | 'unpaced',
): Promise<WebServerModule> => {
  let loaded: WebServerModule | undefined;
  await jest.isolateModulesAsync(async () => {
    // virtual: the pacer module does not exist before pacing is added, and the
    // unpaced stub must still load in that state so the latency assertion runs.
    if (pacing === 'unpaced')
      jest.doMock('./largeResponsePacer', () => UNPACED_PACER_MODULE, {
        virtual: true,
      });
    else jest.dontMock('./largeResponsePacer');
    loaded = await import('./webServer');
  });
  if (loaded === undefined) throw new Error('webServer did not load');
  return loaded;
};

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

const createTrustedCertificate = (certificateDirectory: string): Buffer => {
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
  return fs.readFileSync(certificate);
};

export const createPacingFixture = async (): Promise<PacingFixture> => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-pacing-'));
  const certificateDirectory = path.join(directory, 'acme', 'certificates');
  const uiDirectory = path.join(directory, 'ui');
  const dataDirectory = path.join(directory, 'data');
  fs.mkdirSync(certificateDirectory, { recursive: true });
  fs.mkdirSync(uiDirectory, { recursive: true });
  fs.mkdirSync(path.join(dataDirectory, 'acme', 'prs'), { recursive: true });
  fs.writeFileSync(path.join(uiDirectory, 'index.html'), '<!doctype html>');
  fs.writeFileSync(path.join(uiDirectory, 'tdpm.txt'), 'test dashboard');
  const certificate = createTrustedCertificate(certificateDirectory);
  const httpsPort = await reserveHttpsPort();
  return {
    directory,
    httpsPort,
    certificate,
    serverOptions: {
      accessToken: TOKEN,
      uiDistDir: uiDirectory,
      consoleDataOutputDir: dataDirectory,
      inTmuxDataDir: null,
      dashboardDir: uiDirectory,
      resolveGithubToken: () => 'github-token',
      imageFetcher: async () => ({
        status: 200,
        contentType: 'image/png',
        body: IMAGE_BODY,
      }),
      attachmentMediaFetcher: async () => ({
        status: 206,
        contentType: 'video/webm',
        headers: { 'content-length': '4', 'content-range': 'bytes 0-3/8' },
        body: Readable.from([Buffer.from('test')]),
      }),
      liveSessionRepository: {
        createFromSdpOffer: async () => ({
          type: 'created',
          sdpAnswer: 'ANSWER-SDP',
          sessionId: 'test-session',
        }),
      },
      requestBodyMaxBytes: 1024,
      dashboardDataDir: null,
      dashboardProjectNames: [],
      port: 0,
      httpsPort,
      acmeIpAddress: '127.0.0.1',
      acmeDataDirectory: path.join(directory, 'acme'),
      runLegoCommand: async () => ({ exitCode: 0, output: '' }),
    },
  };
};

export const removePacingFixture = (fixture: PacingFixture): void => {
  fs.rmSync(fixture.directory, { recursive: true, force: true });
};

export const imagePath = (index: number): string => {
  const imageUrl = encodeURIComponent(
    `https://github.com/user-attachments/assets/large-image-${index}`,
  );
  const itemUrl = encodeURIComponent(
    'https://github.com/example-owner/example-repo/issues/1',
  );
  return `/api/img?url=${imageUrl}&itemUrl=${itemUrl}`;
};

// Forwards bytes from source to destination after a one-way delay. With a link
// rate, bytes leave no faster than that rate, and the relay stops reading from
// the source once its own queue is full, so backpressure reaches the server's
// socket the way a real slow link does.
const shapedPipe = (
  source: net.Socket,
  destination: net.Socket,
  link: LinkProfile,
  bytesPerSecond: number | null,
): void => {
  let queuedBytes = 0;
  let transmitFreeAt = 0;
  // Chunks leave in arrival order. One timer per chunk could fire out of order
  // and corrupt the TLS record stream, so a single FIFO queue is drained instead.
  const queue: { chunk: Buffer; deliverAt: number }[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const scheduleDelivery = (): void => {
    const head = queue[0];
    if (head === undefined || timer !== undefined) return;
    timer = setTimeout(deliverDue, Math.max(0, head.deliverAt - Date.now()));
  };
  const deliverDue = (): void => {
    timer = undefined;
    while (queue.length > 0 && queue[0].deliverAt <= Date.now()) {
      const next = queue.shift();
      if (next === undefined) break;
      queuedBytes -= next.chunk.length;
      if (!destination.destroyed) destination.write(next.chunk);
    }
    if (queuedBytes <= RELAY_MAX_QUEUED_BYTES && source.isPaused())
      source.resume();
    scheduleDelivery();
  };
  source.on('data', (chunk: Buffer) => {
    const now = Date.now();
    const transmitEnd =
      bytesPerSecond === null
        ? now
        : Math.max(now, transmitFreeAt) +
          (chunk.length / bytesPerSecond) * 1000;
    transmitFreeAt = transmitEnd;
    queue.push({ chunk, deliverAt: transmitEnd + link.roundTripMs / 2 });
    queuedBytes += chunk.length;
    if (queuedBytes > RELAY_MAX_QUEUED_BYTES) source.pause();
    scheduleDelivery();
  });
};

export type ShapedRelay = { port: number; close: () => Promise<void> };

export const startShapedRelay = (
  targetPort: number,
  link: LinkProfile,
): Promise<ShapedRelay> =>
  new Promise((resolve, reject) => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((client) => {
      const upstream = net.connect(targetPort, '127.0.0.1');
      sockets.add(client);
      sockets.add(upstream);
      const closeBoth = (): void => {
        client.destroy();
        upstream.destroy();
      };
      client.on('error', closeBoth);
      upstream.on('error', closeBoth);
      client.on('close', closeBoth);
      upstream.on('close', closeBoth);
      shapedPipe(client, upstream, link, null);
      shapedPipe(upstream, client, link, link.bitsPerSecond / 8);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('relay port probe did not return an address'));
        return;
      }
      resolve({
        port: address.port,
        close: () =>
          new Promise<void>((resolveClose) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => resolveClose());
          }),
      });
    });
  });

export const openSession = async (
  port: number,
  certificate: Buffer,
): Promise<http2.ClientHttp2Session> => {
  const session = http2.connect(`https://127.0.0.1:${port}`, {
    ca: certificate,
    servername: 'localhost',
    ALPNProtocols: ['h2'],
  });
  await new Promise<void>((resolve, reject) => {
    session.once('connect', () => resolve());
    session.once('error', reject);
  });
  session.setLocalWindowSize(BROWSER_CONNECTION_WINDOW_BYTES);
  return session;
};

// A reply that has not ended within OPERATION_TIMEOUT_MS is recorded as an
// infinite latency, so a stalled reply fails the latency assertion instead of
// the Jest timeout.
export const timedOperation = (
  session: http2.ClientHttp2Session,
): Promise<number> =>
  new Promise((resolve, reject) => {
    const started = Date.now();
    const stream = session.request({
      ':method': 'GET',
      ':path': '/api/connectivity',
      'x-pv-token': TOKEN,
    });
    const timer = setTimeout(
      () => resolve(Number.POSITIVE_INFINITY),
      OPERATION_TIMEOUT_MS,
    );
    stream.on('error', (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
    stream.on('data', () => undefined);
    stream.on('close', () => {
      clearTimeout(timer);
      resolve(Date.now() - started);
    });
    stream.end();
  });

export type ImageLoadResult = {
  latencies: number[];
  imagesReadMs: number;
  bytesReceived: number;
};

// Starts all images at once, then sends operations over the same session while
// the images are still arriving. Returns the operation latencies and the time
// until the last image ends.
export const loadImagesWithOperations = async (
  session: http2.ClientHttp2Session,
  options: {
    operationCount: number;
    operationIntervalMs: number;
    bytesBeforeOperations: number;
    imagesDeadlineMs: number;
  },
): Promise<ImageLoadResult> => {
  let imageBytesReceived = 0;
  let imagesFinished = 0;
  const imageOutcomes: string[] = [];
  const imagesStarted = Date.now();
  for (let index = 0; index < IMAGE_COUNT; index += 1) {
    const stream = session.request({
      ':path': imagePath(index),
      'x-pv-token': TOKEN,
    });
    stream.on('error', (error: Error) => {
      imageOutcomes.push(`error:${error.message}`);
    });
    stream.on('response', (headers) => {
      imageOutcomes.push(`status:${String(headers[':status'])}`);
    });
    stream.on('close', () => {
      imagesFinished += 1;
      imageOutcomes.push(`stream-close:${String(stream.rstCode)}`);
    });
    stream.on('data', (chunk: Buffer) => {
      imageBytesReceived += chunk.length;
    });
    stream.end();
  }
  const bytesDeadline = Date.now() + 20_000;
  while (
    imageBytesReceived < options.bytesBeforeOperations &&
    Date.now() < bytesDeadline
  )
    await sleep(10);
  if (imageBytesReceived < options.bytesBeforeOperations)
    throw new Error(
      `image bytes ${imageBytesReceived}; outcomes ${JSON.stringify(imageOutcomes)}`,
    );
  const operations: Promise<number>[] = [];
  for (let index = 0; index < options.operationCount; index += 1) {
    operations.push(timedOperation(session));
    await sleep(options.operationIntervalMs);
  }
  const latencies = await Promise.all(operations);
  const imagesDeadline = imagesStarted + options.imagesDeadlineMs;
  while (imagesFinished < IMAGE_COUNT && Date.now() < imagesDeadline)
    await sleep(10);
  const imagesReadMs = Date.now() - imagesStarted;
  if (imagesFinished < IMAGE_COUNT)
    throw new Error(
      `images finished ${imagesFinished}; outcomes ${JSON.stringify(imageOutcomes)}`,
    );
  return { latencies, imagesReadMs, bytesReceived: imageBytesReceived };
};

export const median = (values: number[]): number => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
};
