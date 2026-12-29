import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import { appendConsoleOwnerMove } from '../console/consoleOwnerMoveStore';
import { CONSOLE_LIST_TAB_NAMES } from '../console/consoleTabNames';
import { writeConsoleLists } from './consoleListsWriter';

const project = mock<Project>({
  status: { name: 'Status', fieldId: 'status', statuses: [] },
  story: null,
});

const issue = (itemId: string): Issue => ({
  ...mock<Issue>(),
  itemId,
  number: 1,
  title: 'Task',
  url: 'https://github.com/example/repository/issues/1',
  nameWithOwner: 'example/repository',
  status: 'Awaiting Workspace',
  story: null,
  assignees: ['owner'],
  labels: [],
  isClosed: false,
  isPr: false,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
});

describe('writeConsoleLists guards concurrent and stale console list writes', () => {
  let outputDirectory: string;

  beforeEach(() => {
    outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-list-guard-'));
  });

  afterEach(() => {
    fs.rmSync(outputDirectory, { recursive: true, force: true });
  });

  const write = (generatedAt: string, itemId = 'item-1'): boolean =>
    writeConsoleLists({
      consoleDataOutputDir: outputDirectory,
      pjcode: 'example',
      assigneeLogin: 'owner',
      project,
      issues: [issue(itemId)],
      generatedAt,
    });

  const generatedAtOf = (tab: string): string =>
    JSON.parse(
      fs.readFileSync(
        path.join(outputDirectory, 'example', tab, 'list.json'),
        'utf8',
      ),
    ).generatedAt as string;

  it.each([
    ['older content is skipped', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', false],
    ['equal time is written', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z', true],
    ['newer content is written', '2026-01-03T00:00:00Z', '2026-01-02T00:00:00Z', true],
  ])('%s', (_name, incoming, existing, expected) => {
    expect(write(existing)).toBe(true);
    expect(write(incoming, 'item-new')).toBe(expected);
  });

  it('skips a scheduled-path write when server lists are newer', () => {
    expect(write('2026-01-03T00:00:00Z', 'server-item')).toBe(true);
    expect(write('2026-01-02T00:00:00Z', 'scheduled-item')).toBe(false);
    const list = JSON.parse(
      fs.readFileSync(
        path.join(outputDirectory, 'example', 'queued', 'list.json'),
        'utf8',
      ),
    ) as { generatedAt: string; items: { itemId: string }[] };
    expect(list.generatedAt).toBe('2026-01-03T00:00:00Z');
    expect(list.items.map((item) => item.itemId)).not.toContain('scheduled-item');
  });

  it('writes the first lists when no list file exists', () => {
    expect(write('2026-01-02T00:00:00Z')).toBe(true);
    expect(
      CONSOLE_LIST_TAB_NAMES.every((tab) =>
        fs.existsSync(path.join(outputDirectory, 'example', tab, 'list.json')),
      ),
    ).toBe(true);
  });

  it('leaves every previous list readable when one atomic replacement fails', () => {
    expect(write('2026-01-01T00:00:00Z', 'old-item')).toBe(true);
    const original = new Map(
      CONSOLE_LIST_TAB_NAMES.map((tab) => [tab, generatedAtOf(tab)]),
    );
    const originalRename = fs.renameSync;
    const rename = jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to).endsWith('/prs/list.json')) {
        throw new Error('disk full');
      }
      originalRename(from, to);
    });
    try {
      expect(() => write('2026-01-02T00:00:00Z', 'new-item')).toThrow('disk full');
    } finally {
      rename.mockRestore();
    }
    for (const tab of CONSOLE_LIST_TAB_NAMES) {
      expect(generatedAtOf(tab)).toBe(original.get(tab));
    }
  });

  it('writes nothing when the list lock is unavailable', () => {
    const lockDirectory = path.join(outputDirectory, 'example');
    fs.mkdirSync(lockDirectory, { recursive: true });
    fs.writeFileSync(path.join(lockDirectory, '.console-list-write.lock'), 'held');
    expect(write('2026-01-02T00:00:00Z')).toBe(false);
    expect(fs.readdirSync(lockDirectory)).toEqual(['.console-list-write.lock']);
  });

  it('keeps an item moved to queued out of the source tabs', () => {
    expect(write('2026-01-01T00:00:00Z', 'moved-item')).toBe(true);
    appendConsoleOwnerMove(outputDirectory, 'example', {
      projectItemId: 'moved-item',
      tabs: ['prs', 'queued'],
      movedAtMs: Date.parse('2026-01-02T00:00:00Z'),
    });
    expect(write('2026-01-02T00:00:00Z', 'other-item')).toBe(true);
    const prs = JSON.parse(
      fs.readFileSync(path.join(outputDirectory, 'example', 'prs', 'list.json'), 'utf8'),
    ) as { items: { itemId: string }[] };
    const queued = JSON.parse(
      fs.readFileSync(path.join(outputDirectory, 'example', 'queued', 'list.json'), 'utf8'),
    ) as { items: { itemId: string }[] };
    expect(prs.items.map((item) => item.itemId)).not.toContain('moved-item');
    expect(queued.items.map((item) => item.itemId)).toContain('moved-item');
  });
});
