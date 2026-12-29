import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { startWebServer, stopWebServer } from './webServer';

type ConsoleListItem = {
  commentCount: number;
  updatedAt: string;
};

type ConsoleList = {
  items: ConsoleListItem[];
};

const isConsoleListItem = (value: unknown): value is ConsoleListItem => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (!('commentCount' in value) || !('updatedAt' in value)) {
    return false;
  }
  return (
    typeof value.commentCount === 'number' &&
    typeof value.updatedAt === 'string'
  );
};

const isConsoleList = (value: unknown): value is ConsoleList => {
  if (typeof value !== 'object' || value === null || !('items' in value)) {
    return false;
  }
  return Array.isArray(value.items) && value.items.every(isConsoleListItem);
};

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
    const issueRepository = mock<IssueRepository>();
    issueRepository.listRecentlyUpdatedIssues.mockResolvedValue([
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
      resolveIssueRepository: jest.fn(() => issueRepository),
    });
    servers.push(server);
    directories.push(directory);
    await jest.advanceTimersByTimeAsync(0);
    expect(issueRepository.listRecentlyUpdatedIssues).toHaveBeenCalledWith(
      'acme/widgets',
      expect.any(Date),
    );
    const list: unknown = JSON.parse(fs.readFileSync(listPath, 'utf8'));
    expect(isConsoleList(list)).toBe(true);
    if (isConsoleList(list)) {
      expect(list.items[0]).toMatchObject({
        commentCount: 1,
        updatedAt: '2026-12-28T00:00:00.000Z',
      });
    }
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
    const issueRepository = mock<IssueRepository>();
    issueRepository.listRecentlyUpdatedIssues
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
      resolveIssueRepository: jest.fn(() => issueRepository),
    });
    servers.push(server);
    directories.push(directory);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(issueRepository.listRecentlyUpdatedIssues.mock.calls).toEqual([
      ['acme/widgets', expect.any(Date)],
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
    const hungRepository = mock<IssueRepository>();
    hungRepository.listRecentlyUpdatedIssues.mockReturnValue(
      new Promise<never>(() => undefined),
    );
    const settledRepository = mock<IssueRepository>();
    settledRepository.listRecentlyUpdatedIssues.mockResolvedValue([]);
    const resolve = jest.fn((issueOrPullRequestUrl: string): IssueRepository =>
      issueOrPullRequestUrl.includes('/one/')
        ? hungRepository
        : settledRepository,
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
    const issueRepository = mock<IssueRepository>();
    issueRepository.listRecentlyUpdatedIssues.mockRejectedValue(
      new Error('shared unavailable ghp_abc123'),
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
      resolveIssueRepository: jest.fn(() => issueRepository),
    });
    servers.push(server);
    directories.push(directory);
    await jest.advanceTimersByTimeAsync(0);
    expect(issueRepository.listRecentlyUpdatedIssues).toHaveBeenCalledTimes(1);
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
