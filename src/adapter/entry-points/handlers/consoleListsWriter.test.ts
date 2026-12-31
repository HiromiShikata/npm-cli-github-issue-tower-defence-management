import fs from 'fs';
import os from 'os';
import path from 'path';
import { mock } from 'jest-mock-extended';
import { Issue } from '../../../domain/entities/Issue';
import { FieldOption, Project } from '../../../domain/entities/Project';
import {
  buildConsoleDataResponse,
  parseConsoleDataRoute,
} from '../console/consoleDataDelivery';
import {
  CONSOLE_DONE_TAB_NAMES,
  readDoneProjectItemIds,
  recordDoneProjectItemId,
  recordDoneProjectItemIdAcrossTabs,
} from '../console/consoleDoneStore';
import {
  appendCloseEvent,
  countCloseEvents,
} from '../console/consoleCloseEventStore';
import {
  formatConsoleGeneratedAt,
  writeConsoleLists,
} from './consoleListsWriter';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isUnknownArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

const ASSIGNEE = 'owner-login';

const option = (
  id: string,
  name: string,
  color: FieldOption['color'],
): FieldOption => ({ id, name, color, description: '' });

const project: Project = {
  ...mock<Project>(),
  status: {
    name: 'Status',
    fieldId: 'status-field',
    statuses: [
      option('st-aw', 'Awaiting Workspace', 'BLUE'),
      option('st-aqc', 'Awaiting Owner', 'GREEN'),
    ],
  },
  story: {
    name: 'story',
    fieldId: 'story-field',
    databaseId: 2,
    stories: [option('s1', 'Story Alpha', 'BLUE')],
    workflowManagementStory: { id: 'wm', name: 'workflow management' },
  },
};

const makeIssue = (overrides: Partial<Issue>): Issue => ({
  ...mock<Issue>(),
  number: 1,
  title: 'Issue 1',
  nameWithOwner: 'demo/repo',
  url: 'https://github.com/demo/repo/issues/1',
  status: null,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  assignees: [ASSIGNEE],
  labels: [],
  body: 'should never be written',
  itemId: 'item-1',
  isPr: false,
  isClosed: false,
  createdAt: new Date('2026-06-13T08:18:45.000Z'),
  ...overrides,
});

