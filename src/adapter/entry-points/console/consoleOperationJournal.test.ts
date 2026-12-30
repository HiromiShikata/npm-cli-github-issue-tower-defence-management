import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  createConsoleOperationJournal,
  type ConsoleOperationStep,
} from './consoleOperationJournal';

describe('console operation journal', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-operation-journal-'),
    );
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  test('persists accepted operations and orders them by acceptance time then sequence', () => {
    const journal = createConsoleOperationJournal(directory);
    const later = journal.accept({
      actionId: 'later',
      requestPath: '/api/comment',
      body: { body: 'later' },
      acceptedAtMs: 20,
    });
    const earlier = journal.accept({
      actionId: 'earlier',
      requestPath: '/api/comment',
      body: { body: 'earlier' },
      acceptedAtMs: 10,
    });

    expect(journal.get('earlier')).toEqual(earlier);
    expect(journal.list()).toEqual([earlier, later]);
    expect(fs.readdirSync(directory)).toEqual([
      expect.stringMatching(/^[0-9a-f]{64}\.json$/),
      expect.stringMatching(/^[0-9a-f]{64}\.json$/),
    ]);
  });

  test('replaces a step by key, deletes completed operations, and ignores temporary files', () => {
    const journal = createConsoleOperationJournal(directory);
    journal.accept({
      actionId: 'action-1',
      requestPath: '/api/comment',
      body: { body: 'body' },
      acceptedAtMs: 10,
    });
    const writing: ConsoleOperationStep = {
      key: 'createCommentByUrl#0',
      phase: 'writing',
      args: ['body'],
      result: null,
    };
    journal.saveStep('action-1', writing);
    journal.saveStep('action-1', {
      ...writing,
      phase: 'done',
      result: { id: 1 },
    });
    expect(journal.get('action-1')?.steps).toEqual([
      { ...writing, phase: 'done', result: { id: 1 } },
    ]);

    fs.writeFileSync(path.join(directory, 'leftover.tmp'), '{');
    expect(journal.list()).toHaveLength(1);
    journal.complete('action-1');
    expect(journal.get('action-1')).toBeNull();
    expect(journal.list()).toEqual([]);
  });

  test('logs and skips an unreadable operation file without crashing', () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation();
    try {
      fs.writeFileSync(path.join(directory, `${'a'.repeat(64)}.json`), '{');
      expect(createConsoleOperationJournal(directory).list()).toEqual([]);
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });
});
