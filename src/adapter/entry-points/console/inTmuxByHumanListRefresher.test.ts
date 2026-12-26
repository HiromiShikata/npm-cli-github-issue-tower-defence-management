import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  refreshInTmuxByHumanListFiles,
  startInTmuxByHumanListRefresher,
} from './inTmuxByHumanListRefresher';

const keptUrl = 'https://github.com/example-org/example-repo/issues/1';
const staleUrl = 'https://github.com/example-org/example-repo/issues/2';
const state = (
  url: string,
  statusName: string | null = 'In Tmux by human',
) => ({
  url,
  isClosed: false,
  statusName,
});

const seedFiles = (dataDir: string): void => {
  fs.writeFileSync(
    path.join(dataDir, 'demo.json'),
    `${JSON.stringify([{ story: 'Alpha', urls: [keptUrl, staleUrl] }], null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(dataDir, 'demo.v2.json'),
    `${JSON.stringify([{ story: 'Alpha', urls: [{ url: keptUrl, title: 'Keep' }] }], null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(dataDir, 'demo.v3.json'),
    `${JSON.stringify(
      {
        version: 3,
        overviewUrl: 'https://github.com/orgs/example-org/projects/1',
        tdpmConsoleUrl: 'https://console.example.test/projects/demo',
        groups: [
          {
            story: 'Alpha',
            urls: [
              { url: keptUrl, title: 'Keep' },
              { url: staleUrl, title: 'Drop' },
            ],
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  fs.writeFileSync(
    path.join(dataDir, 'demo.v4.json'),
    `${JSON.stringify(
      {
        version: 4,
        overviewUrl: 'https://github.com/orgs/example-org/projects/1',
        tdpmConsoleUrl: 'https://console.example.test/projects/demo?k=test',
        newIssueUrl: 'https://github.com/example-org/example-repo/issues/new',
        groups: [
          {
            story: 'Alpha',
            sessions: [
              { name: keptUrl, description: 'Keep' },
              { name: staleUrl, description: 'Drop' },
            ],
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
};

describe('inTmuxByHumanListRefresher', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'intmux-refresh-'));
  });

  afterEach(() => {
    jest.useRealTimers();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('rewrites only files whose stale entries changed', async () => {
    seedFiles(dataDir);
    const originalV2 = fs.readFileSync(
      path.join(dataDir, 'demo.v2.json'),
      'utf8',
    );
    const result = await refreshInTmuxByHumanListFiles({
      dataDir,
      pjcode: 'demo',
      projectId: 'project-1',
      ghToken: 'test-token',
      fetchLiveIssueStates: async (input) =>
        new Map(
          input.map((url) => [
            url,
            state(url, url === staleUrl ? 'Done' : 'In Tmux by human'),
          ]),
        ),
    });

    expect(result).toEqual({ removedIssueUrls: [staleUrl] });
    expect(
      fs.readFileSync(path.join(dataDir, 'demo.json'), 'utf8'),
    ).not.toContain(staleUrl);
    expect(fs.readFileSync(path.join(dataDir, 'demo.v2.json'), 'utf8')).toBe(
      originalV2,
    );
    expect(
      fs.readFileSync(path.join(dataDir, 'demo.v3.json'), 'utf8'),
    ).not.toContain(staleUrl);
    expect(
      fs.readFileSync(path.join(dataDir, 'demo.v4.json'), 'utf8'),
    ).not.toContain(staleUrl);
    expect(fs.existsSync(path.join(dataDir, 'demo.json.tmp'))).toBe(false);
  });

  it('does nothing when no list file exists', async () => {
    const fetchLiveIssueStates = jest.fn();
    await expect(
      refreshInTmuxByHumanListFiles({
        dataDir,
        pjcode: 'demo',
        projectId: 'project-1',
        ghToken: 'test-token',
        fetchLiveIssueStates,
      }),
    ).resolves.toEqual({ removedIssueUrls: [] });
    expect(fetchLiveIssueStates).not.toHaveBeenCalled();
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  it('rethrows a live fetch error and leaves every file unchanged', async () => {
    seedFiles(dataDir);
    const before = fs
      .readdirSync(dataDir)
      .map((name) => [name, fs.readFileSync(path.join(dataDir, name), 'utf8')]);
    await expect(
      refreshInTmuxByHumanListFiles({
        dataDir,
        pjcode: 'demo',
        projectId: 'project-1',
        ghToken: 'test-token',
        fetchLiveIssueStates: async () => {
          throw new Error('live fetch failed');
        },
      }),
    ).rejects.toThrow('live fetch failed');
    expect(
      fs
        .readdirSync(dataDir)
        .map((name) => [
          name,
          fs.readFileSync(path.join(dataDir, name), 'utf8'),
        ]),
    ).toEqual(before);
  });

  it('does not overwrite a file changed while live states are fetched', async () => {
    seedFiles(dataDir);
    const newerContent = `${JSON.stringify(
      [{ story: 'New', urls: [keptUrl] }],
      null,
      2,
    )}\n`;
    await refreshInTmuxByHumanListFiles({
      dataDir,
      pjcode: 'demo',
      projectId: 'project-1',
      ghToken: 'test-token',
      fetchLiveIssueStates: async (input) => {
        fs.writeFileSync(path.join(dataDir, 'demo.json'), newerContent);
        return new Map(
          input.map((url) => [
            url,
            state(url, url === staleUrl ? 'Done' : 'In Tmux by human'),
          ]),
        );
      },
    });

    expect(fs.readFileSync(path.join(dataDir, 'demo.json'), 'utf8')).toBe(
      newerContent,
    );
  });

  it('reports invalid JSON and leaves the list file unchanged', async () => {
    jest.useFakeTimers();
    const onError = jest.fn();
    const filePath = path.join(dataDir, 'demo.json');
    const originalContent = '{invalid json';
    fs.writeFileSync(filePath, originalContent);
    const controller = startInTmuxByHumanListRefresher({
      dataDir,
      resolveBindings: () =>
        Promise.resolve([
          {
            pjcode: 'demo',
            projectId: 'project-1',
            ghToken: () => 'test-token',
          },
        ]),
      intervalMs: 1000,
      onError,
    });

    await jest.advanceTimersByTimeAsync(1000);

    expect(onError).toHaveBeenCalledWith(
      expect.stringContaining('Failed to parse JSON list file'),
    );
    expect(fs.readFileSync(filePath, 'utf8')).toBe(originalContent);
    controller.stop();
  });

  it('reports a list file with the wrong shape and leaves it unchanged', async () => {
    jest.useFakeTimers();
    const onError = jest.fn();
    const filePath = path.join(dataDir, 'demo.json');
    const originalContent = JSON.stringify({ story: 'Alpha', urls: [] });
    fs.writeFileSync(filePath, originalContent);
    const controller = startInTmuxByHumanListRefresher({
      dataDir,
      resolveBindings: () =>
        Promise.resolve([
          {
            pjcode: 'demo',
            projectId: 'project-1',
            ghToken: () => 'test-token',
          },
        ]),
      intervalMs: 1000,
      onError,
    });

    await jest.advanceTimersByTimeAsync(1000);

    expect(onError).toHaveBeenCalledWith(
      expect.stringContaining('Invalid in-tmux-by-human list file'),
    );
    expect(fs.readFileSync(filePath, 'utf8')).toBe(originalContent);
    controller.stop();
  });

  it('refreshes each binding on the interval and stop clears future refreshes', async () => {
    jest.useFakeTimers();
    const fetchLiveIssueStates = jest.fn(
      async (urls: readonly string[]) =>
        new Map(urls.map((url) => [url, state(url)])),
    );
    seedFiles(dataDir);
    const controller = startInTmuxByHumanListRefresher({
      dataDir,
      resolveBindings: () =>
        Promise.resolve([
          {
            pjcode: 'demo',
            projectId: 'project-1',
            ghToken: () => 'test-token',
          },
        ]),
      intervalMs: 1000,
      onError: () => undefined,
      fetchLiveIssueStates,
    });

    await jest.advanceTimersByTimeAsync(1000);
    expect(fetchLiveIssueStates).toHaveBeenCalledTimes(1);
    controller.stop();
    await jest.advanceTimersByTimeAsync(2000);
    expect(fetchLiveIssueStates).toHaveBeenCalledTimes(1);
  });

  it('reports one binding failure while continuing with the other binding', async () => {
    jest.useFakeTimers();
    const onError = jest.fn();
    const fetchLiveIssueStates = jest.fn(async (urls: readonly string[]) => {
      if (urls.some((url) => url === keptUrl))
        throw new Error('first binding failed');
      return new Map(urls.map((url) => [url, state(url)]));
    });
    seedFiles(dataDir);
    fs.writeFileSync(
      path.join(dataDir, 'other.json'),
      JSON.stringify([{ story: 'Beta', urls: [keptUrl] }]),
    );
    const controller = startInTmuxByHumanListRefresher({
      dataDir,
      resolveBindings: () =>
        Promise.resolve([
          {
            pjcode: 'demo',
            projectId: 'project-1',
            ghToken: () => 'test-token',
          },
          {
            pjcode: 'other',
            projectId: 'project-2',
            ghToken: () => 'test-token',
          },
        ]),
      intervalMs: 1000,
      onError,
      fetchLiveIssueStates,
    });

    await jest.advanceTimersByTimeAsync(1000);
    expect(fetchLiveIssueStates).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledWith('first binding failed');
    controller.stop();
  });

  it('reports a token getter failure while refreshing the other binding', async () => {
    jest.useFakeTimers();
    const onError = jest.fn();
    const fetchLiveIssueStates = jest.fn(
      async (urls: readonly string[]) =>
        new Map(urls.map((url) => [url, state(url)])),
    );
    seedFiles(dataDir);
    fs.writeFileSync(
      path.join(dataDir, 'other.json'),
      JSON.stringify([{ story: 'Beta', urls: [keptUrl] }]),
    );
    const controller = startInTmuxByHumanListRefresher({
      dataDir,
      resolveBindings: () =>
        Promise.resolve([
          {
            pjcode: 'demo',
            projectId: 'project-1',
            ghToken: () => {
              throw new Error('missing project token');
            },
          },
          {
            pjcode: 'other',
            projectId: 'project-2',
            ghToken: () => 'test-token',
          },
        ]),
      intervalMs: 1000,
      onError,
      fetchLiveIssueStates,
    });

    await jest.advanceTimersByTimeAsync(1000);
    expect(fetchLiveIssueStates).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith('missing project token');
    controller.stop();
  });

  it('refreshes a binding when it first appears in a later tick', async () => {
    jest.useFakeTimers();
    const binding = {
      pjcode: 'demo',
      projectId: 'project-1',
      ghToken: () => 'test-token',
    };
    const resolveBindings = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValue([binding]);
    const fetchLiveIssueStates = jest.fn(
      async (urls: readonly string[]) =>
        new Map(urls.map((url) => [url, state(url)])),
    );
    seedFiles(dataDir);
    const controller = startInTmuxByHumanListRefresher({
      dataDir,
      resolveBindings,
      intervalMs: 1000,
      onError: () => undefined,
      fetchLiveIssueStates,
    });

    await jest.advanceTimersByTimeAsync(1000);
    expect(fetchLiveIssueStates).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1000);

    expect(resolveBindings).toHaveBeenCalledTimes(2);
    expect(fetchLiveIssueStates).toHaveBeenCalledTimes(1);
    controller.stop();
  });

  it('reports a binding resolution failure and refreshes on the next tick', async () => {
    jest.useFakeTimers();
    const binding = {
      pjcode: 'demo',
      projectId: 'project-1',
      ghToken: () => 'test-token',
    };
    const resolveBindings = jest
      .fn()
      .mockRejectedValueOnce(new Error('binding resolution failed'))
      .mockResolvedValue([binding]);
    const onError = jest.fn();
    const fetchLiveIssueStates = jest.fn(
      async (urls: readonly string[]) =>
        new Map(urls.map((url) => [url, state(url)])),
    );
    seedFiles(dataDir);
    const controller = startInTmuxByHumanListRefresher({
      dataDir,
      resolveBindings,
      intervalMs: 1000,
      onError,
      fetchLiveIssueStates,
    });

    await jest.advanceTimersByTimeAsync(1000);
    expect(onError).toHaveBeenCalledWith('binding resolution failed');
    expect(fetchLiveIssueStates).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1000);

    expect(resolveBindings).toHaveBeenCalledTimes(2);
    expect(fetchLiveIssueStates).toHaveBeenCalledTimes(1);
    controller.stop();
  });
});
