import {
  ConsoleV2StoredRecordError,
  isConsoleChangeLog,
  isConsoleOperationLedger,
  isConsoleProjectItemList,
  parseStoredRecordJson,
} from './consoleV2StoredRecord';

const projectItem = {
  projectItemId: 'item-1',
  kind: 'Issue' as const,
  number: 1,
  title: 'Title',
  status: 'Todo',
  storyOptionId: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: '2026-12-24T00:00:00.000Z',
  isClosed: false,
  assigneeLogins: [],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
};

const changeLog = {
  projectCode: 'UMINO-1',
  retainedEntryLimit: 2,
  latestRevision: 1,
  entries: [
    { revision: 1, change: { kind: 'upsert' as const, projectItem } },
    {
      revision: 2,
      change: { kind: 'delete' as const, projectItemId: 'item-2' },
    },
  ],
};

const operationLedger = {
  entries: [
    {
      operation: {
        operationId: 'operation-1',
        kind: 'Status' as const,
        projectItemId: 'item-1',
      },
      outcome: {
        kind: 'rejected' as const,
        reason: 'projectItemNotFound' as const,
      },
    },
  ],
};

describe('parseStoredRecordJson', () => {
  it('parses valid JSON', () => {
    expect(
      parseStoredRecordJson('/tmp/record.json', JSON.stringify(changeLog)),
    ).toEqual(changeLog);
  });

  it('maps invalid JSON to ConsoleV2StoredRecordError with the file path', () => {
    expect(() => parseStoredRecordJson('/tmp/record.json', '{')).toThrow(
      ConsoleV2StoredRecordError,
    );
    try {
      parseStoredRecordJson('/tmp/record.json', '{');
    } catch (thrown: unknown) {
      expect(thrown).toBeInstanceOf(ConsoleV2StoredRecordError);
      expect(thrown).toMatchObject({ filePath: '/tmp/record.json' });
    }
  });
});

describe('stored record guards', () => {
  it('accepts valid change logs, ledgers, and project item lists', () => {
    expect(isConsoleChangeLog(changeLog)).toBe(true);
    expect(isConsoleOperationLedger(operationLedger)).toBe(true);
    expect(isConsoleProjectItemList([projectItem])).toBe(true);
  });

  it('rejects schema mismatches', () => {
    const cases: unknown[] = [
      { ...changeLog, retainedEntryLimit: 0 },
      {
        ...changeLog,
        entries: [{ revision: 0, change: changeLog.entries[0].change }],
      },
      {
        ...operationLedger,
        entries: [
          {
            ...operationLedger.entries[0],
            operation: {
              ...operationLedger.entries[0].operation,
              kind: 'Unknown',
            },
          },
        ],
      },
      [{ ...projectItem, kind: 'Unknown' }],
      [{ ...projectItem, number: 1.5 }],
    ];

    expect(isConsoleChangeLog(cases[0])).toBe(false);
    expect(isConsoleChangeLog(cases[1])).toBe(false);
    expect(isConsoleOperationLedger(cases[2])).toBe(false);
    expect(isConsoleProjectItemList(cases[3])).toBe(false);
    expect(isConsoleProjectItemList(cases[4])).toBe(false);
  });
});
