import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { startWebServer, stopWebServer } from './webServer';

describe('web server comment-only update sync', () => {
  const servers: Awaited<ReturnType<typeof startWebServer>>[] = [];
  const directories: string[] = [];

  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await stopWebServer(server);
    }
    jest.clearAllTimers();
    jest.useRealTimers();
    for (const directory of directories.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  it('moves a REST comment-only update into the served list and advances its revision', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-comment-sync-'),
    );
    const uiDistDir = path.join(directory, 'ui');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.writeFileSync(path.join(uiDistDir, 'index.html'), 'ui');
    const listPath = path.join(directory, 'board', 'prs', 'list.json');
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    fs.writeFileSync(
      listPath,
      JSON.stringify({
        items: [
          {
            url: 'https://github.com/acme/widgets/issues/1',
            repo: 'acme/widgets',
            updatedAt: '2026-12-27T00:00:00.000Z',
            commentCount: 0,
          },
        ],
      }),
    );
    const listRecentlyUpdatedIssues = jest.fn().mockResolvedValue([
      {
        url: 'https://github.com/acme/widgets/issues/1',
        updatedAt: new Date('2026-12-28T00:00:00Z'),
        commentCount: 1,
      },
    ]);
    const server = await startWebServer({
      accessToken: 'token',
      uiDistDir,
      consoleDataOutputDir: directory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['board'],
      port: 0,
      resolveIssueRepository: jest.fn(
        () => ({ listRecentlyUpdatedIssues }) as never,
      ),
    });
    servers.push(server);
    directories.push(directory);
    await jest.advanceTimersByTimeAsync(0);
    expect(listRecentlyUpdatedIssues).toHaveBeenCalledWith(
      'acme/widgets',
      null,
    );
    expect(
      JSON.parse(fs.readFileSync(listPath, 'utf8')).items[0],
    ).toMatchObject({ commentCount: 1, updatedAt: '2026-12-28T00:00:00.000Z' });
  });

  it('uses the repository watermark on a second run after ten seconds', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-comment-watermark-'),
    );
    const uiDistDir = path.join(directory, 'ui');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.writeFileSync(path.join(uiDistDir, 'index.html'), 'ui');
    const listPath = path.join(directory, 'board', 'prs', 'list.json');
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    fs.writeFileSync(
      listPath,
      JSON.stringify({
        items: [
          {
            url: 'https://github.com/acme/widgets/issues/1',
            repo: 'acme/widgets',
            updatedAt: '2026-12-27T00:00:00.000Z',
            commentCount: 0,
          },
        ],
      }),
    );
    const listRecentlyUpdatedIssues = jest
      .fn()
      .mockResolvedValueOnce([
        {
          url: 'https://github.com/acme/widgets/issues/1',
          updatedAt: new Date('2026-12-28T00:00:00Z'),
          commentCount: 1,
        },
      ])
      .mockResolvedValueOnce([]);
    const server = await startWebServer({
      accessToken: 'token',
      uiDistDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      consoleDataOutputDir: directory,
      dashboardProjectNames: ['board'],
      port: 0,
      resolveIssueRepository: jest.fn(
        () => ({ listRecentlyUpdatedIssues }) as never,
      ),
    });
    servers.push(server);
    directories.push(directory);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(listRecentlyUpdatedIssues.mock.calls).toEqual([
      ['acme/widgets', null],
      ['acme/widgets', new Date('2026-12-28T00:00:00.000Z')],
    ]);
  });

  it('runs another repository while one repository never settles', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-comment-hung-'),
    );
    const uiDistDir = path.join(directory, 'ui');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.writeFileSync(path.join(uiDistDir, 'index.html'), 'ui');
    for (const [project, repository] of [
      ['one', 'acme/one'],
      ['two', 'acme/two'],
    ]) {
      const listPath = path.join(directory, project, 'prs', 'list.json');
      fs.mkdirSync(path.dirname(listPath), { recursive: true });
      fs.writeFileSync(
        listPath,
        JSON.stringify({
          items: [
            {
              url: `https://github.com/${repository}/issues/1`,
              repo: repository,
              updatedAt: '2026-12-27T00:00:00.000Z',
              commentCount: 0,
            },
          ],
        }),
      );
    }
    const resolve = jest.fn(
      (repository: string) =>
        ({
          listRecentlyUpdatedIssues:
            repository === 'acme/one'
              ? new Promise<never>(() => undefined)
              : jest.fn().mockResolvedValue([]),
        }) as never,
    );
    const server = await startWebServer({
      accessToken: 'token',
      uiDistDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      consoleDataOutputDir: directory,
      dashboardProjectNames: ['one', 'two'],
      port: 0,
      resolveIssueRepository: resolve,
    });
    servers.push(server);
    directories.push(directory);
    await jest.advanceTimersByTimeAsync(0);
    expect(resolve).toHaveBeenCalledWith(
      'https://github.com/acme/two/issues/0',
    );
  });

  it('lists a shared repository once per run and logs a failed repository', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-comment-shared-'),
    );
    const uiDistDir = path.join(directory, 'ui');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.writeFileSync(path.join(uiDistDir, 'index.html'), 'ui');
    for (const project of ['one', 'two']) {
      const listPath = path.join(directory, project, 'prs', 'list.json');
      fs.mkdirSync(path.dirname(listPath), { recursive: true });
      fs.writeFileSync(
        listPath,
        JSON.stringify({
          items: [
            {
              url: 'https://github.com/acme/shared/issues/1',
              repo: 'acme/shared',
              updatedAt: '2026-12-27T00:00:00.000Z',
              commentCount: 0,
            },
          ],
        }),
      );
    }
    const error = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const listRecentlyUpdatedIssues = jest
      .fn()
      .mockRejectedValue(new Error('shared unavailable ghp_abc123'));
    const server = await startWebServer({
      accessToken: 'token',
      uiDistDir,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      consoleDataOutputDir: directory,
      dashboardProjectNames: ['one', 'two'],
      port: 0,
      resolveIssueRepository: jest.fn(
        () => ({ listRecentlyUpdatedIssues }) as never,
      ),
    });
    servers.push(server);
    directories.push(directory);
    await jest.advanceTimersByTimeAsync(0);
    expect(listRecentlyUpdatedIssues).toHaveBeenCalledTimes(1);
    expect(
      error.mock.calls.some((argumentsList) =>
        argumentsList.some((argument) =>
          inspect(argument).includes('acme/shared'),
        ),
      ),
    ).toBe(true);
    expect(
      error.mock.calls.some((argumentsList) =>
        argumentsList.some((argument) =>
          /ghp_[A-Za-z0-9]+/.test(inspect(argument)),
        ),
      ),
    ).toBe(false);
  });
});
