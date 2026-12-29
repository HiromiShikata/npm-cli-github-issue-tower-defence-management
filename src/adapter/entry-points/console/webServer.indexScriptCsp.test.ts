import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {
  MERMAID_FRAME_RECEIVER_SCRIPT,
  toInlineScriptText,
} from './mermaidFrameInlineDocument';
import { readMermaidFrameReceiverScriptHashSource } from './mermaidFrameScriptHash';
import { startWebServer } from './webServer';

type ResponseData = {
  headers: http.IncomingHttpHeaders;
  statusCode: number;
};

const requestServer = (
  server: http.Server,
  requestPath: string,
): Promise<ResponseData> => {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('server is not listening on a TCP port');
  }
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port: address.port, path: requestPath },
      (response) => {
        response.resume();
        response.on('end', () =>
          resolve({
            headers: response.headers,
            statusCode: response.statusCode ?? 0,
          }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
};

const closeServer = (server: http.Server): Promise<void> =>
  new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });

const startAssetServer = async (
  indexHtml: string,
  frameScript?: string,
): Promise<{ server: http.Server; tmpDir: string }> => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-index-csp-'));
  const uiDistDir = path.join(tmpDir, 'ui-dist');
  fs.mkdirSync(uiDistDir, { recursive: true });
  fs.writeFileSync(path.join(uiDistDir, 'index.html'), indexHtml);
  if (frameScript !== undefined) {
    fs.mkdirSync(path.join(uiDistDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(uiDistDir, 'assets', 'mermaid-frame.js'), frameScript);
  }
  const server = await startWebServer({
    accessToken: 'index-csp-test-token',
    uiDistDir,
    consoleDataOutputDir: null,
    inTmuxDataDir: null,
    dashboardDir: null,
    dashboardDataDir: null,
    dashboardProjectNames: [],
    port: 0,
  });
  return { server, tmpDir };
};

const disposeAssetServer = async (
  server: http.Server,
  tmpDir: string,
): Promise<void> => {
  await closeServer(server);
  fs.rmSync(tmpDir, { recursive: true, force: true });
};

describe('console index script Content-Security-Policy', () => {
  it('allows the exact inline scripts in index.html without unsafe-inline', async () => {
    const inlineScript = 'window.consolePreview = true;';
    const externalScript = 'window.externalScript = true;';
    const indexHtml = `<script src="/assets/app.js">${externalScript}</script><SCRIPT>${inlineScript}</SCRIPT>`;
    const { server, tmpDir } = await startAssetServer(indexHtml);
    try {
      const response = await requestServer(server, '/');

      expect(response.statusCode).toBe(200);
      const policy = String(response.headers['content-security-policy']);
      expect(policy.match(/'sha256-[^']+'/g)).toEqual([
        readMermaidFrameReceiverScriptHashSource(),
        `'sha256-${createHash('sha256').update(inlineScript, 'utf8').digest('base64')}'`,
      ]);
      expect(policy).not.toContain("'unsafe-inline'");
      expect(policy).toContain("script-src 'self'");
    } finally {
      await disposeAssetServer(server, tmpDir);
    }
  });

  it('hashes both scripts executed by the srcdoc render flow', async () => {
    const bodyScript = 'window.mermaidBody = true;\r\n';
    const { server, tmpDir } = await startAssetServer(
      '<script>window.consolePreview = true;</script>',
      bodyScript,
    );
    try {
      const policy = String(
        (await requestServer(server, '/')).headers['content-security-policy'],
      );
      const bodyHash = `'sha256-${createHash('sha256')
        .update(toInlineScriptText(bodyScript), 'utf8')
        .digest('base64')}'`;

      expect(policy).toContain(readMermaidFrameReceiverScriptHashSource());
      expect(policy).toContain(bodyHash);
      expect(policy).not.toContain("'unsafe-inline'");
    } finally {
      await disposeAssetServer(server, tmpDir);
    }
  });

  it('does not allow external hosts in script-src', async () => {
    const { server, tmpDir } = await startAssetServer(
      '<script>window.consolePreview = true;</script>',
    );
    try {
      const policy = String(
        (await requestServer(server, '/')).headers['content-security-policy'],
      );
      const scriptSourceTokens = policy
        .split(';')
        .find((directive) => directive.trim().startsWith('script-src '))
        ?.trim()
        .split(/\s+/)
        .slice(1);

      expect(
        scriptSourceTokens?.filter(
          (token) => token !== "'self'" && !/^'sha256-[^']+'$/.test(token),
        ),
      ).toEqual([]);
      expect(policy).not.toContain('https://cdn.jsdelivr.net');
    } finally {
      await disposeAssetServer(server, tmpDir);
    }
  });
});
