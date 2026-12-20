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
import {
  selectConsoleSyncDelta,
  type ConsoleSyncPayload,
} from '../console/consoleSyncPayload';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isUnknownArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

const isConsoleSyncPayload = (value: unknown): value is ConsoleSyncPayload => {
  if (!isRecord(value) || typeof value.revision !== 'number') return false;
  if (
    value.schemaVersion !== 1 ||
    typeof value.pjcode !== 'string' ||
    typeof value.syncedAt !== 'string' ||
    (value.sinceRevision !== null && typeof value.sinceRevision !== 'number') ||
    !isRecord(value.lists) ||
    !isUnknownArray(value.details) ||
    !value.details.every(
      (detail) =>
        isRecord(detail) &&
        typeof detail.revision === 'number' &&
        typeof detail.projectItemId === 'string',
    ) ||
    !isUnknownArray(value.detailProjectItemIds) ||
    !value.detailProjectItemIds.every((id) => typeof id === 'string') ||
    !isRecord(value.completeness) ||
    typeof value.completeness.itemCount !== 'number' ||
    typeof value.completeness.commentsCompleteCount !== 'number'
  ) {
    return false;
  }
  return true;
};

const expectNumber: (value: unknown) => asserts value is number = (value) => {
  expect(typeof value).toBe('number');
  if (typeof value !== 'number') throw new Error('expected a number');
};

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

  it('keeps the pull request information of the previous sync when a later write brings none, and replaces it when a write brings new information', () => {
    const prUrl = 'https://github.com/demo/repo/pull/7';
    const issues = [
      makeIssue({
        url: prUrl,
        number: 7,
        isPr: true,
        status: 'Awaiting Owner',
        itemId: 'item-pr',
        closingIssueReferenceUrls: [],
        plainCrossRepoIssueReferenceUrls: [],
      }),
    ];
    const syncPath = path.join(outDir, 'demo', 'sync.json');
    const readInfo = (): unknown => {
      const raw: unknown = JSON.parse(fs.readFileSync(syncPath, 'utf8'));
      if (!isRecord(raw) || !isUnknownArray(raw.details)) return undefined;
      const detail: unknown = raw.details[0];
      return isRecord(detail) && isRecord(detail.pullRequests)
        ? detail.pullRequests[prUrl]
        : undefined;
    };
    const base = {
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues,
      generatedAt: '2026-06-14T07:22:33Z',
    };
    writeConsoleLists({
      ...base,
      pullRequestInfoByUrl: {
        [prUrl]: {
          files: { files: [] },
          commits: { commits: [] },
          status: null,
        },
      },
    });
    expect(readInfo()).toEqual({
      files: { files: [] },
      commits: { commits: [] },
      status: null,
    });
    writeConsoleLists({ ...base, generatedAt: '2026-06-14T07:30:00Z' });
    expect(readInfo()).toEqual({
      files: { files: [] },
      commits: { commits: [] },
      status: null,
    });
    writeConsoleLists({
      ...base,
      generatedAt: '2026-06-14T07:40:00Z',
      pullRequestInfoByUrl: {
        [prUrl]: {
          files: { files: [{ path: 'a.ts' }] },
          commits: { commits: [] },
          status: null,
        },
      },
    });
    expect(readInfo()).toEqual({
      files: { files: [{ path: 'a.ts' }] },
      commits: { commits: [] },
      status: null,
    });
  });

  it('increments sync revisions while preserving unchanged detail revisions', () => {
    const base = {
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [makeIssue({ status: 'Awaiting Owner' })],
      generatedAt: '2026-06-14T07:22:33Z',
      nowMs: 1_000,
    };
    const readSync = (): Record<string, unknown> => {
      const raw: unknown = JSON.parse(
        fs.readFileSync(path.join(outDir, 'demo', 'sync.json'), 'utf8'),
      );
      if (!isRecord(raw)) throw new Error('expected a sync record');
      return raw;
    };
    const detailRevision = (): unknown => {
      const details = readSync().details;
      return Array.isArray(details) && isRecord(details[0])
        ? details[0].revision
        : undefined;
    };

    writeConsoleLists(base);
    expect(readSync().revision).toBe(1_000);
    expect(detailRevision()).toBe(1_000);
    writeConsoleLists({
      ...base,
      generatedAt: '2026-06-14T07:30:00Z',
      nowMs: 2_000,
    });
    expect(readSync().revision).toBe(2_000);
    expect(detailRevision()).toBe(1_000);
  });

  it('writes warmed related pull request urls to the task sync detail', () => {
    const taskUrl = 'https://github.com/demo/repo/issues/1';
    const pullRequestUrl = 'https://github.com/demo/repo/pull/508';
    const syncPath = path.join(outDir, 'demo', 'sync.json');

    writeConsoleLists({
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [makeIssue({ status: 'Awaiting Owner', url: taskUrl })],
      generatedAt: '2026-06-14T07:22:33Z',
      relatedOpenPullRequestUrlsByIssueUrl: {
        [taskUrl]: [pullRequestUrl],
      },
    });

    const raw: unknown = JSON.parse(fs.readFileSync(syncPath, 'utf8'));
    const details: unknown = isRecord(raw) ? raw.details : undefined;
    const detail = isUnknownArray(details)
      ? details.find(
          (candidate) => isRecord(candidate) && candidate.url === taskUrl,
        )
      : undefined;
    expect(
      isRecord(detail) ? detail.relatedOpenPullRequestUrls : undefined,
    ).toEqual([pullRequestUrl]);
  });

  it('resets to a revision newer than the previous one when sync.json is deleted', () => {
    const base = {
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [makeIssue({ status: 'Awaiting Owner' })],
      generatedAt: '2026-06-14T07:22:33Z',
    };
    const syncPath = path.join(outDir, 'demo', 'sync.json');
    const readSync = (): Record<string, unknown> => {
      const raw: unknown = JSON.parse(fs.readFileSync(syncPath, 'utf8'));
      if (!isRecord(raw)) throw new Error('expected a sync record');
      return raw;
    };

    writeConsoleLists({ ...base, nowMs: 1_700_000_000_000 });
    const previousRevision = readSync().revision;
    expectNumber(previousRevision);
    fs.rmSync(syncPath);

    const resetNowMs = Date.now();
    writeConsoleLists({
      ...base,
      nowMs: resetNowMs,
      generatedAt: '2026-06-14T07:30:00Z',
    });
    const resetPayload: unknown = readSync();
    if (!isConsoleSyncPayload(resetPayload)) {
      throw new Error('expected a console sync payload');
    }
    const resetRevision = resetPayload.revision;
    expectNumber(resetRevision);
    expect(resetRevision).toBeGreaterThan(previousRevision);
    expect(
      Array.isArray(resetPayload.details)
        ? resetPayload.details.every(
            (detail) => isRecord(detail) && detail.revision === resetRevision,
          )
        : false,
    ).toBe(true);
    expect(
      selectConsoleSyncDelta(resetPayload, previousRevision).details,
    ).toEqual(resetPayload.details);
  });

  it('uses the sidecar revision after sync.json is deleted', () => {
    const base = {
      consoleDataOutputDir: outDir,
      pjcode: 'demo',
      assigneeLogin: ASSIGNEE,
      project,
      issues: [makeIssue({ status: 'Awaiting Owner' })],
      generatedAt: '2026-06-14T07:22:33Z',
      nowMs: 1_000,
    };
    const syncPath = path.join(outDir, 'demo', 'sync.json');
    const readSync = (): ConsoleSyncPayload => {
      const raw: unknown = JSON.parse(fs.readFileSync(syncPath, 'utf8'));
      if (!isConsoleSyncPayload(raw)) {
        throw new Error('expected a console sync payload');
      }
      return raw;
    };

    writeConsoleLists(base);
    writeConsoleLists({
      ...base,
      generatedAt: '2026-06-14T07:30:00Z',
      nowMs: 2_000,
    });
    expect(readSync().revision).toBe(2_000);
    fs.rmSync(syncPath);

    writeConsoleLists({
      ...base,
      generatedAt: '2026-06-14T07:40:00Z',
      nowMs: 3_000,
    });
    const payload = readSync();
    expect(payload.revision).toBe(3_000);
    expect(payload.details.every((detail) => detail.revision === 3_000)).toBe(
      true,
    );
    expect(selectConsoleSyncDelta(payload, 2_000).details).toEqual(
      payload.details,
    );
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
        h3: 2,
        h5: 2,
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
  it('strips milliseconds and keeps the trailing Z', () => {
    expect(formatConsoleGeneratedAt(new Date('2026-06-14T07:22:33.456Z'))).toBe(
      '2026-06-14T07:22:33Z',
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
