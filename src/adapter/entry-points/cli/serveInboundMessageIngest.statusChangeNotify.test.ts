import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';

jest.mock('./serveInboundMessageIngest', () => ({
  serveInboundMessageIngest: jest.fn().mockResolvedValue(undefined),
}));

describe('serveInboundMessageIngest status-change notification', () => {
  it('executes the CLI command and expects Status notifications before completion', async () => {
    const requests: string[] = [];
    const server = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => { requests.push(body); response.end(); });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('server address missing');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'status-change-serve-'));
    const configFilePath = path.join(directory, 'config.yml');
    fs.writeFileSync(configFilePath, YAML.stringify({ inTmuxConsoleBaseUrl: `http://127.0.0.1:${address.port}`, consoleAccessToken: 'test-console-token', inboundMessageIngest: { stateFilePath: path.join(directory, 'state.json'), projects: [{ projectCode: 'example', criteriaFilePath: path.join(directory, 'criteria.md') }] } }));
    process.env.GH_TOKEN = 'test-github-token';
    const { program } = await import('./index');
    try {
      await program.parseAsync(['node', 'test', 'serveInboundMessageIngest', '--configFilePath', configFilePath, '--projectCode', 'example']);
      expect(requests).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
