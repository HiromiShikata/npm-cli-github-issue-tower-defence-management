import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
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

const issue = (itemId: string, isPr = false): Issue => ({
  ...mock<Issue>(),
  itemId,
  number: 1,
  title: 'Task',
  url: 'https://github.com/example/repository/issues/1',
  nameWithOwner: 'example/repository',
  status: 'Awaiting Owner',
  story: null,
  assignees: ['owner'],
  labels: [],
  isClosed: false,
  isPr,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
});

describe('writeConsoleLists guards concurrent and stale console list writes', () => {
  let outputDirectory: string;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-02T12:00:00Z'));
    outputDirectory =
      process.env.CONSOLE_LIST_OUTPUT_DIRECTORY ??
      fs.mkdtempSync(path.join(os.tmpdir(), 'console-list-guard-'));
  });

  afterEach(() => {
    jest.useRealTimers();
    if (process.env.CONSOLE_LIST_CHILD_WRITE !== '1') {
      fs.rmSync(outputDirectory, { recursive: true, force: true });
    }
  });

  const write = (
    generatedAt: string,
    itemId = 'item-1',
    isPr = false,
  ): boolean =>
    writeConsoleLists({
      consoleDataOutputDir: outputDirectory,
      pjcode: 'example',
      assigneeLogin: 'owner',
      project,
      issues: [issue(itemId, isPr)],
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
    [
      'older content is skipped',
      '2026-01-01T00:00:00Z',
      '2026-01-02T00:00:00Z',
      false,
    ],
    [
      'equal time is written',
      '2026-01-02T00:00:00Z',
      '2026-01-02T00:00:00Z',
      true,
    ],
    [
      'newer content is written',
      '2026-01-03T00:00:00Z',
      '2026-01-02T00:00:00Z',
      true,
    ],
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
    expect(list.items.map((item) => item.itemId)).not.toContain(
      'scheduled-item',
    );
  });

  it('writes the first lists when no list file exists', () => {
    expect(write('2026-01-02T00:00:00Z')).toBe(true);
    expect(
      CONSOLE_LIST_TAB_NAMES.every((tab) =>
        fs.existsSync(path.join(outputDirectory, 'example', tab, 'list.json')),
      ),
    ).toBe(true);
  });

  it('leaves every list readable when one atomic replacement fails', () => {
    expect(write('2026-01-01T00:00:00Z', 'old-item')).toBe(true);
    const original = new Map(
      CONSOLE_LIST_TAB_NAMES.map((tab) => [tab, generatedAtOf(tab)]),
    );
    const originalRename = fs.renameSync;
    const rename = jest
      .spyOn(fs, 'renameSync')
      .mockImplementation((from, to) => {
        if (String(to).endsWith('/prs/list.json')) {
          throw new Error('disk full');
        }
        originalRename(from, to);
      });
    try {
      expect(() => write('2026-01-02T00:00:00Z', 'new-item')).toThrow(
        'disk full',
      );
    } finally {
      rename.mockRestore();
    }
    for (const tab of CONSOLE_LIST_TAB_NAMES) {
      const listPath = path.join(outputDirectory, 'example', tab, 'list.json');
      const parsed = JSON.parse(fs.readFileSync(listPath, 'utf8')) as {
        generatedAt: string;
      };
      expect([original.get(tab), '2026-01-02T00:00:00Z']).toContain(
        parsed.generatedAt,
      );
      if (tab === 'prs') expect(parsed.generatedAt).toBe(original.get(tab));
      expect(fs.readdirSync(path.dirname(listPath))).toEqual(['list.json']);
    }
  });

  it('lets a child writer finish with newer content after the lock is released', async () => {
    if (process.env.CONSOLE_LIST_CHILD_WRITE === '1') {
      expect(write('2026-01-02T00:00:00Z', 'new-item')).toBe(true);
      return;
    }
    expect(write('2026-01-01T00:00:00Z', 'old-item')).toBe(true);
    const lockPath = path.join(
      outputDirectory,
      'example',
      '.console-list-write.lock',
    );
    fs.writeFileSync(lockPath, 'held');
    const child = spawn(
      process.execPath,
      [
        path.resolve('node_modules/jest/bin/jest.js'),
        '--runInBand',
        __filename,
        '--testNamePattern',
        'lets a child writer finish with newer content after the lock is released',
        '--runInBand',
      ],
      {
        env: {
          ...process.env,
          CONSOLE_LIST_CHILD_WRITE: '1',
          CONSOLE_LIST_OUTPUT_DIRECTORY: outputDirectory,
        },
        stdio: 'ignore',
      },
    );
    await new Promise((resolve) => process.nextTick(resolve));
    fs.unlinkSync(lockPath);
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) =>
        code === 0 ? resolve() : reject(new Error(`child exited with ${code}`)),
      );
    });
    for (const tab of CONSOLE_LIST_TAB_NAMES) {
      expect(generatedAtOf(tab)).toBe('2026-01-02T00:00:00Z');
    }
  });

  it('writes nothing when the list lock is unavailable', () => {
    const lockDirectory = path.join(outputDirectory, 'example');
    fs.mkdirSync(lockDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(lockDirectory, '.console-list-write.lock'),
      'held',
    );
    expect(write('2026-01-02T00:00:00Z')).toBe(false);
    expect(fs.readdirSync(lockDirectory)).toEqual(['.console-list-write.lock']);
  });

  it('keeps an item moved to queued out of the source tabs', () => {
    expect(write('2026-01-01T00:00:00Z', 'moved-item', true)).toBe(true);
    const queuedPath = path.join(
      outputDirectory,
      'example',
      'queued',
      'list.json',
    );
    const queued = JSON.parse(fs.readFileSync(queuedPath, 'utf8')) as {
      items: unknown[];
    };
    const prs = JSON.parse(
      fs.readFileSync(
        path.join(outputDirectory, 'example', 'prs', 'list.json'),
        'utf8',
      ),
    ) as { items: unknown[] };
    expect(prs.items).toHaveLength(1);
    queued.items.push(prs.items[0]);
    fs.writeFileSync(queuedPath, JSON.stringify(queued));
    appendConsoleOwnerMove(outputDirectory, 'example', {
      projectItemId: 'moved-item',
      tabs: ['prs', 'queued'],
      movedAtMs: Date.parse('2026-01-02T00:00:00Z'),
    });
    expect(write('2026-01-01T00:00:00Z', 'other-item', true)).toBe(true);
    const filteredPrs = JSON.parse(
      fs.readFileSync(
        path.join(outputDirectory, 'example', 'prs', 'list.json'),
        'utf8',
      ),
    ) as { items: { itemId: string }[] };
    const filteredQueued = JSON.parse(
      fs.readFileSync(
        path.join(outputDirectory, 'example', 'queued', 'list.json'),
        'utf8',
      ),
    ) as { items: { itemId: string }[] };
    expect(filteredPrs.items.map((item) => item.itemId)).not.toContain(
      'moved-item',
    );
    expect(filteredQueued.items.map((item) => item.itemId)).toContain(
      'moved-item',
    );
    expect(write('2026-01-03T00:00:00Z', 'moved-item', true)).toBe(true);
    const currentPrs = JSON.parse(
      fs.readFileSync(
        path.join(outputDirectory, 'example', 'prs', 'list.json'),
        'utf8',
      ),
    ) as { items: { itemId: string }[] };
    expect(currentPrs.items.map((item) => item.itemId)).toContain('moved-item');
  });
});
