import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { mock } from 'jest-mock-extended';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { FileSystemConsoleTabsRepository } from '../handlers/FileSystemConsoleTabsRepository';
import { startWebServer, stopWebServer } from './webServer';

const old = new Date('2026-12-27T00:00:00.000Z');
const advanced = new Date('2026-12-28T00:00:00.000Z');
const boards = [
  ['one', ['acme/a', 'acme/b']],
  ['two', ['acme/c']],
] as const;

describe('web server list item update watermarks', () => {
  const servers: Awaited<ReturnType<typeof startWebServer>>[] = [];
  const directories: string[] = [];

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(old);
  });
  afterEach(async () => {
    for (const server of servers.splice(0)) await stopWebServer(server);
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    for (const directory of directories.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  const setup = async (
    issues: ReturnType<typeof mock<IssueRepository>>,
    seed?: (directory: string) => void,
  ) => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-watermarks-'),
    );
    directories.push(directory);
    const uiDistDir = path.join(directory, 'ui');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.writeFileSync(path.join(uiDistDir, 'index.html'), 'ui');
    for (const [board, repositories] of boards) {
      const listPath = path.join(directory, board, 'prs', 'list.json');
      fs.mkdirSync(path.dirname(listPath), { recursive: true });
      fs.writeFileSync(
        listPath,
        JSON.stringify({
          items: repositories.map((repo) => ({
            url: `https://github.com/${repo}/issues/1`,
            repo,
            updatedAt: old.toISOString(),
            commentCount: 0,
          })),
        }),
      );
      const store = new FileSystemConsoleTabsRepository(directory, board);
      for (const repo of repositories)
        store.writeIssueUpdateWatermark(repo, old);
    }
    seed?.(directory);
    const rename = jest.spyOn(fs, 'renameSync');
    const server = await startWebServer({
      accessToken: 'token',
      uiDistDir,
      consoleDataOutputDir: directory,
      inTmuxDataDir: null,
      dashboardDir: null,
      dashboardDataDir: null,
      dashboardProjectNames: ['one', 'two'],
      port: 0,
      resolveIssueRepository: jest.fn(() => issues),
    });
    servers.push(server);
    const writes = () =>
      rename.mock.calls.filter(([, destination]) =>
        String(destination).endsWith('.issue-update-watermarks.json'),
      );
    const watermark = (board: string, repo: string) =>
      new FileSystemConsoleTabsRepository(
        directory,
        board,
      ).readIssueUpdateWatermark(repo);
    return { directory, server, writes, watermark };
  };

  const updates = (repo: string) => [
    {
      url: `https://github.com/${repo}/issues/1`,
      updatedAt: advanced,
      commentCount: 1,
    },
  ];

  it('writes each board once and persists every advanced repository watermark', async () => {
    const issues = mock<IssueRepository>();
    issues.listRecentlyUpdatedIssues.mockImplementation(async (repo) =>
      updates(repo),
    );
    const { directory, writes, watermark } = await setup(issues);
    await jest.advanceTimersByTimeAsync(0);
    for (const [board, repositories] of boards) {
      expect(
        writes().filter(
          ([, dest]) =>
            String(dest) ===
            path.join(directory, board, '.issue-update-watermarks.json'),
        ),
      ).toHaveLength(1);
      for (const repo of repositories)
        expect(watermark(board, repo)).toEqual(advanced);
    }
    expect(writes()).toHaveLength(2);
  });

  it('does not write watermarks on an unchanged tick', async () => {
    const issues = mock<IssueRepository>();
    issues.listRecentlyUpdatedIssues.mockResolvedValue([]);
    const { writes, watermark } = await setup(issues);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(writes()).toHaveLength(0);
    for (const [board, repositories] of boards) {
      for (const repo of repositories)
        expect(watermark(board, repo)).toEqual(old);
    }
  });

  it('persists successful repositories and logs a listing failure without stopping another board', async () => {
    const issues = mock<IssueRepository>();
    issues.listRecentlyUpdatedIssues.mockImplementation(async (repo) => {
      if (repo === 'acme/b') throw new Error('listing failed');
      return updates(repo);
    });
    const error = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const { watermark } = await setup(issues);
    await jest.advanceTimersByTimeAsync(0);
    expect(watermark('one', 'acme/a')).toEqual(advanced);
    expect(watermark('one', 'acme/b')).toEqual(old);
    expect(watermark('two', 'acme/c')).toEqual(advanced);
    expect(
      issues.listRecentlyUpdatedIssues.mock.calls.some(
        ([repo]) => repo === 'acme/c',
      ),
    ).toBe(true);
    expect(
      error.mock.calls.some((args) =>
        args.some((arg) => inspect(arg).includes('acme/b')),
      ),
    ).toBe(true);
  });

  it('does not re-list a pending repository and still advances the others on the next tick', async () => {
    const issues = mock<IssueRepository>();
    issues.listRecentlyUpdatedIssues.mockImplementation((repo) =>
      repo === 'acme/a'
        ? new Promise<never>(() => undefined)
        : Promise.resolve(updates(repo)),
    );
    const { watermark } = await setup(issues);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(
      issues.listRecentlyUpdatedIssues.mock.calls.filter(
        ([repo]) => repo === 'acme/a',
      ),
    ).toHaveLength(1);
    expect(
      issues.listRecentlyUpdatedIssues.mock.calls.filter(
        ([repo]) => repo === 'acme/c',
      ).length,
    ).toBeGreaterThanOrEqual(2);
    expect(watermark('two', 'acme/c')).toEqual(advanced);
    expect(watermark('one', 'acme/a')).toEqual(old);
  });

  it('persists a finished repository by the next tick while another repository of its batch is still pending', async () => {
    const issues = mock<IssueRepository>();
    issues.listRecentlyUpdatedIssues.mockImplementation((repo) =>
      repo === 'acme/b'
        ? new Promise<never>(() => undefined)
        : Promise.resolve(updates(repo)),
    );
    const { writes, watermark } = await setup(issues);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(10_000);
    const readsOfA = issues.listRecentlyUpdatedIssues.mock.calls.filter(
      ([repo]) => repo === 'acme/a',
    );
    expect(readsOfA).toHaveLength(2);
    expect(readsOfA[1][1]).toEqual(advanced);
    expect(watermark('one', 'acme/a')).toEqual(advanced);
    expect(watermark('two', 'acme/c')).toEqual(advanced);
    expect(watermark('one', 'acme/b')).toEqual(old);
    expect(writes()).toHaveLength(2);
  });

  it('reads a repository from the boards that list it, so a stale entry in another board does not hold its window back', async () => {
    const issues = mock<IssueRepository>();
    issues.listRecentlyUpdatedIssues.mockImplementation(async (repo) =>
      updates(repo),
    );
    const stale = new Date('2026-12-20T00:00:00.000Z');
    const { watermark } = await setup(issues, (directory) => {
      new FileSystemConsoleTabsRepository(
        directory,
        'two',
      ).writeIssueUpdateWatermark('acme/a', stale);
    });
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(10_000);
    const readsOfA = issues.listRecentlyUpdatedIssues.mock.calls.filter(
      ([repo]) => repo === 'acme/a',
    );
    expect(readsOfA[1][1]).toEqual(advanced);
    expect(watermark('one', 'acme/a')).toEqual(advanced);
  });

  it('starts no tick after stop and does not advance a repository whose read failed during the stop', async () => {
    const issues = mock<IssueRepository>();
    let failListing: (error: Error) => void = () => undefined;
    issues.listRecentlyUpdatedIssues.mockImplementation((repo) =>
      repo === 'acme/a'
        ? new Promise((_resolve, reject) => {
            failListing = reject;
          })
        : Promise.resolve(updates(repo)),
    );
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { server, writes, watermark } = await setup(issues);
    await jest.advanceTimersByTimeAsync(0);
    await stopWebServer(server);
    failListing(new Error('listing stopped'));
    await jest.advanceTimersByTimeAsync(0);
    const callsAfterStop = issues.listRecentlyUpdatedIssues.mock.calls.length;
    await jest.advanceTimersByTimeAsync(10_000);
    expect(issues.listRecentlyUpdatedIssues.mock.calls).toHaveLength(
      callsAfterStop,
    );
    expect(watermark('one', 'acme/a')).toEqual(old);
    expect(watermark('one', 'acme/b')).toEqual(advanced);
    expect(watermark('two', 'acme/c')).toEqual(advanced);
    expect(writes()).toHaveLength(2);
  });
});