describe('writeConsoleLists', () => {
  let outDir: string;

  beforeEach(() => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-out-'));
  });

  afterEach(() => {
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  const tabFile = (tab: string): string =>
    path.join(outDir, 'demo', tab, 'list.json');

  it('writes every console tab list.json file', () => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [makeIssue({ status: 'Todo by human' })],
      generatedAt: '2026-06-14T07:22:33Z',
    });

    for (const tab of [
      'workflow-blocker',
      'prs',
      'failed-preparation',
      'todo-by-human',
    ]) {
      expect(fs.existsSync(tabFile(tab))).toBe(true);
    }
  });

  it('writes workflow-blocker items matched by story name regardless of status or actionability', () => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [
        makeIssue({
          story: 'regular / WORKFLOW BLOCKER',
          status: 'Awaiting Owner',
          nextActionHour: 9,
        }),
        makeIssue({ story: 'Story Alpha', status: 'Unread' }),
      ],
      workflowBlockerStoryName: 'regular / WORKFLOW BLOCKER',
      generatedAt: '2026-06-14T07:22:33Z',
    });

    const raw: unknown = JSON.parse(
      fs.readFileSync(tabFile('workflow-blocker'), 'utf8'),
    );
    expect(isRecord(raw)).toBe(true);
    const items: unknown = isRecord(raw) ? raw.items : undefined;
    expect(isUnknownArray(items)).toBe(true);
    expect(isUnknownArray(items) ? items.length : 0).toBe(1);
  });

  it('writes an empty workflow-blocker list when no story name is configured', () => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [makeIssue({ story: 'regular / WORKFLOW BLOCKER' })],
      generatedAt: '2026-06-14T07:22:33Z',
    });

    const raw: unknown = JSON.parse(
      fs.readFileSync(tabFile('workflow-blocker'), 'utf8'),
    );
    const items: unknown = isRecord(raw) ? raw.items : undefined;
    expect(isUnknownArray(items) ? items.length : 0).toBe(0);
  });

  it('writes todo-by-human items selected by the Todo by human status', () => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [makeIssue({ status: 'Todo by human' })],
      generatedAt: '2026-06-14T07:22:33Z',
    });

    const raw: unknown = JSON.parse(
      fs.readFileSync(tabFile('todo-by-human'), 'utf8'),
    );
    expect(isRecord(raw)).toBe(true);
    const items: unknown = isRecord(raw) ? raw.items : undefined;
    expect(isUnknownArray(items)).toBe(true);
    expect(isUnknownArray(items) ? items.length : 0).toBe(1);
  });

  it('writes items with no body field', () => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [makeIssue({ status: 'Todo by human' })],
      generatedAt: '2026-06-14T07:22:33Z',
    });

    const raw: unknown = JSON.parse(
      fs.readFileSync(tabFile('todo-by-human'), 'utf8'),
    );
    expect(isRecord(raw)).toBe(true);
    const items: unknown = isRecord(raw) ? raw.items : undefined;
    expect(isUnknownArray(items)).toBe(true);
    const firstItem: unknown = isUnknownArray(items) ? items[0] : undefined;
    expect(isRecord(firstItem)).toBe(true);
    expect(firstItem).not.toHaveProperty('body');
  });

  it('does not leave a temp file behind after writing', () => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [],
      generatedAt: '2026-06-14T07:22:33Z',
    });
    expect(fs.existsSync(`${tabFile('prs')}.tmp`)).toBe(false);
  });

  it('uses a hard link for each existing list backup and removes it after success', () => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [],
      generatedAt: '2026-06-14T07:22:33Z',
    });
    const originalLink = fs.linkSync;
    const linkedInodes: Array<[number, number]> = [];
    const link = jest.spyOn(fs, 'linkSync').mockImplementation((src, dest) => {
      originalLink(src, dest);
      linkedInodes.push([fs.statSync(src).ino, fs.statSync(dest).ino]);
    });

    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [],
      generatedAt: '2026-06-14T07:22:34Z',
    });

    expect(link).toHaveBeenCalled();
    expect(linkedInodes.length).toBeGreaterThan(0);
    expect(
      linkedInodes.every(
        ([sourceInode, backupInode]) => sourceInode === backupInode,
      ),
    ).toBe(true);
    for (const tab of [
      'workflow-blocker',
      'prs',
      'failed-preparation',
      'todo-by-human',
    ]) {
      expect(fs.existsSync(`${tabFile(tab)}.bak.${process.pid}`)).toBe(false);
    }
    link.mockRestore();
  });

  it('falls back to copying a list backup when hard links are unavailable', () => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [],
      generatedAt: '2026-06-14T07:22:33Z',
    });
    const originalCopy = fs.copyFileSync;
    const copiedContents: Array<[string, string]> = [];
    const copy = jest.spyOn(fs, 'copyFileSync');
    const link = jest.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' });
    });
    copy.mockImplementation((src, dest, mode) => {
      originalCopy(src, dest, mode);
      copiedContents.push([
        fs.readFileSync(src, 'utf8'),
        fs.readFileSync(dest, 'utf8'),
      ]);
    });

    expect(() =>
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [],
        generatedAt: '2026-06-14T07:22:34Z',
      }),
    ).not.toThrow();

    expect(link).toHaveBeenCalled();
    expect(copy).toHaveBeenCalled();
    expect(copiedContents.length).toBeGreaterThan(0);
    expect(copiedContents.every(([source, backup]) => source === backup)).toBe(
      true,
    );
    link.mockRestore();
    copy.mockRestore();
  });

  it('restores every previous list and removes process files when a rename fails', () => {
    const tabs = [
      'todo-by-human',
      'workflow-blocker',
      'prs',
      'failed-preparation',
      'queued',
      'stories',
    ];
    const previousContents = new Map(
      tabs.map((tab) => {
        const content = `previous ${tab}`;
        fs.mkdirSync(path.dirname(tabFile(tab)), { recursive: true });
        fs.writeFileSync(tabFile(tab), content);
        return [tab, content];
      }),
    );
    const originalRename = fs.renameSync;
    let renameCount = 0;
    const rename = jest
      .spyOn(fs, 'renameSync')
      .mockImplementation((from, to) => {
        renameCount += 1;
        if (renameCount === 2) throw new Error('rename failed');
        originalRename(from, to);
      });

    expect(() =>
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [],
        generatedAt: '2026-06-14T07:22:34Z',
      }),
    ).toThrow('rename failed');

    for (const tab of tabs) {
      expect(fs.readFileSync(tabFile(tab), 'utf8')).toBe(
        previousContents.get(tab),
      );
      expect(fs.existsSync(`${tabFile(tab)}.tmp.${process.pid}`)).toBe(false);
      expect(fs.existsSync(`${tabFile(tab)}.bak.${process.pid}`)).toBe(false);
    }
    rename.mockRestore();
  });

  it('writes successfully when the copy fallback reports a missing original file', () => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [],
      generatedAt: '2026-06-14T07:22:33Z',
    });
    const link = jest.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw Object.assign(new Error('link unavailable'), { code: 'EXDEV' });
    });
    const copy = jest.spyOn(fs, 'copyFileSync').mockImplementation(() => {
      throw Object.assign(new Error('original missing'), { code: 'ENOENT' });
    });

    expect(() =>
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [],
        generatedAt: '2026-06-14T07:22:34Z',
      }),
    ).not.toThrow();
    expect(copy).toHaveBeenCalled();
    expect(fs.existsSync(tabFile('prs'))).toBe(true);
    link.mockRestore();
    copy.mockRestore();
  });

  it('propagates a non-ENOENT copy fallback failure without changing lists', () => {
    const tabs = [
      'todo-by-human',
      'workflow-blocker',
      'prs',
      'failed-preparation',
      'queued',
      'stories',
    ];
    const previousContents = new Map(
      tabs.map((tab) => {
        const content = `previous ${tab}`;
        fs.mkdirSync(path.dirname(tabFile(tab)), { recursive: true });
        fs.writeFileSync(tabFile(tab), content);
        return [tab, content];
      }),
    );
    const link = jest.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw Object.assign(new Error('link unavailable'), { code: 'EXDEV' });
    });
    const copyError = Object.assign(new Error('copy denied'), {
      code: 'EACCES',
    });
    const copy = jest.spyOn(fs, 'copyFileSync').mockImplementation(() => {
      throw copyError;
    });

    expect(() =>
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [],
        generatedAt: '2026-06-14T07:22:34Z',
      }),
    ).toThrow(copyError);
    expect(copy).toHaveBeenCalled();
    for (const tab of tabs) {
      expect(fs.readFileSync(tabFile(tab), 'utf8')).toBe(
        previousContents.get(tab),
      );
      expect(fs.existsSync(`${tabFile(tab)}.tmp.${process.pid}`)).toBe(false);
      expect(fs.existsSync(`${tabFile(tab)}.bak.${process.pid}`)).toBe(false);
    }
    link.mockRestore();
    copy.mockRestore();
  });

  it('replaces a stale backup left at the process-specific path', () => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [],
      generatedAt: '2026-06-14T07:22:33Z',
    });
    const backupPath = `${tabFile('prs')}.bak.${process.pid}`;
    fs.writeFileSync(backupPath, 'stale backup');
    const link = jest.spyOn(fs, 'linkSync');

    expect(() =>
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [],
        generatedAt: '2026-06-14T07:22:34Z',
      }),
    ).not.toThrow();

    expect(link).toHaveBeenCalled();
    expect(fs.existsSync(backupPath)).toBe(false);
    link.mockRestore();
  });

  it('does not overwrite a .tmp file left by a concurrent process', () => {
    const concurrentTmpPath = `${tabFile('prs')}.tmp`;
    const sentinelContent = '{"sentinel": true}';
    fs.mkdirSync(path.dirname(concurrentTmpPath), { recursive: true });
    fs.writeFileSync(concurrentTmpPath, sentinelContent);

    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [],
      generatedAt: '2026-06-14T07:22:33Z',
    });

    expect(fs.existsSync(concurrentTmpPath)).toBe(true);
    expect(fs.readFileSync(concurrentTmpPath, 'utf-8')).toBe(sentinelContent);
  });

  it('is a no-op when consoleDataOutputDir is unset', () => {
    writeConsoleLists({
      consoleDataOutputDir: undefined,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [makeIssue({ status: 'Todo by human' })],
    });
    expect(fs.readdirSync(outDir)).toHaveLength(0);
  });

  it('is a no-op when pjcode is unset', () => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: '',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [makeIssue({ status: 'Todo by human' })],
    });
    expect(fs.readdirSync(outDir)).toHaveLength(0);
  });

  it('is a no-op when assigneeLogin is unset', () => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: null,
      project,
      issues: [makeIssue({ status: 'Todo by human' })],
    });
    expect(fs.readdirSync(outDir)).toHaveLength(0);
  });

  const regenerateTodoByHuman = (): void => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [makeIssue({ status: 'Todo by human', itemId: 'item-1' })],
      generatedAt: '2026-06-14T07:22:33Z',
    });
  };

  const todoByHumanServedItemCount = (): number => {
    const route = parseConsoleDataRoute(
      'projects/demo/todo-by-human/list.json',
    );
    if (route === null) {
      throw new Error('route should not be null');
    }
    const response = buildConsoleDataResponse(outDir, route);
    const body: unknown = JSON.parse(response.body);
    const items: unknown = isRecord(body) ? body.items : undefined;
    return isUnknownArray(items) ? items.length : 0;
  };

  it('resets the done file of every tab to an empty record on regeneration', () => {
    regenerateTodoByHuman();

    for (const tab of CONSOLE_DONE_TAB_NAMES) {
      const doneFile = path.join(outDir, 'demo', tab, '.done.json');
      expect(fs.existsSync(doneFile)).toBe(true);
      const raw: unknown = JSON.parse(fs.readFileSync(doneFile, 'utf8'));
      expect(raw).toEqual({ projectItemIds: [] });
    }
  });

  it('clears a pre-existing accumulated done file on regeneration', () => {
    for (const id of ['PVTI_1', 'PVTI_2', 'PVTI_3']) {
      recordDoneProjectItemId(outDir, 'demo', 'todo-by-human', id);
    }
    expect(
      readDoneProjectItemIds(outDir, 'demo', 'todo-by-human'),
    ).toHaveLength(3);

    regenerateTodoByHuman();

    expect(readDoneProjectItemIds(outDir, 'demo', 'todo-by-human')).toEqual([]);
  });

  it('serves the full list after regeneration despite a prior accumulated done record', () => {
    recordDoneProjectItemId(outDir, 'demo', 'todo-by-human', 'item-1');

    regenerateTodoByHuman();

    expect(todoByHumanServedItemCount()).toBe(1);
  });

  it('serves an item regardless of a done record accumulated between regenerations', () => {
    regenerateTodoByHuman();
    expect(todoByHumanServedItemCount()).toBe(1);

    recordDoneProjectItemId(outDir, 'demo', 'todo-by-human', 'item-1');
    expect(todoByHumanServedItemCount()).toBe(1);

    regenerateTodoByHuman();
    expect(todoByHumanServedItemCount()).toBe(1);
  });

  describe('close event recording for automatically closed items', () => {
    const nowMs = 1_700_000_000_000;

    it('records one close event per item that was listed open in the previous write but is now closed', () => {
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: false,
          }),
          makeIssue({
            itemId: 'item-2',
            status: 'Todo by human',
            isClosed: false,
          }),
        ],
        generatedAt: '2026-06-14T07:22:33Z',
        nowMs,
      });

      expect(countCloseEvents(outDir, 'demo', nowMs + 60_000)).toEqual({
        h1: 0,
        h3: 0,
        h5: 0,
      });

      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: true,
          }),
          makeIssue({
            itemId: 'item-2',
            status: 'Todo by human',
            isClosed: true,
          }),
        ],
        generatedAt: '2026-06-14T07:22:34Z',
        nowMs: nowMs + 60_000,
      });

      expect(countCloseEvents(outDir, 'demo', nowMs + 60_000)).toEqual({
        h1: 2,
        h3: 1,
        h5: 0,
      });
    });

    it('does not double-count items that remain closed across two consecutive writes', () => {
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: false,
          }),
        ],
        generatedAt: '2026-06-14T07:22:33Z',
        nowMs,
      });

      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: true,
          }),
        ],
        generatedAt: '2026-06-14T07:22:34Z',
        nowMs: nowMs + 60_000,
      });

      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: true,
          }),
        ],
        generatedAt: '2026-06-14T07:22:35Z',
        nowMs: nowMs + 120_000,
      });

      expect(countCloseEvents(outDir, 'demo', nowMs + 120_000).h1).toBe(1);
    });

    it('does not record a close event when an item is already absent from the previous tab list', () => {
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: true,
          }),
        ],
        generatedAt: '2026-06-14T07:22:33Z',
        nowMs,
      });

      expect(countCloseEvents(outDir, 'demo', nowMs).h1).toBe(0);
    });

    it('counts an item appearing in multiple tabs only once', () => {
      const projectWithBlocker = {
        ...project,
      };
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project: projectWithBlocker,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            story: 'regular / WORKFLOW BLOCKER',
            isClosed: false,
          }),
        ],
        workflowBlockerStoryName: 'regular / WORKFLOW BLOCKER',
        generatedAt: '2026-06-14T07:22:33Z',
        nowMs,
      });

      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project: projectWithBlocker,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            story: 'regular / WORKFLOW BLOCKER',
            isClosed: true,
          }),
        ],
        workflowBlockerStoryName: 'regular / WORKFLOW BLOCKER',
        generatedAt: '2026-06-14T07:22:34Z',
        nowMs: nowMs + 60_000,
      });

      expect(countCloseEvents(outDir, 'demo', nowMs + 60_000).h1).toBe(1);
    });

    it('does not double-count a manually-closed item already recorded in .done.json', () => {
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: false,
          }),
        ],
        generatedAt: '2026-06-14T07:22:33Z',
        nowMs,
      });

      appendCloseEvent(outDir, 'demo', nowMs + 30_000);
      recordDoneProjectItemIdAcrossTabs(outDir, 'demo', 'item-1');

      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: true,
          }),
        ],
        generatedAt: '2026-06-14T07:22:34Z',
        nowMs: nowMs + 60_000,
      });

      expect(countCloseEvents(outDir, 'demo', nowMs + 60_000).h1).toBe(1);
    });
  });

  describe('concurrent write lock guard', () => {
    const nowMs = 1_700_000_000_000;
    const lockFilePath = (): string =>
      path.join(outDir, 'demo', '.console-list-write.lock');

    it('records close events exactly once when a concurrent call holds the lock', () => {
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: false,
          }),
        ],
        generatedAt: '2026-06-14T07:22:33Z',
        nowMs,
      });
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: true,
          }),
        ],
        generatedAt: '2026-06-14T07:22:34Z',
        nowMs: nowMs + 100,
      });
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: false,
          }),
        ],
        generatedAt: '2026-06-14T07:22:35Z',
        nowMs: nowMs + 200,
      });
      fs.writeFileSync(lockFilePath(), '');
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: true,
          }),
        ],
        generatedAt: '2026-06-14T07:22:36Z',
        nowMs: nowMs + 300,
      });
      fs.unlinkSync(lockFilePath());
      expect(countCloseEvents(outDir, 'demo', nowMs + 400).h1).toBe(1);
    });

    it('writes list files even when the lock is already held', () => {
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: false,
          }),
        ],
        generatedAt: '2026-06-14T07:22:33Z',
        nowMs,
      });
      fs.writeFileSync(lockFilePath(), '');
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: true,
          }),
        ],
        generatedAt: '2026-06-14T07:22:34Z',
        nowMs: nowMs + 1000,
      });
      expect(
        fs.existsSync(path.join(outDir, 'demo', 'todo-by-human', 'list.json')),
      ).toBe(true);
      expect(countCloseEvents(outDir, 'demo', nowMs + 2000).h1).toBe(0);
      fs.unlinkSync(lockFilePath());
    });

    it('deletes a stale lock and retries acquisition', () => {
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: false,
          }),
        ],
        generatedAt: '2026-06-14T07:22:33Z',
        nowMs,
      });
      fs.writeFileSync(lockFilePath(), '');
      fs.utimesSync(lockFilePath(), new Date(0), new Date(0));
      writeConsoleLists({
        consoleDataOutputDir: outDir,
        pjcode: 'demo',
        assigneeLogin: ASSIGNEE,
        project,
        issues: [
          makeIssue({
            itemId: 'item-1',
            status: 'Todo by human',
            isClosed: true,
          }),
        ],
        generatedAt: '2026-06-14T07:22:34Z',
        nowMs: nowMs + 1000,
      });
      expect(countCloseEvents(outDir, 'demo', nowMs + 2000).h1).toBe(1);
      expect(fs.existsSync(lockFilePath())).toBe(false);
    });
  });
});

