import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import { appendConsoleOwnerMove } from '../console/consoleOwnerMoveStore';
import { countCloseEvents } from '../console/consoleCloseEventStore';
import { CONSOLE_DONE_TAB_NAMES } from '../console/consoleDoneStore';
import { CONSOLE_LIST_TAB_NAMES, isRecord } from '../console/consoleTabNames';
import { readConsoleTabListJson } from './FileSystemConsoleTabsRepository';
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
  dependedIssueUrls: [],
  body: '',
  author: 'owner',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
  nextActionDate: null,
  nextActionHour: null,
  isClosed: false,
  isPr,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
});

describe('writeConsoleLists guards concurrent and stale console list writes', () => {
  let outputDirectory: string;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-02T12:00:00Z'));
    outputDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-list-guard-'),
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    fs.rmSync(outputDirectory, { recursive: true, force: true });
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

  const generatedAtOf = (tab: string): string => {
    const list = readConsoleTabListJson(
      path.join(outputDirectory, 'example', tab, 'list.json'),
    );
    if (list === null || typeof list.generatedAt !== 'string') {
      throw new Error('invalid list');
    }
    return list.generatedAt;
  };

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
    const list = readConsoleTabListJson(
      path.join(outputDirectory, 'example', 'queued', 'list.json'),
    );
    if (list === null || !Array.isArray(list.items))
      throw new Error('invalid list');
    expect(list.generatedAt).toBe('2026-01-03T00:00:00Z');
    expect(
      list.items.filter(isRecord).map((item) => item.itemId),
    ).not.toContain('scheduled-item');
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
      const parsed = readConsoleTabListJson(listPath);
      if (parsed === null || typeof parsed.generatedAt !== 'string') {
        throw new Error('invalid list');
      }
      expect(parsed.generatedAt).toBe(original.get(tab));
      expect(fs.readdirSync(path.dirname(listPath)).sort()).toEqual(
        CONSOLE_DONE_TAB_NAMES.includes(tab)
          ? ['.done.json', 'list.json']
          : ['list.json'],
      );
    }
  });

  it('ends with the newer content when a newer writer finishes while an older writer waits for the lock', () => {
    expect(write('2026-01-01T00:00:00Z', 'old-item')).toBe(true);
    const lockPath = path.join(
      outputDirectory,
      'example',
      '.console-list-write.lock',
    );
    let newerWriteStarted = false;
    const originalOpenSync = fs.openSync;
    const openSync = jest
      .spyOn(fs, 'openSync')
      .mockImplementation((filePath, flags, mode) => {
        if (String(filePath) === lockPath && !newerWriteStarted) {
          newerWriteStarted = true;
          expect(write('2026-01-02T00:00:00Z', 'new-item')).toBe(true);
        }
        return originalOpenSync(filePath, flags, mode);
      });
    try {
      expect(write('2026-01-01T12:00:00Z', 'old-item')).toBe(false);
    } finally {
      openSync.mockRestore();
    }
    for (const tab of CONSOLE_LIST_TAB_NAMES) {
      expect(generatedAtOf(tab)).toBe('2026-01-02T00:00:00Z');
    }
  });

  it('writes nothing when the list lock is unavailable', () => {
    jest.useRealTimers();
    const lockDirectory = path.join(outputDirectory, 'example');
    fs.mkdirSync(lockDirectory, { recursive: true });
    fs.writeFileSync(
      path.join(lockDirectory, '.console-list-write.lock'),
      'held',
    );
    expect(write('2026-01-02T00:00:00Z')).toBe(false);
    expect(fs.readdirSync(lockDirectory)).toEqual(['.console-list-write.lock']);
  });

  it('rejects a subsecond stale write', () => {
    expect(write('2026-01-02T00:00:00.800Z', 'newer-item')).toBe(true);
    expect(write('2026-01-02T00:00:00.500Z', 'older-item')).toBe(false);
    expect(generatedAtOf('queued')).toBe('2026-01-02T00:00:00.800Z');
  });

  it('keeps every list and close count unchanged when a list write fails', () => {
    expect(write('2026-01-01T00:00:00Z', 'open-item')).toBe(true);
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
      expect(() =>
        writeConsoleLists({
          consoleDataOutputDir: outputDirectory,
          pjcode: 'example',
          assigneeLogin: 'owner',
          project,
          issues: [{ ...issue('open-item'), isClosed: true }],
          generatedAt: '2026-01-02T00:00:00Z',
        }),
      ).toThrow('disk full');
    } finally {
      rename.mockRestore();
    }
    expect(
      countCloseEvents(
        outputDirectory,
        'example',
        Date.parse('2026-01-02T12:00:00Z'),
      ).h1,
    ).toBe(0);
    for (const tab of CONSOLE_LIST_TAB_NAMES) {
      expect(generatedAtOf(tab)).toBe(original.get(tab));
    }
    expect(
      writeConsoleLists({
        consoleDataOutputDir: outputDirectory,
        pjcode: 'example',
        assigneeLogin: 'owner',
        project,
        issues: [{ ...issue('open-item'), isClosed: true }],
        generatedAt: '2026-01-02T00:00:01Z',
      }),
    ).toBe(true);
    expect(
      countCloseEvents(
        outputDirectory,
        'example',
        Date.parse('2026-01-02T12:00:01Z'),
      ).h1,
    ).toBe(1);
  });

  it('propagates a list read error without writing any tab', () => {
    expect(write('2026-01-01T00:00:00Z')).toBe(true);
    const original = new Map(
      CONSOLE_LIST_TAB_NAMES.map((tab) => [tab, generatedAtOf(tab)]),
    );
    const queuedPath = path.join(
      outputDirectory,
      'example',
      'queued',
      'list.json',
    );
    const queuedContent = fs.readFileSync(queuedPath, 'utf8');
    fs.writeFileSync(queuedPath, `${queuedContent} `);
    const originalReadFileSync = fs.readFileSync;
    const readFileSync = jest
      .spyOn(fs, 'readFileSync')
      .mockImplementation((filePath) => {
        if (String(filePath).endsWith('/queued/list.json')) {
          throw Object.assign(new Error('permission denied'), {
            code: 'EACCES',
          });
        }
        return originalReadFileSync(filePath);
      });
    try {
      expect(() => write('2026-01-02T00:00:00Z')).toThrow('permission denied');
    } finally {
      readFileSync.mockRestore();
    }
    expect(fs.readFileSync(queuedPath, 'utf8')).toBe(`${queuedContent} `);
    for (const tab of CONSOLE_LIST_TAB_NAMES) {
      if (tab === 'queued') continue;
      expect(generatedAtOf(tab)).toBe(original.get(tab));
    }
  });

  it('overwrites a corrupt list file', () => {
    expect(write('2026-01-01T00:00:00Z')).toBe(true);
    const corruptPath = path.join(
      outputDirectory,
      'example',
      'queued',
      'list.json',
    );
    fs.writeFileSync(corruptPath, '{invalid');
    expect(write('2026-01-02T00:00:00Z')).toBe(true);
    expect(generatedAtOf('queued')).toBe('2026-01-02T00:00:00Z');
  });

  it('keeps an owner-moved item out of its source tab for a read that began before the move', () => {
    expect(write('2026-01-01T00:00:00Z', 'moved-item', true)).toBe(true);
    appendConsoleOwnerMove(outputDirectory, 'example', {
      projectItemId: 'moved-item',
      tabs: ['prs'],
      movedAtMs: Date.parse('2026-01-02T00:00:00Z'),
    });
    expect(write('2026-01-01T12:00:00Z', 'moved-item', true)).toBe(true);
    const filteredPrs = readConsoleTabListJson(
      path.join(outputDirectory, 'example', 'prs', 'list.json'),
    );
    if (filteredPrs === null || !Array.isArray(filteredPrs.items))
      throw new Error('invalid list');
    expect(
      filteredPrs.items.filter(isRecord).map((item) => item.itemId),
    ).not.toContain('moved-item');
    expect(write('2026-01-03T00:00:00Z', 'moved-item', true)).toBe(true);
    const currentPrs = readConsoleTabListJson(
      path.join(outputDirectory, 'example', 'prs', 'list.json'),
    );
    if (currentPrs === null || !Array.isArray(currentPrs.items))
      throw new Error('invalid list');
    expect(
      currentPrs.items.filter(isRecord).map((item) => item.itemId),
    ).toContain('moved-item');
  });
});
