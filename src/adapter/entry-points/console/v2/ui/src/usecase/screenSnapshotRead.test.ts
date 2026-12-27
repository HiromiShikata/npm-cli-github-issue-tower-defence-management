import { describe, expect, it } from 'vitest';
import { createInMemoryLocalStore } from './inMemoryLocalStore';
import { screenSnapshotRead } from './screenSnapshotRead';

describe('screenSnapshotRead', () => {
  it('returns the stored frozen screen without rebuilding or saving', async () => {
    const localStore = createInMemoryLocalStore();
    const screen = {
      snapshot: {
        screenUrl: '/p',
        revision: 2,
        pinnedAt: new Date('2026-12-24T00:00:00Z'),
      },
      project: { pjcode: 'p', name: 'P', githubProjectUrl: 'u' },
      stories: [],
      items: [],
      rejectedOperationCount: 0,
    };
    await localStore.screenSnapshotRepository.save(screen);
    expect(await screenSnapshotRead({ localStore })('/p')).toEqual({
      kind: 'pinned',
      screen,
    });
  });
  it('returns notPinned for a missing screen', async () => {
    const localStore = createInMemoryLocalStore();
    expect(await screenSnapshotRead({ localStore })('/missing')).toEqual({
      kind: 'notPinned',
      screenUrl: '/missing',
    });
  });
});
