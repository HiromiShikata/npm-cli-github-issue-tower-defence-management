import type { ConsoleChangeLog } from '../domain/consoleChangeLog';
import type { ConsoleChangeLogRepository } from './adapter-interface/consoleChangeLogRepository';
import { consoleChangeLogReadChangesAfter } from './consoleChangeLogReadChangesAfter';

const log: ConsoleChangeLog = {
  projectCode: 'project',
  retainedEntryLimit: 2,
  latestRevision: 5,
  entries: [
    { revision: 4, change: { kind: 'delete', projectItemId: 'item-1' } },
    { revision: 5, change: { kind: 'delete', projectItemId: 'item-2' } },
  ],
};

const createRepository = (
  loadedLog: ConsoleChangeLog | undefined,
  load: ConsoleChangeLogRepository['load'] = async () => loadedLog,
): ConsoleChangeLogRepository => ({ load, save: async () => undefined });

describe('consoleChangeLogReadChangesAfter', () => {
  it('returns each domain read result through the repository use case', async () => {
    const cases = [
      { cursorRevision: 5, expected: { kind: 'upToDate', latestRevision: 5 } },
      {
        cursorRevision: 3,
        expected: { kind: 'changes', latestRevision: 5, entries: log.entries },
      },
      {
        cursorRevision: 1,
        expected: {
          kind: 'fullResyncRequired',
          latestRevision: 5,
          reason: 'cursorOlderThanRetainedRange',
        },
      },
      { cursorRevision: -1, expected: { kind: 'invalidCursorRevision' } },
      { cursorRevision: 1.5, expected: { kind: 'invalidCursorRevision' } },
    ];
    for (const testCase of cases) {
      const repository = createRepository(log);
      await expect(
        consoleChangeLogReadChangesAfter({ changeLogRepository: repository })(
          'project',
          testCase.cursorRevision,
        ),
      ).resolves.toEqual(testCase.expected);
    }
  });

  it('returns unknownProject when no log is recorded', async () => {
    await expect(
      consoleChangeLogReadChangesAfter({
        changeLogRepository: createRepository(undefined),
      })('project', 0),
    ).resolves.toEqual({ kind: 'unknownProject' });
  });

  it('propagates a repository load failure', async () => {
    const error = new Error('load failed');
    const repository = createRepository(undefined, async () => {
      throw error;
    });
    await expect(
      consoleChangeLogReadChangesAfter({ changeLogRepository: repository })(
        'project',
        0,
      ),
    ).rejects.toBe(error);
  });
});
