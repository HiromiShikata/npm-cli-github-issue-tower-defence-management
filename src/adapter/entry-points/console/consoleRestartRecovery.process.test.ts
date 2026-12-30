import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { startConsoleRecoveryServerProcess } from './consoleRecoveryServer.fixture';

const token = 'console-recovery-test-token';
const issueUrl = 'https://github.com/acme/repo/issues/1';
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const parseRecord = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) throw new Error('expected a JSON object');
  return value;
};
const listen = (server: http.Server): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string')
        return reject(new Error('missing address'));
      resolve(address.port);
    });
  });
const close = (server: http.Server): Promise<void> =>
  new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
const waitFor = async (predicate: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('condition not reached');
};
const ready = (child: ChildProcess): Promise<void> =>
  new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(
      () => reject(new Error(`child did not become ready: ${output}`)),
      90000,
    );
    child.stderr?.on('data', (chunk) => {
      output += String(chunk);
    });
    child.stdout?.on('data', (chunk) => {
      if (String(chunk).includes('RECOVERY_READY')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once('error', reject);
    child.once('exit', (code) =>
      reject(new Error(`child exited ${code}: ${output}`)),
    );
  });
const post = async (
  port: number,
  endpoint: string,
  body: object,
): Promise<Record<string, unknown>> => {
  const response = await fetch(
    `http://127.0.0.1:${port}/api/${endpoint}?k=${token}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    },
  );
  return parseRecord(await response.json());
};

describe('console restart recovery in a real process', () => {
  let dataDirectory: string;
  let child: ChildProcess | undefined;
  let stub: http.Server;
  beforeEach(() => {
    dataDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-recovery-process-'),
    );
  });
  afterEach(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child?.once('exit', resolve));
      child.kill('SIGKILL');
      await exited;
    }
    stub?.closeAllConnections();
    if (stub?.listening) await close(stub);
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });

  test.each(['applied', 'unapplied', 'unreadable'] as const)(
    'recovers an interrupted %s write and preserves queued order',
    async (mode) => {
      const comments: {
        id: number;
        body: string;
        author: string;
        createdAt: string;
      }[] = [];
      const writes: string[] = [];
      let held = false;
      let restarting = false;
      stub = http.createServer((request, response) => {
        let raw = '';
        request.on('data', (chunk) => {
          raw += String(chunk);
        });
        request.on('end', () => {
          const { method, args } = parseRecord(JSON.parse(raw));
          if (typeof method !== 'string' || !Array.isArray(args))
            throw new Error('expected a repository call');
          const reply = (value: unknown, status = 200) => {
            response.writeHead(status, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify(value));
          };
          if (method === 'getIssueByUrlForWritePreRead')
            return reply({
              url: issueUrl,
              itemId: 'item-1',
              status: 'Todo',
              org: 'acme',
              repo: 'repo',
              number: 1,
              labels: [],
            });
          if (method === 'getIssueOrPullRequestComments') {
            if (restarting && mode === 'unreadable')
              return reply({ error: 'read unavailable' }, 500);
            return reply(comments);
          }
          if (method === 'createCommentByUrl') {
            const body = String(args[1]);
            if (!restarting && !held) {
              held = true;
              if (mode === 'applied') {
                writes.push(body);
                comments.push({
                  id: 1,
                  body,
                  author: 'octocat',
                  createdAt: '2026-01-01T00:00:00.000Z',
                });
              }
              return;
            }
            writes.push(body);
            const comment = {
              id: comments.length + 1,
              body,
              author: 'octocat',
              createdAt: '2026-01-01T00:00:00.000Z',
            };
            comments.push(comment);
            return reply(comment);
          }
          return reply(null);
        });
      });
      const stubPort = await listen(stub);
      const reservation = http.createServer();
      const port = await listen(reservation);
      await close(reservation);
      child = startConsoleRecoveryServerProcess(port, dataDirectory, stubPort);
      await ready(child);
      const first = {
        pjcode: 'acme',
        url: issueUrl,
        body: 'first comment',
        actionId: 'first-action',
        acceptsInProgress: true,
      };
      expect(await post(port, 'comment', first)).toMatchObject({
        ok: true,
        state: 'in_progress',
      });
      await waitFor(() => held);
      if (mode !== 'unreadable')
        expect(
          await post(port, 'comment', {
            ...first,
            body: 'second comment',
            actionId: 'second-action',
          }),
        ).toMatchObject({ ok: true, state: 'in_progress' });
      const exited = new Promise((resolve) => child?.once('exit', resolve));
      child.kill('SIGKILL');
      await exited;
      restarting = true;
      child = startConsoleRecoveryServerProcess(port, dataDirectory, stubPort);
      await ready(child);
      let status: Record<string, unknown> = {};
      for (let attempt = 0; attempt < 200; attempt += 1) {
        status = await post(port, 'actionstatus', { actionId: 'first-action' });
        if (status.state === 'completed' || status.state === 'failed') break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      if (mode === 'unreadable') {
        expect(status).toMatchObject({ state: 'failed', statusCode: 409 });
        expect(writes).toHaveLength(0);
      } else {
        expect(status).toMatchObject({ state: 'completed', statusCode: 200 });
        await waitFor(() => writes.length === 2);
        expect(
          writes.filter((body) => body.includes('first comment')),
        ).toHaveLength(1);
        expect(
          writes.filter((body) => body.includes('second comment')),
        ).toHaveLength(1);
        expect(writes.map((body) => body.split('\n')[0])).toEqual([
          'first comment',
          'second comment',
        ]);
        expect(
          await post(port, 'actionstatus', { actionId: 'second-action' }),
        ).toMatchObject({ state: 'completed', statusCode: 200 });
      }
    },
    120000,
  );
});
