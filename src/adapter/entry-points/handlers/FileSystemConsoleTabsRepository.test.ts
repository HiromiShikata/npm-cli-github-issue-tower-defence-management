import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ConsoleListItem } from '../../../domain/usecases/console/GenerateConsoleListsUseCase';
import { readDoneProjectItemIds } from '../console/consoleDoneStore';
import {
  FileSystemConsoleTabsRepository,
  removeItemFromConsoleLists,
} from './FileSystemConsoleTabsRepository';

const makeItem = (
  overrides: Partial<ConsoleListItem> = {},
): ConsoleListItem => ({
  number: 1,
  title: 'Test Issue',
  url: 'https://github.com/user/repo/issues/1',
  repo: 'user/repo',
  nameWithOwner: 'user/repo',
  projectItemId: 'item-1',
  itemId: 'item-1',
  isPr: false,
  story: 'Story A',
  status: 'Awaiting Owner',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: new Date('2024-01-01T00:00:00Z').toISOString(),
  updatedAt: null,
  bodyDigest: '',
  relatedOpenPullRequestUrls: [],
  ...overrides,
});

const makeStatusTab = (
  pjcode: string,
  items: ConsoleListItem[],
  storyOrder: string[] = ['Story A', 'Story B'],
) => ({
  pjcode,
  generatedAt: '2026-08-16T04:19:32Z',
  statusOptions: [],
  storyOrder,
  storyColors: {},
  items,
});

