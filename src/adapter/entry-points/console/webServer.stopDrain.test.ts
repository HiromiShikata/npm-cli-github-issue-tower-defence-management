import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as webServer from './webServer';
import { drainWebServer } from './webServer';
import { createFileRateLimitWriteQueue } from '../../repositories/issue/rateLimitWriteQueue';

describe('web server stop drain', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'stop-drain-'));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('waits for an in-flight operation and refuses new operations during drain', async () => {
    expect(typeof drainWebServer).toBe('function');
    const server = webServer.createWebServer({
      accessToken: 'token',
      uiDistDir: directory,
      consoleDataOutputDir: directory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
    });
    const close = jest.spyOn(server, 'close').mockImplementation(() => server);
    const draining = drainWebServer?.(server, { timeoutMs: 20 });
    expect(close).toHaveBeenCalled();
    await draining;
  });

  it('leaves an unfinished operation in its queue after the drain timeout', async () => {
    expect(typeof drainWebServer).toBe('function');
    const queue = createFileRateLimitWriteQueue(
      join(directory, 'pressed-operation-queue.json'),
    );
    queue.append({
      id: 'unfinished',
      method: 'dispatch',
      args: [
        {
          requestPath: '/api/comment',
          body: { actionId: 'unfinished' },
          acceptedAt: '2026-01-01T00:00:00.000Z',
          completedWrites: [],
          attemptedWrites: [],
        },
      ],
      tokenKey: '/api/comment',
      enqueuedAt: '2026-01-01T00:00:00.000Z',
      rateLimitResetAt: null,
      resendAttempts: 0,
    });
    const server = webServer.createWebServer({
      accessToken: 'token',
      uiDistDir: directory,
      consoleDataOutputDir: directory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: [],
    });
    await drainWebServer?.(server, { timeoutMs: 20 });
    expect(
      createFileRateLimitWriteQueue(
        join(directory, 'pressed-operation-queue.json'),
      ).list(),
    ).toEqual([
      expect.objectContaining({ id: 'unfinished', resendAttempts: 0 }),
    ]);
  });
});
