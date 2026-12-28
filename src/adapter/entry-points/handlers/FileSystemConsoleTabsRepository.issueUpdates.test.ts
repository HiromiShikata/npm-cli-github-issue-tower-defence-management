import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileSystemConsoleTabsRepository } from './FileSystemConsoleTabsRepository';

describe('FileSystemConsoleTabsRepository issue updates', () => {
  let directory: string;
  beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-updates-')); });
  afterEach(() => { fs.rmSync(directory, { recursive: true, force: true }); });

  it('lists unique repositories and patches top-level and story rows without rewriting unchanged files', () => {
    const first = path.join(directory, 'board', 'awaiting-owner', 'list.json');
    const second = path.join(directory, 'board', 'stories', 'list.json');
    fs.mkdirSync(path.dirname(first), { recursive: true });
    fs.mkdirSync(path.dirname(second), { recursive: true });
    fs.writeFileSync(first, JSON.stringify({ items: [{ url: 'https://github.com/a/r/issues/1', repo: 'a/r', updatedAt: '2026-12-27T00:00:00.000Z', commentCount: 1 }], stories: [] }));
    fs.writeFileSync(second, JSON.stringify({ items: [{ url: 'https://github.com/a/r/issues/2', repo: 'a/r', updatedAt: '2026-12-28T00:00:00.000Z', commentCount: 2 }], stories: [{ items: [{ url: 'https://github.com/b/s/issues/3', repo: 'b/s', updatedAt: '2026-12-27T00:00:00.000Z', commentCount: 0 }] }] }));
    const untouched = path.join(directory, 'board', 'queued', 'list.json');
    fs.mkdirSync(path.dirname(untouched), { recursive: true });
    fs.writeFileSync(untouched, JSON.stringify({ items: [{ url: 'https://github.com/c/t/issues/4', repo: 'c/t', updatedAt: '2026-12-27T00:00:00.000Z', commentCount: 0 }] }));
    const untouchedContent = fs.readFileSync(untouched, 'utf8');
    const unchanged = fs.readFileSync(first, 'utf8');
    const repository = new FileSystemConsoleTabsRepository(directory, 'board');
    expect(repository.listRepositoryNamesWithOwner()).toEqual(['a/r', 'b/s']);
    repository.patchIssueUpdates([
      { url: 'https://github.com/a/r/issues/1', updatedAt: new Date('2026-12-28T00:00:00Z'), commentCount: 3 },
      { url: 'https://github.com/a/r/issues/2', updatedAt: new Date('2026-12-27T00:00:00Z'), commentCount: 9 },
      { url: 'https://github.com/b/s/issues/3', updatedAt: new Date('2026-12-28T00:00:00Z'), commentCount: 5 },
    ]);
    expect(JSON.parse(fs.readFileSync(first, 'utf8')).items[0]).toMatchObject({ updatedAt: '2026-12-28T00:00:00.000Z', commentCount: 3 });
    expect(JSON.parse(fs.readFileSync(second, 'utf8')).items[0]).toMatchObject({ updatedAt: '2026-12-28T00:00:00.000Z', commentCount: 2 });
    expect(JSON.parse(fs.readFileSync(second, 'utf8')).stories[0].items[0]).toMatchObject({ updatedAt: '2026-12-28T00:00:00.000Z', commentCount: 5 });
    expect(unchanged).not.toBe(fs.readFileSync(first, 'utf8'));
    expect(fs.readFileSync(untouched, 'utf8')).toBe(untouchedContent);
  });
});
