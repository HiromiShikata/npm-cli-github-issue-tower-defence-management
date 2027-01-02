import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConsoleListItem } from '../../../domain/usecases/console/GenerateConsoleListsUseCase';
import { FileSystemConsoleTabsRepository } from './FileSystemConsoleTabsRepository';

const readItems = (filePath: string): unknown[] => {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('items' in parsed) ||
    !Array.isArray(parsed.items)
  ) {
    throw new Error('Expected list items');
  }
  return parsed.items;
};

describe('FileSystemConsoleTabsRepository deferred write errors', () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-deferred-error-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  test('logs a failed deferred write and continues with the next queued write', () => {
    jest.useFakeTimers();
    const projectCode = 'board';
    const projectItemId = 'item-a';
    const queuedPath = path.join(directory, projectCode, 'queued', 'list.json');
    const lockPath = path.join(
      directory,
      projectCode,
      '.console-list-write.lock',
    );
    const item: ConsoleListItem = {
      number: 1,
      title: 'Issue A',
      url: 'https://github.com/acme/one/issues/1',
      repo: 'acme/one',
      nameWithOwner: 'acme/one',
      projectItemId,
      itemId: projectItemId,
      isPr: false,
      story: 'Story A',
      storyOptionId: 'story-a',
      status: 'W1',
      agent: null,
      agentOptionId: null,
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
      bodyDigest: '',
      commentCount: 0,
      lastCommentId: null,
      lastCommentUpdatedAt: null,
      relatedOpenPullRequestUrls: [],
    };
    fs.mkdirSync(path.dirname(queuedPath), { recursive: true });
    fs.writeFileSync(queuedPath, JSON.stringify({ items: [] }));
    fs.writeFileSync(lockPath, 'live holder');

    const consoleError = jest.spyOn(console, 'error').mockImplementation();
    const realReadFileSync = fs.readFileSync;
    const realMkdirSync = fs.mkdirSync;
    let replacedQueuedDirectory = false;
    let restoredQueuedDirectory = false;
    jest.spyOn(fs, 'readFileSync').mockImplementation((filePath, options) => {
      const result = realReadFileSync(filePath, options);
      if (
        !replacedQueuedDirectory &&
        path.resolve(filePath.toString()) === path.resolve(queuedPath)
      ) {
        replacedQueuedDirectory = true;
        fs.rmSync(path.dirname(queuedPath), { recursive: true });
        fs.writeFileSync(path.dirname(queuedPath), result.toString());
      }
      return result;
    });
    jest.spyOn(fs, 'mkdirSync').mockImplementation((filePath, options) => {
      try {
        return realMkdirSync(filePath, options);
      } catch (error) {
        if (
          !restoredQueuedDirectory &&
          path.resolve(filePath.toString()) ===
            path.resolve(path.dirname(queuedPath))
        ) {
          restoredQueuedDirectory = true;
          const contents = realReadFileSync(filePath, 'utf8');
          fs.rmSync(filePath, { force: true });
          realMkdirSync(filePath, { recursive: true });
          fs.writeFileSync(queuedPath, contents);
        }
        throw error;
      }
    });

    const first = new FileSystemConsoleTabsRepository(directory, projectCode);
    const second = new FileSystemConsoleTabsRepository(directory, projectCode);
    first.patchIssueTabTransition({
      projectItemId,
      item,
      targetTabName: 'queued',
    });
    second.patchIssueTabTransition({
      projectItemId,
      item: { ...item, status: 'W2' },
      targetTabName: 'queued',
    });

    fs.unlinkSync(lockPath);
    expect(() => jest.runAllTimers()).not.toThrow();

    expect(consoleError).toHaveBeenCalled();
    expect(readItems(queuedPath)).toEqual([
      expect.objectContaining({ status: 'W2' }),
    ]);
  });
});
