import type { ConsoleChange, ConsoleChangeLog } from './consoleChangeLog';
import type { ConsoleProjectItem } from './consoleProjectItem';
import {
  consoleChangeLogAppend,
  consoleChangeLogCreate,
  consoleChangeLogReadAfter,
} from './consoleChangeLog';

const projectItem: ConsoleProjectItem = {
  projectItemId: 'item-1',
  kind: 'Issue',
  number: 1,
  title: 'Title',
  status: 'Todo',
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: '2026-12-24T00:00:00Z',
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
};

const upsertChange: ConsoleChange = { kind: 'upsert', projectItem };
const deleteChange: ConsoleChange = { kind: 'delete', projectItemId: 'item-1' };

describe('consoleChangeLogCreate', () => {
  it('returns each creation result required by the contract', () => {
    const cases = [
      {
        input: { projectCode: '', retainedEntryLimit: 1 },
        expected: { kind: 'emptyProjectCode' },
      },
      {
        input: { projectCode: '   ', retainedEntryLimit: 1 },
        expected: { kind: 'emptyProjectCode' },
      },
      {
        input: { projectCode: 'project', retainedEntryLimit: 0 },
        expected: { kind: 'invalidRetainedEntryLimit' },
      },
      {
        input: { projectCode: 'project', retainedEntryLimit: 1.5 },
        expected: { kind: 'invalidRetainedEntryLimit' },
      },
      {
        input: { projectCode: 'project', retainedEntryLimit: 2 },
        expected: {
          kind: 'created',
          log: {
            projectCode: 'project',
            retainedEntryLimit: 2,
            latestRevision: 0,
            entries: [],
          },
        },
      },
    ];

    for (const testCase of cases) {
      expect(
        consoleChangeLogCreate(
          testCase.input.projectCode,
          testCase.input.retainedEntryLimit,
        ),
      ).toEqual(testCase.expected);
    }
  });
});

describe('consoleChangeLogAppend', () => {
  it('appends ordered revisions, retains newest entries, and preserves the input log', () => {
    const changes: ConsoleChange[] = [];
    const cases = [
      {
        log: {
          projectCode: 'project',
          retainedEntryLimit: 3,
          latestRevision: 4,
          entries: [],
        },
        changes,
        expected: {
          projectCode: 'project',
          retainedEntryLimit: 3,
          latestRevision: 4,
          entries: [],
        },
      },
      {
        log: {
          projectCode: 'project',
          retainedEntryLimit: 3,
          latestRevision: 4,
          entries: [],
        },
        changes: [upsertChange, deleteChange],
        expected: {
          projectCode: 'project',
          retainedEntryLimit: 3,
          latestRevision: 6,
          entries: [
            { revision: 5, change: upsertChange },
            { revision: 6, change: deleteChange },
          ],
        },
      },
      {
        log: {
          projectCode: 'project',
          retainedEntryLimit: 2,
          latestRevision: 3,
          entries: [
            { revision: 2, change: deleteChange },
            { revision: 3, change: upsertChange },
          ],
        },
        changes: [deleteChange, upsertChange],
        expected: {
          projectCode: 'project',
          retainedEntryLimit: 2,
          latestRevision: 5,
          entries: [
            { revision: 4, change: deleteChange },
            { revision: 5, change: upsertChange },
          ],
        },
      },
    ];

    for (const testCase of cases) {
      const inputLog: ConsoleChangeLog = structuredClone(testCase.log);
      const originalLog = structuredClone(inputLog);
      expect(consoleChangeLogAppend(inputLog, testCase.changes)).toEqual(
        testCase.expected,
      );
      expect(inputLog).toEqual(originalLog);
    }
  });
});

describe('consoleChangeLogReadAfter', () => {
  it('returns cursor validation, resync, and incremental results', () => {
    const log: ConsoleChangeLog = {
      projectCode: 'project',
      retainedEntryLimit: 2,
      latestRevision: 5,
      entries: [
        { revision: 4, change: upsertChange },
        { revision: 5, change: deleteChange },
      ],
    };
    const cases = [
      { cursor: -1, expected: { kind: 'invalidCursorRevision' } },
      { cursor: 1.5, expected: { kind: 'invalidCursorRevision' } },
      {
        cursor: 6,
        expected: {
          kind: 'fullResyncRequired',
          latestRevision: 5,
          reason: 'cursorAheadOfLatestRevision',
        },
      },
      { cursor: 5, expected: { kind: 'upToDate', latestRevision: 5 } },
      {
        cursor: 1,
        expected: {
          kind: 'fullResyncRequired',
          latestRevision: 5,
          reason: 'cursorOlderThanRetainedRange',
        },
      },
      {
        cursor: 3,
        expected: {
          kind: 'changes',
          latestRevision: 5,
          entries: log.entries,
        },
      },
      {
        cursor: 4,
        expected: {
          kind: 'changes',
          latestRevision: 5,
          entries: [log.entries[1]],
        },
      },
    ];

    for (const testCase of cases) {
      expect(consoleChangeLogReadAfter(log, testCase.cursor)).toEqual(
        testCase.expected,
      );
    }
  });

  it('treats an empty retained range as starting at latestRevision plus one', () => {
    const log: ConsoleChangeLog = {
      projectCode: 'project',
      retainedEntryLimit: 2,
      latestRevision: 3,
      entries: [],
    };

    expect(consoleChangeLogReadAfter(log, 1)).toEqual({
      kind: 'fullResyncRequired',
      latestRevision: 3,
      reason: 'cursorOlderThanRetainedRange',
    });
    expect(consoleChangeLogReadAfter(log, 2)).toEqual({
      kind: 'changes',
      latestRevision: 3,
      entries: [],
    });
  });
});