describe('FileSystemConsoleTabsRepository', () => {
  let dir: string;
  const PJCODE = 'test-project';

  beforeEach(() => {
    dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-tabs-repository-test-'),
    );
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeTabFile = (tab: string, data: unknown): void => {
    const tabDir = path.join(dir, PJCODE, tab);
    fs.mkdirSync(tabDir, { recursive: true });
    fs.writeFileSync(path.join(tabDir, 'list.json'), JSON.stringify(data));
  };

  const readTabFile = (tab: string): unknown => {
    const filePath = path.join(dir, PJCODE, tab, 'list.json');
    const data: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return data;
  };

  it('inserts the item into the prs tab when transitioning to Awaiting Owner', () => {
    writeTabFile('prs', makeStatusTab(PJCODE, []));
    const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);
    const item = makeItem({ status: 'Awaiting Owner' });

    repo.patchIssueTabTransition({
      projectItemId: item.projectItemId,
      item,
      targetTabName: 'prs',
    });

    expect(readTabFile('prs')).toMatchObject({
      items: [{ projectItemId: 'item-1' }],
    });
  });

  it('preserves generatedAt in the patched tab file', () => {
    writeTabFile('prs', makeStatusTab(PJCODE, []));
    const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);
    const item = makeItem();

    repo.patchIssueTabTransition({
      projectItemId: item.projectItemId,
      item,
      targetTabName: 'prs',
    });

    expect(readTabFile('prs')).toHaveProperty(
      'generatedAt',
      '2026-08-16T04:19:32Z',
    );
  });

  it('removes the item from any tab it previously appeared in', () => {
    const existingItem = makeItem({ projectItemId: 'item-1' });
    writeTabFile('todo-by-human', makeStatusTab(PJCODE, [existingItem]));
    writeTabFile('prs', makeStatusTab(PJCODE, []));
    const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);
    const item = makeItem({ status: 'Awaiting Owner' });

    repo.patchIssueTabTransition({
      projectItemId: 'item-1',
      item,
      targetTabName: 'prs',
    });

    expect(readTabFile('todo-by-human')).toMatchObject({ items: [] });
    expect(readTabFile('prs')).toMatchObject({
      items: [{ projectItemId: 'item-1' }],
    });
  });

  it('removes the projectItemId from the target tab .done.json', () => {
    writeTabFile('prs', makeStatusTab(PJCODE, []));
    const doneFilePath = path.join(dir, PJCODE, 'prs', '.done.json');
    fs.writeFileSync(
      doneFilePath,
      JSON.stringify({ projectItemIds: ['item-1', 'item-2'] }),
    );
    const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);
    const item = makeItem();

    repo.patchIssueTabTransition({
      projectItemId: 'item-1',
      item,
      targetTabName: 'prs',
    });

    const ids = readDoneProjectItemIds(dir, PJCODE, 'prs');
    expect(ids).not.toContain('item-1');
    expect(ids).toContain('item-2');
  });

  it('is a no-op when the target tab file does not exist', () => {
    const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);
    const item = makeItem();

    expect(() =>
      repo.patchIssueTabTransition({
        projectItemId: item.projectItemId,
        item,
        targetTabName: 'prs',
      }),
    ).not.toThrow();
    expect(fs.existsSync(path.join(dir, PJCODE, 'prs', 'list.json'))).toBe(
      false,
    );
  });

  it('removes the item from any tab and writes nothing when targetTabName is null', () => {
    const existingItem = makeItem({ projectItemId: 'item-1' });
    writeTabFile('prs', makeStatusTab(PJCODE, [existingItem]));
    const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);
    const item = makeItem({ status: 'Awaiting Workspace' });

    repo.patchIssueTabTransition({
      projectItemId: 'item-1',
      item,
      targetTabName: null,
    });

    expect(readTabFile('prs')).toMatchObject({ items: [] });
  });

  it('maintains story order after inserting the new item', () => {
    const itemInStoryB = makeItem({
      projectItemId: 'item-2',
      story: 'Story B',
    });
    writeTabFile('prs', makeStatusTab(PJCODE, [itemInStoryB]));
    const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);
    const item = makeItem({
      projectItemId: 'item-1',
      story: 'Story A',
      status: 'Awaiting Owner',
    });

    repo.patchIssueTabTransition({
      projectItemId: 'item-1',
      item,
      targetTabName: 'prs',
    });

    expect(readTabFile('prs')).toMatchObject({
      items: [{ story: 'Story A' }, { story: 'Story B' }],
    });
  });

  it('does not write to tab files that do not contain the item when targetTabName is null', () => {
    const otherItem = makeItem({ projectItemId: 'item-99' });
    writeTabFile('prs', makeStatusTab(PJCODE, [otherItem]));
    const mtimeBefore = fs.statSync(
      path.join(dir, PJCODE, 'prs', 'list.json'),
    ).mtimeMs;
    const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);
    const item = makeItem({ projectItemId: 'item-1' });

    repo.patchIssueTabTransition({
      projectItemId: 'item-1',
      item,
      targetTabName: null,
    });

    const mtimeAfter = fs.statSync(
      path.join(dir, PJCODE, 'prs', 'list.json'),
    ).mtimeMs;
    expect(mtimeAfter).toBe(mtimeBefore);
  });

  it('does not overwrite a .tmp file left by a concurrent process', () => {
    const existingItem = makeItem({ projectItemId: 'item-1' });
    writeTabFile('queued', makeStatusTab(PJCODE, [existingItem]));

    const concurrentTmpPath = path.join(dir, PJCODE, 'queued', 'list.json.tmp');
    const sentinelContent = '{"sentinel": true}';
    fs.writeFileSync(concurrentTmpPath, sentinelContent);

    const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);
    repo.patchIssueTabTransition({
      projectItemId: 'item-1',
      item: makeItem({ projectItemId: 'item-1' }),
      targetTabName: null,
    });

    expect(fs.existsSync(concurrentTmpPath)).toBe(true);
    expect(fs.readFileSync(concurrentTmpPath, 'utf-8')).toBe(sentinelContent);
  });

  describe('moveItemToQueuedTab', () => {
    it('adds the item to the queued tab with the updated status without modifying the source tab', () => {
      const existingItem = makeItem({
        projectItemId: 'item-q',
        status: 'In Tmux by human',
      });
      writeTabFile('todo-by-human', makeStatusTab(PJCODE, [existingItem]));
      writeTabFile('queued', makeStatusTab(PJCODE, []));
      const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);

      repo.moveItemToQueuedTab('item-q', 'Awaiting Workspace');

      expect(readTabFile('queued')).toMatchObject({
        items: [{ projectItemId: 'item-q', status: 'Awaiting Workspace' }],
      });
      expect(readTabFile('todo-by-human')).toMatchObject({
        items: [{ projectItemId: 'item-q' }],
      });
    });

    it('is a no-op when the item is not found in any tab', () => {
      writeTabFile('queued', makeStatusTab(PJCODE, []));
      const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);

      expect(() =>
        repo.moveItemToQueuedTab('item-missing', 'Awaiting Workspace'),
      ).not.toThrow();
      expect(readTabFile('queued')).toMatchObject({ items: [] });
    });

    it('is a no-op when queued/list.json does not exist', () => {
      const existingItem = makeItem({ projectItemId: 'item-nq' });
      writeTabFile('todo-by-human', makeStatusTab(PJCODE, [existingItem]));
      const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);

      expect(() =>
        repo.moveItemToQueuedTab('item-nq', 'Awaiting Workspace'),
      ).not.toThrow();
      expect(fs.existsSync(path.join(dir, PJCODE, 'queued', 'list.json'))).toBe(
        false,
      );
    });

    it('adds the item to the queued tab without removing it from the source tab', () => {
      const existingItem = makeItem({
        projectItemId: 'item-r',
        status: 'Awaiting Workspace',
      });
      writeTabFile('todo-by-human', makeStatusTab(PJCODE, [existingItem]));
      writeTabFile('queued', makeStatusTab(PJCODE, []));
      const repo = new FileSystemConsoleTabsRepository(dir, PJCODE);

      repo.moveItemToQueuedTab('item-r', 'Preparation');

      expect(readTabFile('todo-by-human')).toMatchObject({
        items: [{ projectItemId: 'item-r' }],
      });
      expect(readTabFile('queued')).toMatchObject({
        items: [{ projectItemId: 'item-r', status: 'Preparation' }],
      });
    });
  });
});

