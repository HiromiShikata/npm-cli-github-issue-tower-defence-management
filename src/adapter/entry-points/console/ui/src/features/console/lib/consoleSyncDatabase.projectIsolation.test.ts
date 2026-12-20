import { createConsoleListScheduler } from './consoleListSync';
import { openConsoleSyncDatabase } from './consoleSyncDatabase';

type ListSnapshot = {
  revision: number;
  tabs: Record<string, Array<{ itemId: string; title: string }>>;
};

const listSnapshot = (pjcode: string, tab: string): ListSnapshot => ({
  revision: 1,
  tabs: { [tab]: [{ itemId: `${pjcode}-${tab}-item`, title: pjcode }] },
});

const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve;
  });
  return { promise, resolve };
};

describe('console list sync project isolation', () => {
  it.each([
    { project: 'umino', tab: 'todo' },
    { project: 'cmg', tab: 'inProgress' },
  ])(
    'does not delay a $tab tab read for another project while $project commits a page',
    async ({ project, tab }) => {
      const database = await openConsoleSyncDatabase();
      database.close();
      const pageCommit = deferred<void>();
      const saveLists = jest.fn(() => pageCommit.promise);
      const projectAScheduler = createConsoleListScheduler({
        pjcode: project,
        fetchList: jest.fn(async () => listSnapshot(project, tab)),
        loadCachedLists: jest.fn(async () => listSnapshot(project, tab)),
        saveLists,
      });

      projectAScheduler.start();
      await Promise.resolve();
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();

      expect(saveLists).toHaveBeenCalledTimes(1);

      const otherProject = project === 'umino' ? 'cmg' : 'umino';
      const otherProjectRead = createConsoleListScheduler({
        pjcode: otherProject,
        fetchList: jest.fn(),
        loadCachedLists: jest.fn(async () => listSnapshot(otherProject, tab)),
        saveLists: jest.fn(),
      }).load();

      await expect(
        Promise.race([
          otherProjectRead,
          new Promise<never>((_, reject) =>
            setTimeout(
              () => reject(new Error('other project read was blocked')),
              0,
            ),
          ),
        ]),
      ).resolves.toEqual(listSnapshot(otherProject, tab));

      pageCommit.resolve();
    },
  );

  it('does not block the switched-to project tab read on the previous project page commit', async () => {
    const database = await openConsoleSyncDatabase();
    database.close();
    const pageCommit = deferred<void>();
    const scheduler = createConsoleListScheduler({
      pjcode: 'umino',
      fetchList: jest.fn(async (pjcode = 'umino') =>
        listSnapshot(pjcode, 'todo'),
      ),
      loadCachedLists: jest.fn(async (pjcode = 'umino') =>
        listSnapshot(pjcode, 'todo'),
      ),
      saveLists: jest.fn(() => pageCommit.promise),
    });

    scheduler.start();
    await Promise.resolve();
    window.dispatchEvent(new Event('online'));
    await Promise.resolve();
    scheduler.switchProject('cmg');

    const cmgRead = scheduler.load();

    await expect(
      Promise.race([
        cmgRead,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error('switched project read was blocked')),
            0,
          ),
        ),
      ]),
    ).resolves.toEqual(listSnapshot('cmg', 'todo'));

    pageCommit.resolve();
  });
});
