import type { ConsoleListHydrationPhaseReporter } from './consoleDeviceStore';
import { readStoredConsoleLists } from './consoleDeviceStore';
import type { ConsoleStoredLists } from './consoleListSync';
import {
  startConsoleStoredListsPreload,
  takeConsoleStoredListsPreload,
} from './consoleStoredListsPreload';

jest.mock('./consoleDeviceStore', () => ({
  readStoredConsoleLists: jest.fn(),
}));

const readStoredConsoleListsMock =
  readStoredConsoleLists as jest.MockedFunction<typeof readStoredConsoleLists>;
const takePreloadWithReporter = takeConsoleStoredListsPreload as (
  pjcode: string,
  reportPhase: (
    phase: Parameters<ConsoleListHydrationPhaseReporter>[0],
    storedRevisionPresent?: boolean,
    elapsedMs?: number,
  ) => void,
) => Promise<ConsoleStoredLists | null> | null;

const storedLists: ConsoleStoredLists = {
  pjcode: 'acme',
  revision: 1,
  tabs: {},
};

describe('console stored lists preload', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.resetAllMocks();
  });

  it('reads and takes the saved lists for a project once', async () => {
    const storedListsPromise = Promise.resolve(storedLists);
    readStoredConsoleListsMock.mockReturnValue(storedListsPromise);

    startConsoleStoredListsPreload('/projects/acme/prs');

    expect(readStoredConsoleListsMock).toHaveBeenCalledTimes(1);
    expect(readStoredConsoleListsMock.mock.calls[0]?.[0]).toBe('acme');
    const takenPromise = takePreloadWithReporter('acme', () => undefined);
    expect(takenPromise).toBe(storedListsPromise);
    await expect(takenPromise).resolves.toBe(storedLists);
    expect(takePreloadWithReporter('acme', () => undefined)).toBeNull();
  });

  it('keeps a project preload when another project is taken', () => {
    const storedListsPromise = Promise.resolve(storedLists);
    readStoredConsoleListsMock.mockReturnValue(storedListsPromise);

    startConsoleStoredListsPreload('/projects/acme/prs');

    expect(takePreloadWithReporter('umino', () => undefined)).toBeNull();
    expect(takePreloadWithReporter('acme', () => undefined)).toBe(
      storedListsPromise,
    );
  });

  it.each(['/', '/projects', '/settings'])(
    'does nothing for %s',
    (pathname) => {
      startConsoleStoredListsPreload(pathname);

      expect(readStoredConsoleListsMock).not.toHaveBeenCalled();
      expect(takePreloadWithReporter('acme', () => undefined)).toBeNull();
    },
  );

  it('passes a rejected read through to the caller', async () => {
    const readError = new Error('stored list read failed');
    const storedListsPromise = Promise.reject<ConsoleStoredLists>(readError);
    readStoredConsoleListsMock.mockReturnValue(storedListsPromise);

    startConsoleStoredListsPreload('/projects/acme/prs');

    const takenPromise = takePreloadWithReporter('acme', () => undefined);
    expect(takenPromise).toBe(storedListsPromise);
    await expect(takenPromise).rejects.toBe(readError);
  });

  it('replaces an earlier project preload with the latest one', () => {
    const acmePromise = Promise.resolve(storedLists);
    const uminoPromise = Promise.resolve({ ...storedLists, pjcode: 'umino' });
    readStoredConsoleListsMock
      .mockReturnValueOnce(acmePromise)
      .mockReturnValueOnce(uminoPromise);

    startConsoleStoredListsPreload('/projects/acme/prs');
    startConsoleStoredListsPreload('/projects/umino/prs');

    expect(takePreloadWithReporter('acme', () => undefined)).toBeNull();
    expect(takePreloadWithReporter('umino', () => undefined)).toBe(
      uminoPromise,
    );
  });

  it('replays phases emitted before a preload is taken', async () => {
    const reportedPhases: Array<
      [string, boolean | undefined, number | undefined]
    > = [];
    let now = 1000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    readStoredConsoleListsMock.mockImplementation(
      (_pjcode, reportPhase = () => undefined) => {
        reportPhase('open_started');
        now = 1040;
        reportPhase('get_succeeded', true);
        return Promise.resolve(storedLists);
      },
    );

    startConsoleStoredListsPreload('/projects/acme/prs');

    now = 1500;
    const takenPromise = takePreloadWithReporter(
      'acme',
      (phase, storedRevisionPresent, elapsedMs) => {
        reportedPhases.push([phase, storedRevisionPresent, elapsedMs]);
      },
    );

    expect(reportedPhases).toEqual([
      ['open_started', undefined, 0],
      ['get_succeeded', true, 40],
    ]);
    await expect(takenPromise).resolves.toBe(storedLists);
  });

  it('forwards phases emitted after a preload is taken', async () => {
    const reportedPhases: Array<
      [string, boolean | undefined, number | undefined]
    > = [];
    let now = 1000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    let reportPhase: ConsoleListHydrationPhaseReporter = () => undefined;
    let resolveStoredLists: (value: ConsoleStoredLists) => void = () =>
      undefined;
    const storedListsPromise = new Promise<ConsoleStoredLists>((resolve) => {
      resolveStoredLists = resolve;
    });
    readStoredConsoleListsMock.mockImplementation(
      (_pjcode, phaseReporter = () => undefined) => {
        reportPhase = phaseReporter;
        return storedListsPromise;
      },
    );

    startConsoleStoredListsPreload('/projects/acme/prs');

    const takenPromise = takePreloadWithReporter(
      'acme',
      (phase, storedRevisionPresent, elapsedMs) => {
        reportedPhases.push([phase, storedRevisionPresent, elapsedMs]);
      },
    );
    now = 1040;
    reportPhase('transaction_completed');

    expect(reportedPhases).toEqual([['transaction_completed', undefined, 40]]);
    resolveStoredLists(storedLists);
    await expect(takenPromise).resolves.toBe(storedLists);
  });

  it('does not use a preload taken for another project', async () => {
    const wrongProjectPhases: Array<
      Parameters<ConsoleListHydrationPhaseReporter>
    > = [];
    const matchingProjectPhases: Array<
      Parameters<ConsoleListHydrationPhaseReporter>
    > = [];
    let reportPhase: ConsoleListHydrationPhaseReporter = () => undefined;
    readStoredConsoleListsMock.mockImplementation(
      (_pjcode, phaseReporter = () => undefined) => {
        reportPhase = phaseReporter;
        reportPhase('open_started');
        return Promise.resolve(storedLists);
      },
    );

    startConsoleStoredListsPreload('/projects/acme/prs');

    expect(
      takePreloadWithReporter('umino', (phase, storedRevisionPresent) => {
        wrongProjectPhases.push([phase, storedRevisionPresent]);
      }),
    ).toBeNull();
    reportPhase('open_succeeded');

    expect(wrongProjectPhases).toEqual([]);
    const takenPromise = takePreloadWithReporter(
      'acme',
      (phase, storedRevisionPresent) => {
        matchingProjectPhases.push([phase, storedRevisionPresent]);
      },
    );
    expect(matchingProjectPhases).toEqual([
      ['open_started', undefined],
      ['open_succeeded', undefined],
    ]);
    await expect(takenPromise).resolves.toBe(storedLists);
  });
});
