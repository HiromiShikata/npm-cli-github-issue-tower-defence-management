import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startWebServer, stopWebServer } from './webServer';

describe('web server comment-only update sync', () => {
  jest.useFakeTimers();
  it('moves a REST comment-only update into the served list and advances its revision', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-comment-sync-'));
    const uiDistDir = path.join(directory, 'ui');
    fs.mkdirSync(uiDistDir, { recursive: true });
    fs.writeFileSync(path.join(uiDistDir, 'index.html'), 'ui');
    const listPath = path.join(directory, 'board', 'prs', 'list.json');
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    fs.writeFileSync(listPath, JSON.stringify({ items: [{ url: 'https://github.com/acme/widgets/issues/1', repo: 'acme/widgets', updatedAt: '2026-12-27T00:00:00.000Z', commentCount: 0 }] }));
    const listRecentlyUpdatedIssues = jest.fn().mockResolvedValue([{ url: 'https://github.com/acme/widgets/issues/1', updatedAt: new Date('2026-12-28T00:00:00Z'), commentCount: 1 }]);
    const server = await startWebServer({
      accessToken: 'token', uiDistDir, consoleDataOutputDir: directory,
      inTmuxDataDir: null, dashboardDir: null, dashboardDataDir: null,
      dashboardProjectNames: ['board'], port: 0,
      resolveIssueRepository: jest.fn(() => ({ listRecentlyUpdatedIssues }) as never),
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(listRecentlyUpdatedIssues).toHaveBeenCalledWith('acme/widgets');
    expect(JSON.parse(fs.readFileSync(listPath, 'utf8')).items[0]).toMatchObject({ commentCount: 1, updatedAt: '2026-12-28T00:00:00.000Z' });
    await stopWebServer(server);
    fs.rmSync(directory, { recursive: true, force: true });
  });
});
