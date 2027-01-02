import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as tls from 'tls';

import { CERTIFICATE_RENEWAL_INTERVAL_MS } from './dockerLegoCertificate';
import { startWebServer, stopWebServer } from './webServer';

const reserveHttpsPort = (): Promise<number> =>
  new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('HTTPS port probe did not return an address'));
        return;
      }
      probe.close(() => resolve(address.port));
    });
    probe.on('error', reject);
  });

const createCertificate = (
  directory: string,
  name: string,
): { key: string; certificate: string } => {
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
  return {
    key: fs.readFileSync(keyPath, 'utf8'),
    certificate: fs.readFileSync(certificatePath, 'utf8'),
  };
};

const writeCertificateFiles = (
  directory: string,
  certificate: { key: string; certificate: string },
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

const connectWithTls = (
  port: number,
  certificate: { certificate: string },
  options: tls.ConnectionOptions,
): Promise<tls.TLSSocket> =>
  new Promise((resolve, reject) => {
    const socket = tls.connect(
      {
        host: '127.0.0.1',
        port,
        servername: 'localhost',
        ca: certificate.certificate,
        ...options,
      },
      () => resolve(socket),
    );
    socket.once('error', reject);
  });

const expectTlsConnectionToFail = async (
  port: number,
  certificate: { certificate: string },
  options: tls.ConnectionOptions,
): Promise<void> => {
  await expect(connectWithTls(port, certificate, options)).rejects.toThrow();
};

const startHttpsServer = async (
  acmeDataDirectory: string,
  httpsPort: number,
  runLegoCommand: (
    args: string[],
  ) => Promise<{ exitCode: number; output: string }>,
) =>
  startWebServer({
    accessToken: 'https-test-token',
    repositoryNameWithOwner: 'test-owner/test-repo',
    uiDistDir: path.join(acmeDataDirectory, 'ui-dist'),
    consoleDataOutputDir: null,
    inTmuxDataDir: null,
    dashboardDir: null,
    dashboardDataDir: null,
    dashboardProjectNames: [],
    port: 0,
    httpsPort,
    acmeIpAddress: '127.0.0.1',
    acmeDataDirectory,
    runLegoCommand,
  });

describe('webServer HTTPS TLS 1.2 cipher handling', () => {
  it.each([
    'ECDHE-ECDSA-AES256-SHA384',
    'ECDHE-ECDSA-AES128-SHA256',
    'ECDHE-ECDSA-AES256-SHA',
    'ECDHE-ECDSA-AES128-SHA',
  ])('rejects TLS 1.2 CBC cipher %s', async (cipher) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-tls-cbc-'));
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    const certificate = createCertificate(tmpDir, 'server');
    writeCertificateFiles(acmeDataDirectory, certificate);
    const httpsPort = await reserveHttpsPort();
    const server = await startHttpsServer(
      acmeDataDirectory,
      httpsPort,
      jest.fn().mockResolvedValue({ exitCode: 0, output: '' }),
    );
    try {
      await expectTlsConnectionToFail(httpsPort, certificate, {
        minVersion: 'TLSv1.2',
        maxVersion: 'TLSv1.2',
        ciphers: cipher,
      });
    } finally {
      await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it.each(['ECDHE-ECDSA-AES128-GCM-SHA256', 'ECDHE-ECDSA-CHACHA20-POLY1305'])(
    'negotiates TLS 1.2 with AEAD cipher %s',
    async (cipher) => {
      const tmpDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'console-tls-aead-'),
      );
      const acmeDataDirectory = path.join(tmpDir, 'acme');
      const certificate = createCertificate(tmpDir, 'server');
      writeCertificateFiles(acmeDataDirectory, certificate);
      const httpsPort = await reserveHttpsPort();
      const server = await startHttpsServer(
        acmeDataDirectory,
        httpsPort,
        jest.fn().mockResolvedValue({ exitCode: 0, output: '' }),
      );
      try {
        const socket = await connectWithTls(httpsPort, certificate, {
          minVersion: 'TLSv1.2',
          maxVersion: 'TLSv1.2',
          ciphers: cipher,
        });
        expect(socket.getProtocol()).toBe('TLSv1.2');
        expect(socket.getCipher().name).toBe(cipher);
        socket.destroy();
      } finally {
        await stopWebServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );

  it('negotiates TLS 1.3 with its default cipher suites', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-tls-13-'));
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    const certificate = createCertificate(tmpDir, 'server');
    writeCertificateFiles(acmeDataDirectory, certificate);
    const httpsPort = await reserveHttpsPort();
    const server = await startHttpsServer(
      acmeDataDirectory,
      httpsPort,
      jest.fn().mockResolvedValue({ exitCode: 0, output: '' }),
    );
    try {
      const socket = await connectWithTls(httpsPort, certificate, {
        minVersion: 'TLSv1.3',
      });
      expect(socket.getProtocol()).toBe('TLSv1.3');
      socket.destroy();
    } finally {
      await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects TLS 1.1 clients', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-tls-11-'));
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    const certificate = createCertificate(tmpDir, 'server');
    writeCertificateFiles(acmeDataDirectory, certificate);
    const httpsPort = await reserveHttpsPort();
    const server = await startHttpsServer(
      acmeDataDirectory,
      httpsPort,
      jest.fn().mockResolvedValue({ exitCode: 0, output: '' }),
    );
    try {
      await expectTlsConnectionToFail(httpsPort, certificate, {
        minVersion: 'TLSv1.1',
        maxVersion: 'TLSv1.1',
        ciphers: 'DEFAULT@SECLEVEL=0',
      });
    } finally {
      await stopWebServer(server);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('retains the TLS 1.2 cipher restriction after certificate renewal', async () => {
    jest.useFakeTimers();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-tls-renew-'));
    const acmeDataDirectory = path.join(tmpDir, 'acme');
    const initialCertificate = createCertificate(tmpDir, 'initial');
    const renewedCertificate = createCertificate(tmpDir, 'renewed');
    writeCertificateFiles(acmeDataDirectory, initialCertificate);
    let renewalStarted = false;
    let renewalCommandCount = 0;
    const runLegoCommand = jest
      .fn()
      .mockImplementation(async (args: string[]) => {
        if (args.includes('--renew-days')) {
          renewalCommandCount += 1;
          if (renewalCommandCount > 1) {
            renewalStarted = true;
            writeCertificateFiles(acmeDataDirectory, renewedCertificate);
          }
        }
        return { exitCode: 0, output: '' };
      });
    const httpsPort = await reserveHttpsPort();
    const server = await startHttpsServer(
      acmeDataDirectory,
      httpsPort,
      runLegoCommand,
    );
    try {
      expect(renewalStarted).toBe(false);
      jest.advanceTimersByTime(CERTIFICATE_RENEWAL_INTERVAL_MS);
      await jest.runOnlyPendingTimersAsync();
      expect(renewalStarted).toBe(true);
      await expectTlsConnectionToFail(httpsPort, renewedCertificate, {
        minVersion: 'TLSv1.2',
        maxVersion: 'TLSv1.2',
        ciphers: 'ECDHE-ECDSA-AES128-SHA256',
      });
      const socket = await connectWithTls(httpsPort, renewedCertificate, {
        minVersion: 'TLSv1.2',
        maxVersion: 'TLSv1.2',
        ciphers: 'ECDHE-ECDSA-AES128-GCM-SHA256',
      });
      expect(socket.getProtocol()).toBe('TLSv1.2');
      socket.destroy();
    } finally {
      await stopWebServer(server);
      jest.useRealTimers();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
