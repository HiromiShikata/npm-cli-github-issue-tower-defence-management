import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import { writeConsoleLists } from './consoleListsWriter';

describe('writeConsoleLists comment update watermark', () => {
  it('does not move an existing row backward when the daemon has an older issue timestamp', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-writer-updates-'));
    const listPath = path.join(directory, 'board', 'awaiting-owner', 'list.json');
    fs.mkdirSync(path.dirname(listPath), { recursive: true });
    fs.writeFileSync(listPath, JSON.stringify({ items: [{ url: 'https://github.com/acme/r/issues/1', updatedAt: '2026-12-28T00:00:00.000Z', commentCount: 4 }] }));
    const issue = mock<Issue>();
    Object.assign(issue, { number: 1, title: 'Issue', nameWithOwner: 'acme/r', url: 'https://github.com/acme/r/issues/1', status: 'Awaiting Owner', story: null, itemId: 'item-1', isPr: false, isClosed: false, createdAt: new Date('2026-12-01T00:00:00Z'), updatedAt: new Date('2026-12-27T00:00:00Z'), labels: [], assignees: [], dependedIssueUrls: [], nextActionDate: null, nextActionHour: null, body: '', agent: null });
    writeConsoleLists({ consoleDataOutputDir: directory, pjcode: 'board', assigneeLogin: 'owner', project: mock<Project>(), issues: [issue] });
    const row = JSON.parse(fs.readFileSync(listPath, 'utf8')).items.find((item: { url: string }) => item.url === issue.url);
    expect(row).toMatchObject({ updatedAt: '2026-12-28T00:00:00.000Z', commentCount: 4 });
    fs.rmSync(directory, { recursive: true, force: true });
  });
});
