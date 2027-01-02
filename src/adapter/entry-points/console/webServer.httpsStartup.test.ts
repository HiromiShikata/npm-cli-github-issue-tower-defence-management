import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as tls from 'tls';

import { CERTIFICATE_RENEWAL_INTERVAL_MS } from './dockerLegoCertificate';
import { startWebServer, stopWebServer } from './webServer';

type Certificate = { key: string; certificate: string };
type LegoResult = { exitCode: number; output: string };
const STARTUP_RESOLUTION_TIMEOUT_MS = 30_000;
const openSockets = new Set<tls.TLSSocket>();

jest.setTimeout(STARTUP_RESOLUTION_TIMEOUT_MS);

afterEach(() => {
  for (const socket of openSockets) socket.destroy();
  openSockets.clear();
});

const isListenCallback = (value: unknown): value is () => void =>
  typeof value === 'function';

const listenCallbackOf = (value: unknown): (() => void) | undefined =>
  isListenCallback(value) ? value : undefined;

const reservePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('port probe did not return an address'));
        return;
      }
      server.close((error) =>
        error === undefined ? resolve(address.port) : reject(error),
      );
    });
  });

const createCertificate = (
  directory: string,
  name: string,
  days = 365,
): Certificate => {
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
    String(days),
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ]);
  return {
    key: fs.readFileSync(keyPath, 'utf8'),
    certificate: fs.readFileSync(certificatePath, 'utf8'),
  };
};

const createExpiredCertificate = (directory: string): Certificate => {
  const keyPath = path.join(directory, 'expired.key');
  const requestPath = path.join(directory, 'expired.csr');
  const certificatePath = path.join(directory, 'expired.crt');
  const databasePath = path.join(directory, 'expired.db');
  const serialPath = path.join(directory, 'expired.serial');
  const configPath = path.join(directory, 'expired-openssl.cnf');
  fs.writeFileSync(databasePath, '');
  fs.writeFileSync(serialPath, '01\n');
  fs.writeFileSync(
    configPath,
    `[ ca ]\ndefault_ca = ca_default\n[ ca_default ]\ndatabase = ${databasePath}\nnew_certs_dir = ${directory}\nserial = ${serialPath}\ncertificate = ${certificatePath}\nprivate_key = ${keyPath}\ndefault_md = sha256\ndefault_days = 1\npolicy = policy\nx509_extensions = ext\n[ policy ]\ncommonName = supplied\n[ ext ]\nsubjectAltName = DNS:localhost, IP:127.0.0.1\n`,
  );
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
    '-key',
    keyPath,
    '-subj',
    '/CN=127.0.0.1',
    '-out',
    requestPath,
  ]);
  execFileSync('openssl', [
    'ca',
    '-batch',
    '-selfsign',
    '-config',
    configPath,
    '-keyfile',
    keyPath,
    '-in',
    requestPath,
    '-startdate',
    '20200101000000Z',
    '-enddate',
    '20200102000000Z',
    '-out',
    certificatePath,
  ]);
  return {
    key: fs.readFileSync(keyPath, 'utf8'),
    certificate: fs.readFileSync(certificatePath, 'utf8'),
  };
};

const writeCertificateFiles = (
  directory: string,
  certificate: Certificate,
): void => {
  const certificateDirectory = path.join(directory, 'certificates');
  fs.mkdirSync(certificateDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(certificateDirectory, '127.0.0.1.crt'),
    certificate.certificate,
  );
  fs.writeFileSync(
    path.join(certificateDirectory, '127.0.0.1.key'),
    certificate.key,
  );
};

const certificateFingerprint = (certificate: Certificate): string =>
  new crypto.X509Certificate(certificate.certificate).fingerprint256;

const requestHttp = (port: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const request = http.get(
      { host: '127.0.0.1', port, path: '/' },
      (response) => {
        response.resume();
        response.once('end', resolve);
      },
    );
    request.once('error', reject);
  });