describe('removeItemFromConsoleLists', () => {
  let dir: string;
  const PJCODE = 'test-project';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'console-tabs-remove-test-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeTabFile = (tab: string, data: unknown): void => {
    const tabDir = path.join(dir, PJCODE, tab);
    fs.mkdirSync(tabDir, { recursive: true });
    fs.writeFileSync(path.join(tabDir, 'list.json'), JSON.stringify(data));
  };

  const readTabFile = (tab: string): unknown => {
    const filePath = path.join(dir, PJCODE, tab, 'list.json');
    const data: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return data;
  };

  it('removes the item with the given projectItemId from all tab list.json files that contain it', () => {
    writeTabFile('todo-by-human', {
      items: [{ projectItemId: 'item-to-remove' }],
    });
    writeTabFile('queued', { items: [{ projectItemId: 'item-to-remove' }] });
    writeTabFile('prs', { items: [{ projectItemId: 'item-to-keep' }] });

    removeItemFromConsoleLists(dir, PJCODE, 'item-to-remove');

    expect(readTabFile('todo-by-human')).toMatchObject({ items: [] });
    expect(readTabFile('queued')).toMatchObject({ items: [] });
    expect(readTabFile('prs')).toMatchObject({
      items: [{ projectItemId: 'item-to-keep' }],
    });
  });

  it('is a no-op when no tab files exist', () => {
    expect(() =>
      removeItemFromConsoleLists(dir, PJCODE, 'item-1'),
    ).not.toThrow();
  });

  it('does not modify tab files that do not contain the item', () => {
    writeTabFile('prs', { items: [{ projectItemId: 'item-other' }] });
    const mtimeBefore = fs.statSync(
      path.join(dir, PJCODE, 'prs', 'list.json'),
    ).mtimeMs;

    removeItemFromConsoleLists(dir, PJCODE, 'item-to-remove');

    const mtimeAfter = fs.statSync(
      path.join(dir, PJCODE, 'prs', 'list.json'),
    ).mtimeMs;
    expect(mtimeAfter).toBe(mtimeBefore);
  });
});
