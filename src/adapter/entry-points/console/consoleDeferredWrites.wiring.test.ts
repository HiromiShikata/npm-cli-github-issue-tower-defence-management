import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import { FileSystemConsoleTabsRepository } from '../handlers/FileSystemConsoleTabsRepository';
import { createConsoleListsSyncWriter } from './consoleListsSyncWriter';
import { writeConsoleLists } from '../handlers/consoleListsWriter';

describe('console deferred write wiring', () => {
  let outputDirectory: string;
  let configurationDirectory: string;
  const project = mock<Project>();

  beforeEach(() => {
    outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-wiring-'));
    configurationDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-config-'),
    );
    fs.writeFileSync(
      path.join(configurationDirectory, 'example.config.yaml'),
      'manager: owner\n',
    );
    fs.mkdirSync(path.join(outputDirectory, 'example'), { recursive: true });
    fs.writeFileSync(
      path.join(outputDirectory, 'example', '.console-list-write.lock'),
      'holder',
    );
  });

  afterEach(() => {
    fs.rmSync(outputDirectory, { recursive: true, force: true });
    fs.rmSync(configurationDirectory, { recursive: true, force: true });
  });

  test('the synchronous scheduled-event writer still reports lock-unavailable', () => {
    const skipped: string[] = [];
    const result = writeConsoleLists({
      consoleDataOutputDir: outputDirectory,
      pjcode: 'example',
      assigneeLogin: 'owner',
      project,
      issues: [],
      onSkipped: (reason) => skipped.push(reason),
    });
    expect(result).toBe(false);
    expect(skipped).toEqual(['lock-unavailable']);
  });

  test('sync writer returns within 200 ms while another process owns the lock', () => {
    const writer = createConsoleListsSyncWriter({
      consoleDataOutputDir: outputDirectory,
      projectConfigDirectory: configurationDirectory,
    });
    const issue = mock<Issue>({
      itemId: 'item-1',
      url: 'https://github.com/example/repository/issues/1',
    });
    const startedAt = Date.now();
    writer({
      pjcode: 'example',
      project,
      issues: [issue],
      generatedAt: '2027-01-01T00:00:00Z',
    });
    expect(Date.now() - startedAt).toBeLessThan(200);
  });

  test.each([
    [
      'moveItemToQueuedTab',
      (repository: FileSystemConsoleTabsRepository) =>
        repository.moveItemToQueuedTab('item-1', 'Queued'),
    ],
  ])(
    '%s returns within 200 ms while another process owns the lock',
    (_name, invoke) => {
      const repository = new FileSystemConsoleTabsRepository(
        outputDirectory,
        'example',
      );
      const startedAt = Date.now();
      invoke(repository);
      expect(Date.now() - startedAt).toBeLessThan(200);
    },
  );
});