const connectHttps = (
  port: number,
  certificate: Certificate,
): Promise<tls.TLSSocket> =>
  new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: '127.0.0.1',
      port,
      servername: 'localhost',
      ca: certificate.certificate,
    });
    openSockets.add(socket);
    socket.once('close', () => openSockets.delete(socket));
    socket.once('secureConnect', () => resolve(socket));
    socket.once('error', (error) => {
      socket.destroy();
      reject(error);
    });
  });

const expectHttpsToFail = async (
  port: number,
  certificate: Certificate,
): Promise<void> => {
  await expect(connectHttps(port, certificate)).rejects.toThrow();
};

const expectHttpToFail = async (port: number): Promise<void> => {
  await expect(requestHttp(port)).rejects.toThrow();
};

const waitForConsoleError = async (
  errorSpy: jest.SpyInstance,
): Promise<void> => {
  const deadline = Date.now() + STARTUP_RESOLUTION_TIMEOUT_MS;
  while (errorSpy.mock.calls.length === 0 && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  expect(errorSpy).toHaveBeenCalled();
};

const createDeferredLego = (
  directory: string,
  certificate: Certificate,
  exitCode = 0,
) => {
  let resolveCommand: (() => void) | undefined;
  const commandFinished = new Promise<void>((resolve) => {
    resolveCommand = resolve;
  });
  const runLegoCommand = jest.fn(async (): Promise<LegoResult> => {
    await commandFinished;
    if (exitCode === 0) writeCertificateFiles(directory, certificate);
    return { exitCode, output: '' };
  });
  return { runLegoCommand, finish: () => resolveCommand?.() };
};

const startOptions = (
  acmeDataDirectory: string,
  port: number,
  httpsPort: number,
  runLegoCommand: (args: string[]) => Promise<LegoResult>,
) => ({
  accessToken: 'https-startup-test-token',
  uiDistDir: path.join(acmeDataDirectory, 'ui-dist'),
  consoleDataOutputDir: null,
  inTmuxDataDir: null,
  dashboardDir: null,
  dashboardDataDir: null,
  dashboardProjectNames: [],
  port,
  httpsPort,
  acmeIpAddress: '127.0.0.1',
  acmeDataDirectory,
  runLegoCommand,
});

describe('webServer HTTPS startup certificate renewal', () => {
  it('opens HTTP and HTTPS together while renewal is still running', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-startup-'),
    );
    const initialCertificate = createCertificate(tmpDir, 'initial');
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory, initialCertificate);
    const lego = createDeferredLego(acmeDataDirectory, initialCertificate);
    const port = await reservePort();
    const httpsPort = await reservePort();
    const serverPromise = startWebServer(
      startOptions(acmeDataDirectory, port, httpsPort, lego.runLegoCommand),
    );
    let server: http.Server | undefined;
    try {
      await requestHttp(port);
      const socket = await connectHttps(httpsPort, initialCertificate);
      expect(socket.getPeerCertificate().fingerprint256).toBe(
        certificateFingerprint(initialCertificate),
      );
      socket.destroy();
      server = await Promise.race([
        serverPromise,
        new Promise<http.Server>((_, reject) =>
          setTimeout(
            () => reject(new Error('startup did not resolve')),
            STARTUP_RESOLUTION_TIMEOUT_MS,
          ),
        ),
      ]);
    } finally {
      lego.finish();
      server ??= await serverPromise.catch(() => undefined);
      if (server !== undefined) await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not leave HTTPS listening when stop overlaps the new HTTPS listen', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-stop-listen-'),
    );
    const obtainedCertificate = createCertificate(tmpDir, 'obtained');
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    const port = await reservePort();
    const httpsPort = await reservePort();
    let deferredHttpsListenCallback: (() => void) | undefined;
    let httpServer: http.Server | undefined;
    let stopPromise: Promise<void> | undefined;
    let resolveHttpsListenInterception: (() => void) | undefined;
    const httpsListenInterception = new Promise<void>((resolve) => {
      resolveHttpsListenInterception = resolve;
    });
    const originalListen: net.Server['listen'] = Reflect.get(
      net.Server.prototype,
      'listen',
    );
    const captureHttpServer = (server: http.Server): void => {
      httpServer = server;
    };
    const listenSpy = jest
      .spyOn(net.Server.prototype, 'listen')
      .mockImplementation(function (
        this: http.Server,
        ...args: Parameters<net.Server['listen']>
      ) {
        const listenCallback = listenCallbackOf(args.at(-1));
        if (this instanceof http.Server && !(this instanceof tls.Server)) {
          captureHttpServer(this);
        }
        if (this instanceof tls.Server && listenCallback !== undefined) {
          const deferredListenCallback = listenCallback;
          deferredHttpsListenCallback = deferredListenCallback;
          args[args.length - 1] = () => undefined;
          const result = originalListen.apply(this, args);
          resolveHttpsListenInterception?.();
          if (httpServer === undefined) {
            throw new Error('HTTP server was not intercepted before HTTPS');
          }
          stopPromise = stopWebServer(httpServer);
          return result;
        }
        return originalListen.apply(this, args);
      });
    const runLegoCommand = jest.fn(async (): Promise<LegoResult> => {
      writeCertificateFiles(acmeDataDirectory, obtainedCertificate);
      return { exitCode: 0, output: '' };
    });
    const serverPromise = startWebServer(
      startOptions(acmeDataDirectory, port, httpsPort, runLegoCommand),
    );
    try {
      await httpsListenInterception;
      expect(deferredHttpsListenCallback).toBeDefined();
      expect(stopPromise).toBeDefined();
      deferredHttpsListenCallback?.();
      await serverPromise;
      await stopPromise;
      await expectHttpsToFail(httpsPort, obtainedCertificate);
    } finally {
      deferredHttpsListenCallback?.();
      await serverPromise.catch(() => undefined);
      listenSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('logs a broken successful renewal and keeps HTTPS stopped without throwing', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-broken-obtain-'),
    );
    const certificate = createCertificate(tmpDir, 'certificate');
    const mismatchedKey = createCertificate(tmpDir, 'mismatched-key');
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    const runLegoCommand = jest.fn(
      async (args: string[]): Promise<LegoResult> => {
        if (!args.includes('chown')) {
          writeCertificateFiles(acmeDataDirectory, {
            certificate: certificate.certificate,
            key: mismatchedKey.key,
          });
        }
        return { exitCode: 0, output: '' };
      },
    );
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const port = await reservePort();
    const httpsPort = await reservePort();
    let server: http.Server | undefined;
    try {
      server = await startWebServer(
        startOptions(acmeDataDirectory, port, httpsPort, runLegoCommand),
      );
      await Promise.all(
        runLegoCommand.mock.results.map(({ value }) =>
          Promise.resolve(value).then(() => undefined),
        ),
      );
      await waitForConsoleError(errorSpy);
      await expectHttpsToFail(httpsPort, certificate);
    } finally {
      if (server !== undefined) await stopWebServer(server);
      errorSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('logs a broken renewal and keeps the existing HTTPS certificate serving', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-broken-renewal-'),
    );
    const certificate = createCertificate(tmpDir, 'certificate');
    const mismatchedKey = createCertificate(tmpDir, 'mismatched-key');
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory, certificate);
    const runLegoCommand = jest.fn(
      async (args: string[]): Promise<LegoResult> => {
        if (!args.includes('chown')) {
          writeCertificateFiles(acmeDataDirectory, {
            certificate: certificate.certificate,
            key: mismatchedKey.key,
          });
        }
        return { exitCode: 0, output: '' };
      },
    );
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const port = await reservePort();
    const httpsPort = await reservePort();
    let server: http.Server | undefined;
    try {
      server = await startWebServer(
        startOptions(acmeDataDirectory, port, httpsPort, runLegoCommand),
      );
      await Promise.all(
        runLegoCommand.mock.results.map(({ value }) =>
          Promise.resolve(value).then(() => undefined),
        ),
      );
      await waitForConsoleError(errorSpy);
      const socket = await connectHttps(httpsPort, certificate);
      expect(socket.getPeerCertificate().fingerprint256).toBe(
        certificateFingerprint(certificate),
      );
      socket.destroy();
    } finally {
      if (server !== undefined) await stopWebServer(server);
      errorSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('switches to a successful renewal without stopping HTTPS', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-renew-success-'),
    );
    const initialCertificate = createCertificate(tmpDir, 'initial');
    const renewedCertificate = createCertificate(tmpDir, 'renewed');
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory, initialCertificate);
    const lego = createDeferredLego(acmeDataDirectory, renewedCertificate);
    const port = await reservePort();
    const httpsPort = await reservePort();
    const serverPromise = startWebServer(
      startOptions(acmeDataDirectory, port, httpsPort, lego.runLegoCommand),
    );
    let server: http.Server | undefined;
    try {
      await requestHttp(port);
      const oldSocket = await connectHttps(httpsPort, initialCertificate);
      expect(oldSocket.getPeerCertificate().fingerprint256).toBe(
        certificateFingerprint(initialCertificate),
      );
      oldSocket.destroy();
      lego.finish();
      server = await Promise.race([
        serverPromise,
        new Promise<http.Server>((_, reject) =>
          setTimeout(
            () => reject(new Error('startup did not resolve')),
            STARTUP_RESOLUTION_TIMEOUT_MS,
          ),
        ),
      ]);
      const newSocket = await connectHttps(httpsPort, renewedCertificate);
      expect(newSocket.getPeerCertificate().fingerprint256).toBe(
        certificateFingerprint(renewedCertificate),
      );
      newSocket.destroy();
    } finally {
      lego.finish();
      server ??= await serverPromise.catch(() => undefined);
      if (server !== undefined) await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps the existing certificate after renewal fails', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-renew-failure-'),
    );
    const initialCertificate = createCertificate(tmpDir, 'initial');
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory, initialCertificate);
    const lego = createDeferredLego(acmeDataDirectory, initialCertificate, 1);
    const port = await reservePort();
    const httpsPort = await reservePort();
    const serverPromise = startWebServer(
      startOptions(acmeDataDirectory, port, httpsPort, lego.runLegoCommand),
    );
    let server: http.Server | undefined;
    try {
      await requestHttp(port);
      const socket = await connectHttps(httpsPort, initialCertificate);
      expect(socket.getPeerCertificate().fingerprint256).toBe(
        certificateFingerprint(initialCertificate),
      );
      socket.destroy();
      lego.finish();
      server = await serverPromise;
      const retainedSocket = await connectHttps(httpsPort, initialCertificate);
      expect(retainedSocket.getPeerCertificate().fingerprint256).toBe(
        certificateFingerprint(initialCertificate),
      );
      retainedSocket.destroy();
    } finally {
      lego.finish();
      server ??= await serverPromise.catch(() => undefined);
      if (server !== undefined) await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.each(['missing', 'expired', 'mismatched', 'corrupt'])(
    'obtains a certificate before opening HTTPS for %s certificate files',
    async (variant) => {
      const tmpDir = fs.mkdtempSync(
        path.join(os.tmpdir(), `console-https-${variant}-`),
      );
      const obtainedCertificate = createCertificate(tmpDir, 'obtained');
      const acmeDataDirectory = path.join(tmpDir, 'acme');
      if (variant === 'expired') {
        const expired = createExpiredCertificate(tmpDir);
        writeCertificateFiles(acmeDataDirectory, expired);
      } else if (variant === 'mismatched') {
        const certificate = createCertificate(tmpDir, 'mismatched-cert');
        const key = createCertificate(tmpDir, 'mismatched-key');
        writeCertificateFiles(acmeDataDirectory, {
          certificate: certificate.certificate,
          key: key.key,
        });
      } else if (variant === 'corrupt') {
        writeCertificateFiles(acmeDataDirectory, {
          certificate: 'not a certificate',
          key: obtainedCertificate.key,
        });
      }
      const lego = createDeferredLego(acmeDataDirectory, obtainedCertificate);
      const port = await reservePort();
      const httpsPort = await reservePort();
      const serverPromise = startWebServer(
        startOptions(acmeDataDirectory, port, httpsPort, lego.runLegoCommand),
      );
      let server: http.Server | undefined;
      try {
        await requestHttp(port);
        await expectHttpsToFail(httpsPort, obtainedCertificate);
        lego.finish();
        server = await serverPromise;
        const socket = await connectHttps(httpsPort, obtainedCertificate);
        expect(socket.getPeerCertificate().fingerprint256).toBe(
          certificateFingerprint(obtainedCertificate),
        );
        socket.destroy();
      } finally {
        lego.finish();
        server ??= await serverPromise.catch(() => undefined);
        if (server !== undefined) await stopWebServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );

  it('stops HTTP and HTTPS during an in-flight startup renewal', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-stop-'),
    );
    const certificate = createCertificate(tmpDir, 'initial');
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory, certificate);
    const lego = createDeferredLego(acmeDataDirectory, certificate);
    const port = await reservePort();
    const httpsPort = await reservePort();
    const serverPromise = startWebServer(
      startOptions(acmeDataDirectory, port, httpsPort, lego.runLegoCommand),
    );
    let server: http.Server | undefined;
    try {
      await requestHttp(port);
      server = await Promise.race([
        serverPromise,
        new Promise<http.Server>((_, reject) =>
          setTimeout(
            () => reject(new Error('startup did not resolve')),
            STARTUP_RESOLUTION_TIMEOUT_MS,
          ),
        ),
      ]);
      const stopPromise = stopWebServer(server);
      await expectHttpToFail(port);
      await expectHttpsToFail(httpsPort, certificate);
      await stopPromise;
      lego.finish();
      await new Promise((resolve) => setImmediate(resolve));
      await expectHttpsToFail(httpsPort, certificate);
    } finally {
      lego.finish();
      server ??= await serverPromise.catch(() => undefined);
      if (server !== undefined)
        await stopWebServer(server).catch(() => undefined);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not create a second HTTPS listener when startup and periodic renewal overlap', async () => {
    jest.useFakeTimers();
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-overlap-'),
    );
    const initialCertificate = createCertificate(tmpDir, 'initial');
    const renewedCertificate = createCertificate(tmpDir, 'renewed');
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory, initialCertificate);
    let resolveStartupRenewal: (() => void) | undefined;
    const startupRenewal = new Promise<void>((resolve) => {
      resolveStartupRenewal = resolve;
    });
    let resolveSecondAcquisition: (() => void) | undefined;
    const secondAcquisitionFinished = new Promise<void>((resolve) => {
      resolveSecondAcquisition = resolve;
    });
    let acquisitionCallCount = 0;
    const runLegoCommand = jest.fn(
      async (args: string[]): Promise<LegoResult> => {
        if (args.includes('chown')) return { exitCode: 0, output: '' };
        acquisitionCallCount += 1;
        if (acquisitionCallCount === 1) {
          await startupRenewal;
        }
        writeCertificateFiles(acmeDataDirectory, renewedCertificate);
        if (acquisitionCallCount === 2) resolveSecondAcquisition?.();
        return { exitCode: 0, output: '' };
      },
    );
    const port = await reservePort();
    const httpsPort = await reservePort();
    const originalListen: net.Server['listen'] = Reflect.get(
      net.Server.prototype,
      'listen',
    );
    const httpsListenCalls: tls.Server[] = [];
    const listenSpy = jest
      .spyOn(net.Server.prototype, 'listen')
      .mockImplementation(function (
        this: net.Server,
        ...args: Parameters<net.Server['listen']>
      ) {
        if (this instanceof tls.Server) httpsListenCalls.push(this);
        return originalListen.apply(this, args);
      });
    const serverPromise = startWebServer(
      startOptions(acmeDataDirectory, port, httpsPort, runLegoCommand),
    );
    let server: http.Server | undefined;
    try {
      await requestHttp(port);
      const initialSocket = await connectHttps(httpsPort, initialCertificate);
      expect(initialSocket.getPeerCertificate().fingerprint256).toBe(
        certificateFingerprint(initialCertificate),
      );
      initialSocket.destroy();
      await jest.advanceTimersByTimeAsync(CERTIFICATE_RENEWAL_INTERVAL_MS);
      expect(acquisitionCallCount).toBe(2);
      await secondAcquisitionFinished;
      const socket = await connectHttps(httpsPort, renewedCertificate);
      expect(socket.getPeerCertificate().fingerprint256).toBe(
        certificateFingerprint(renewedCertificate),
      );
      socket.destroy();
      expect(httpsListenCalls).toHaveLength(1);
    } finally {
      resolveStartupRenewal?.();
      await Promise.all(
        runLegoCommand.mock.results.map(({ value }) =>
          Promise.resolve(value).then(() => undefined),
        ),
      );
      server ??= await serverPromise.catch(() => undefined);
      if (server !== undefined) {
        await stopWebServer(server);
        await expectHttpToFail(port);
        await expectHttpsToFail(httpsPort, renewedCertificate);
      }
      listenSpy.mockRestore();
      jest.useRealTimers();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps the HTTPS listener after overlapping renewals start it', async () => {
    jest.useFakeTimers();
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-overlap-startup-'),
    );
    const firstRenewedCertificate = createCertificate(tmpDir, 'first-renewed');
    const finalRenewedCertificate = createCertificate(tmpDir, 'final-renewed');
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    let acquisitionCallCount = 0;
    const pendingAcquisitions: Array<() => void> = [];
    const acquisitionStarted: Array<Promise<void>> = [];
    const acquisitionStartResolvers: Array<() => void> = [];
    const runLegoCommand = jest.fn(
      async (args: string[]): Promise<LegoResult> => {
        if (args.includes('chown')) return { exitCode: 0, output: '' };
        acquisitionCallCount += 1;
        const acquisitionNumber = acquisitionCallCount;
        acquisitionStartResolvers[acquisitionNumber - 1]?.();
        if (acquisitionNumber === 1) return { exitCode: 1, output: '' };
        await new Promise<void>((resolve) => {
          pendingAcquisitions[acquisitionNumber - 2] = resolve;
        });
        writeCertificateFiles(
          acmeDataDirectory,
          acquisitionNumber === 4
            ? finalRenewedCertificate
            : firstRenewedCertificate,
        );
        return { exitCode: 0, output: '' };
      },
    );
    for (
      let acquisitionNumber = 1;
      acquisitionNumber <= 4;
      acquisitionNumber += 1
    ) {
      acquisitionStarted.push(
        new Promise<void>((resolve) => {
          acquisitionStartResolvers[acquisitionNumber - 1] = resolve;
        }),
      );
    }
    const port = await reservePort();
    const httpsPort = await reservePort();
    const serverPromise = startWebServer(
      startOptions(acmeDataDirectory, port, httpsPort, runLegoCommand),
    );
    let server: http.Server | undefined;
    try {
      server = await serverPromise;
      await expectHttpsToFail(httpsPort, firstRenewedCertificate);

      await jest.advanceTimersByTimeAsync(CERTIFICATE_RENEWAL_INTERVAL_MS);
      await acquisitionStarted[1];
      await jest.advanceTimersByTimeAsync(CERTIFICATE_RENEWAL_INTERVAL_MS);
      expect(acquisitionCallCount).toBe(3);
      await acquisitionStarted[2];

      pendingAcquisitions[1]?.();
      await acquisitionStarted[2];
      const firstListenerSocket = await connectHttps(
        httpsPort,
        firstRenewedCertificate,
      );
      expect(firstListenerSocket.getPeerCertificate().fingerprint256).toBe(
        certificateFingerprint(firstRenewedCertificate),
      );
      firstListenerSocket.destroy();

      pendingAcquisitions[0]?.();
      await Promise.all(
        runLegoCommand.mock.results.map(({ value }) =>
          Promise.resolve(value).then(() => undefined),
        ),
      );
      const retainedListenerSocket = await connectHttps(
        httpsPort,
        firstRenewedCertificate,
      );
      expect(retainedListenerSocket.getPeerCertificate().fingerprint256).toBe(
        certificateFingerprint(firstRenewedCertificate),
      );
      retainedListenerSocket.destroy();

      await jest.advanceTimersByTimeAsync(CERTIFICATE_RENEWAL_INTERVAL_MS);
      await acquisitionStarted[3];
      pendingAcquisitions[2]?.();
      await Promise.all(
        runLegoCommand.mock.results.map(({ value }) =>
          Promise.resolve(value).then(() => undefined),
        ),
      );
      const finalListenerSocket = await connectHttps(
        httpsPort,
        finalRenewedCertificate,
      );
      expect(finalListenerSocket.getPeerCertificate().fingerprint256).toBe(
        certificateFingerprint(finalRenewedCertificate),
      );
      finalListenerSocket.destroy();
    } finally {
      for (const resolveAcquisition of pendingAcquisitions)
        resolveAcquisition();
      await Promise.all(
        runLegoCommand.mock.results.map(({ value }) =>
          Promise.resolve(value).catch(() => undefined),
        ),
      );
      server ??= await serverPromise.catch(() => undefined);
      if (server !== undefined) {
        await stopWebServer(server).catch(() => undefined);
        await expectHttpsToFail(httpsPort, finalRenewedCertificate).catch(
          () => undefined,
        );
      }
      jest.useRealTimers();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps HTTP available when the startup HTTPS listen fails', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-listen-failure-'),
    );
    const certificate = createCertificate(tmpDir, 'initial');
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory, certificate);
    const lego = createDeferredLego(acmeDataDirectory, certificate);
    const port = await reservePort();
    const httpsPort = await reservePort();
    const blocker = net.createServer();
    let server: http.Server | undefined;
    await new Promise<void>((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(httpsPort, '127.0.0.1', () => resolve());
    });
    try {
      server = await startWebServer(
        startOptions(acmeDataDirectory, port, httpsPort, lego.runLegoCommand),
      );
      await requestHttp(port);
    } finally {
      lego.finish();
      if (server !== undefined) await stopWebServer(server);
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('resolves startup when HTTPS listen fails after obtaining a missing certificate', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-obtain-listen-failure-'),
    );
    const obtainedCertificate = createCertificate(tmpDir, 'obtained');
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    const runLegoCommand = jest.fn(async (): Promise<LegoResult> => {
      writeCertificateFiles(acmeDataDirectory, obtainedCertificate);
      return { exitCode: 0, output: '' };
    });
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const unhandledRejections: unknown[] = [];
    const unhandledRejectionListener = (reason: unknown): void => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', unhandledRejectionListener);
    const port = await reservePort();
    const httpsPort = await reservePort();
    const blocker = net.createServer();
    let server: http.Server | undefined;
    await new Promise<void>((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(httpsPort, '127.0.0.1', () => resolve());
    });
    try {
      server = await startWebServer(
        startOptions(acmeDataDirectory, port, httpsPort, runLegoCommand),
      );
      await requestHttp(port);
      await Promise.all(
        runLegoCommand.mock.results.map(({ value }) =>
          Promise.resolve(value).then(() => undefined),
        ),
      );
      await waitForConsoleError(errorSpy);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(unhandledRejections).toHaveLength(0);
    } finally {
      if (server !== undefined) await stopWebServer(server);
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
      process.removeListener('unhandledRejection', unhandledRejectionListener);
      errorSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not open HTTPS when renewal finishes after stop', async () => {
    jest.useFakeTimers();
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-stopped-renewal-'),
    );
    const renewedCertificate = createCertificate(tmpDir, 'renewed');
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    let resolveRenewal: (() => void) | undefined;
    let acquisitionCallCount = 0;
    const runLegoCommand = jest.fn(
      async (args: string[]): Promise<LegoResult> => {
        if (args.includes('chown')) return { exitCode: 1, output: '' };
        acquisitionCallCount += 1;
        if (acquisitionCallCount === 1) return { exitCode: 1, output: '' };
        await new Promise<void>((resolve) => {
          resolveRenewal = resolve;
        });
        writeCertificateFiles(acmeDataDirectory, renewedCertificate);
        return { exitCode: 0, output: '' };
      },
    );
    const port = await reservePort();
    const httpsPort = await reservePort();
    let server: http.Server | undefined;
    try {
      server = await startWebServer(
        startOptions(acmeDataDirectory, port, httpsPort, runLegoCommand),
      );
      await expectHttpsToFail(httpsPort, renewedCertificate);
      jest.advanceTimersByTime(CERTIFICATE_RENEWAL_INTERVAL_MS);
      await Promise.resolve();
      await Promise.resolve();
      jest.useRealTimers();
      const stopPromise = stopWebServer(server);
      await stopPromise;
      resolveRenewal?.();
      await Promise.resolve();
      await Promise.resolve();
      await new Promise<void>((resolve, reject) => {
        const socket = net.connect({ host: '127.0.0.1', port: httpsPort });
        socket.once('connect', () => {
          socket.destroy();
          reject(new Error('HTTPS port accepted a connection after stop'));
        });
        socket.once('error', () => resolve());
      });
    } finally {
      resolveRenewal?.();
      if (server !== undefined)
        await stopWebServer(server).catch(() => undefined);
      jest.useRealTimers();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('opens HTTPS with the existing expired certificate after renewal fails', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-expired-fallback-'),
    );
    const expiredCertificate = createExpiredCertificate(tmpDir);
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    writeCertificateFiles(acmeDataDirectory, expiredCertificate);
    const runLegoCommand = jest.fn(async (): Promise<LegoResult> => ({
      exitCode: 1,
      output: '',
    }));
    const port = await reservePort();
    const httpsPort = await reservePort();
    let server: http.Server | undefined;
    try {
      server = await startWebServer(
        startOptions(acmeDataDirectory, port, httpsPort, runLegoCommand),
      );
      await expect(
        connectHttps(httpsPort, expiredCertificate),
      ).rejects.toHaveProperty('code', 'CERT_HAS_EXPIRED');
    } finally {
      if (server !== undefined) await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.each(['expired', 'mismatched', 'corrupt', 'valid-but-old'])(
    'uses renewal mode when %s certificate files exist',
    async (variant) => {
      const tmpDir = fs.mkdtempSync(
        path.join(os.tmpdir(), `console-https-renew-mode-${variant}-`),
      );
      const certificate = createCertificate(tmpDir, 'certificate');
      const acmeDataDirectory = path.join(tmpDir, 'acme');
      if (variant === 'expired') {
        writeCertificateFiles(
          acmeDataDirectory,
          createExpiredCertificate(tmpDir),
        );
      } else if (variant === 'mismatched') {
        const key = createCertificate(tmpDir, 'key');
        writeCertificateFiles(acmeDataDirectory, {
          certificate: certificate.certificate,
          key: key.key,
        });
      } else if (variant === 'corrupt') {
        writeCertificateFiles(acmeDataDirectory, {
          certificate: 'not a certificate',
          key: certificate.key,
        });
      } else {
        writeCertificateFiles(acmeDataDirectory, certificate);
      }
      const calls: string[][] = [];
      const runLegoCommand = jest.fn(
        async (args: string[]): Promise<LegoResult> => {
          calls.push(args);
          return { exitCode: 1, output: '' };
        },
      );
      const port = await reservePort();
      const httpsPort = await reservePort();
      let server: http.Server | undefined;
      try {
        server = await startWebServer(
          startOptions(acmeDataDirectory, port, httpsPort, runLegoCommand),
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(calls[0]).toContain('--renew-days');
      } finally {
        if (server !== undefined) await stopWebServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );

  it('uses obtain mode when certificate files are missing', async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-https-obtain-mode-'),
    );
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    const calls: string[][] = [];
    const runLegoCommand = jest.fn(
      async (args: string[]): Promise<LegoResult> => {
        calls.push(args);
        return { exitCode: 1, output: '' };
      },
    );
    const port = await reservePort();
    const httpsPort = await reservePort();
    let server: http.Server | undefined;
    try {
      server = await startWebServer(
        startOptions(acmeDataDirectory, port, httpsPort, runLegoCommand),
      );
      expect(calls[0]).not.toContain('--renew-days');
    } finally {
      if (server !== undefined) await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
