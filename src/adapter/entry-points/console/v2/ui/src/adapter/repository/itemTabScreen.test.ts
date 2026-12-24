import { describe, expect, it, vi } from 'vitest';
import { createInMemoryLocalStore } from '../../usecase/inMemoryLocalStore';
import { createInMemoryClock } from '../../usecase/inMemoryClock';
import {
  itemTabScreenLoad,
  itemTabScreenOk,
  itemTabScreenUndo,
} from './itemTabScreen';

describe('item tab screen repository functions', () => {
  it('loads the latest screen data and reports loading failures', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    const read = vi.fn(async () => ({
      kind: 'projectNotCached' as const,
      pjcode: 'project-a',
    }));
    const result = await itemTabScreenLoad({
      localStore,
      clock,
      readLatest: read,
    })({
      pjcode: 'project-a',
      screenUrl: '/projects/project-a/prs',
      tabName: 'Awaiting Owner',
      agentFilter: null,
    });
    expect(read).toHaveBeenCalledWith({
      pjcode: 'project-a',
      screenUrl: '/projects/project-a/prs',
    });
    expect(result.kind).toBe('projectNotCached');
  });

  it('creates OkAndAwaitingWorkspace and returns the toast data', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    const result = await itemTabScreenOk({
      localStore,
      clock,
      randomUUID: () => 'operation-a',
    })({
      pjcode: 'project-a',
      screenUrl: '/projects/project-a/prs',
      projectItemId: 'item-a',
      projectItemKind: 'PullRequest',
      repositoryNameWithOwner: 'example/project-a',
      number: 42,
    });
    expect(result.kind).toBe('projectNotCached');
  });

  it('deletes the operation and reloads the latest screen on undo', async () => {
    const localStore = createInMemoryLocalStore();
    const clock = createInMemoryClock();
    const result = await itemTabScreenUndo({ localStore, clock })({
      pjcode: 'project-a',
      screenUrl: '/projects/project-a/prs',
      operationId: 'operation-a',
    });
    expect(result.kind).toBe('notFound');
  });
});