describe('formatConsoleGeneratedAt', () => {
  it('keeps milliseconds and the trailing Z', () => {
    expect(formatConsoleGeneratedAt(new Date('2026-06-14T07:22:33.456Z'))).toBe(
      '2026-06-14T07:22:33.456Z',
    );
  });
});

describe('writeConsoleLists consoleVisibleAssigneeLogins', () => {
  let outDir: string;
  const OTHER_LOGIN = 'other-login';
  const WORKFLOW_BLOCKER_STORY = 'regular / WORKFLOW BLOCKER';

  beforeEach(() => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-visible-out-'));
  });

  afterEach(() => {
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  const readJsonUrls = (
    filePath: string,
    key: 'items' | 'stories',
  ): string[] => {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (!isRecord(parsed) || !isUnknownArray(parsed[key])) return [];
    return parsed[key].flatMap((entry) => {
      if (!isRecord(entry)) return [];
      if (key === 'items') return [String(entry.url)];
      const items: unknown = entry.items;
      return isUnknownArray(items)
        ? items.map((item) => (isRecord(item) ? String(item.url) : ''))
        : [];
    });
  };

  const writeWith = (
    visibleAssigneeLogins: string[] | null | undefined,
    issues: Issue[],
  ): void => {
    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues,
      workflowBlockerStoryName: WORKFLOW_BLOCKER_STORY,
      generatedAt: '2026-06-14T07:22:33Z',
      consoleVisibleAssigneeLogins: visibleAssigneeLogins,
    });
  };

  const sharedFixtures = (): Issue[] => [
    makeIssue({
      url: 'https://github.com/demo/repo/issues/101',
      story: WORKFLOW_BLOCKER_STORY,
      storyOptionId: 's1',
      assignees: [ASSIGNEE],
    }),
    makeIssue({
      url: 'https://github.com/demo/repo/issues/102',
      story: WORKFLOW_BLOCKER_STORY,
      storyOptionId: 's1',
      assignees: [OTHER_LOGIN],
    }),
  ];

  it('lists only items assigned to a visible login in workflow-blocker and stories', () => {
    writeWith([ASSIGNEE], sharedFixtures());
    expect(
      readJsonUrls(
        path.join(outDir, 'demo', 'workflow-blocker', 'list.json'),
        'items',
      ),
    ).toEqual(['https://github.com/demo/repo/issues/101']);
    expect(
      readJsonUrls(
        path.join(outDir, 'demo', 'stories', 'list.json'),
        'stories',
      ),
    ).toEqual(['https://github.com/demo/repo/issues/101']);
  });

  const NO_LOGINS: string[] = [];
  it.each([
    { name: 'absent', value: undefined },
    { name: 'null', value: null },
    { name: 'an empty list', value: NO_LOGINS },
  ])(
    'lists items of every assignee when consoleVisibleAssigneeLogins is $name',
    ({ value }) => {
      writeWith(value, sharedFixtures());
      expect(
        readJsonUrls(
          path.join(outDir, 'demo', 'workflow-blocker', 'list.json'),
          'items',
        ),
      ).toEqual([
        'https://github.com/demo/repo/issues/101',
        'https://github.com/demo/repo/issues/102',
      ]);
    },
  );
});
