import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'jest-mock-extended';
import * as consoleActionResultStore from './consoleActionResultStore';
import {
  ACTION_RESULTS_FILE_NAME,
  deleteConsoleActionRecord,
  readConsoleActionRecords,
  writeConsoleActionRecord,
} from './consoleActionResultStore';
import {
  createActionMarkerLine,
  createDuplicateSweeper,
  type DuplicateSweepIssueRepository,
  type DuplicateSweepRecord,
  type DuplicateSweepRegistration,
  DUPLICATE_SWEEP_DELAYS_MS,
  DUPLICATE_SWEEP_EXPIRY_MS,
  DUPLICATE_SWEEP_KEY_PREFIX,
} from './consoleDuplicateSweep';

const MINUTE_MS = 60_000;
const T0 = Date.parse('2026-01-10T12:00:00Z');
const KEPT_URL = 'https://github.com/acme-labs/portal/issues/77';
const ORIGINAL_URL = 'https://github.com/acme-labs/portal/issues/70';
const ACTION_ID = 'act-1';
const CREATION_BOUND_MARGIN_MS = 10 * 60 * 1000;

const registration: DuplicateSweepRegistration = {
  actionId: ACTION_ID,
  nameWithOwner: 'acme-labs/portal',
  creator: 'alice',
  title: 'Task',
  keptIssueUrl: KEPT_URL,
  requestedSettings: {
    projectUrl: 'https://github.com/orgs/acme-labs/projects/1',
    storyName: 'Portal redesign',
    agentOptionId: 'opt_blue',
  },
};

const listedItem = (url: string, actionId: string, state: string = 'open') => ({
  url,
  title: 'Task',
  number: url.slice(url.lastIndexOf('/') + 1),
  body: `Task body\n\n${createActionMarkerLine(actionId)}`,
  state,
});

const closeComment = (keptUrl: string): string =>
  `Closed as not planned: duplicate of ${keptUrl}. GitHub created this issue for the same task submission as ${keptUrl}; the issue reported to the user is kept.`;

type ArmedTimer = { run: () => void; delayMs: number };

const flushAsync = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

describe('consoleDuplicateSweep', () => {
  let storeDir: string;
  let nowMs: number;
  let issueRepository: ReturnType<typeof mock<DuplicateSweepIssueRepository>>;
  let activeTimers: ArmedTimer[];
  let setTimer: jest.Mock;
  let clearTimer: jest.Mock;
  let consoleErrorSpy: jest.SpyInstance;

  const createSweeper = () =>
    createDuplicateSweeper({
      storeDir,
      resolveIssueRepository: () => issueRepository,
      now: () => nowMs,
      setTimer,
      clearTimer,
    });

  const fireArmedTimer = async (): Promise<void> => {
    const timer = activeTimers.shift();
    if (timer === undefined) {
      throw new Error('expected an armed duplicate sweep timer');
    }
    timer.run();
    await flushAsync();
  };

  const readRawStore = (): unknown => {
    const filePath = path.join(storeDir, ACTION_RESULTS_FILE_NAME);
    if (!fs.existsSync(filePath)) return {};
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return parsed;
  };

  const storedSweep = (actionId: string): unknown =>
    readConsoleActionRecords(storeDir, nowMs)[
      `${DUPLICATE_SWEEP_KEY_PREFIX}${actionId}`
    ]?.body.duplicateSweep;

  const seedSweepRecord = (seed: {
    createdAtMs: number;
    nextDelayIndex: number;
    keptIssueUrl?: string | null;
  }): void => {
    const record: DuplicateSweepRecord = {
      ...registration,
      keptIssueUrl:
        seed.keptIssueUrl === undefined
          ? registration.keptIssueUrl
          : seed.keptIssueUrl,
      createdAtMs: seed.createdAtMs,
      nextDelayIndex: seed.nextDelayIndex,
    };
    expect(
      writeConsoleActionRecord(
        storeDir,
        `${DUPLICATE_SWEEP_KEY_PREFIX}${ACTION_ID}`,
        {
          recordedAtMs: seed.createdAtMs,
          statusCode: 200,
          body: { duplicateSweep: record },
        },
        seed.createdAtMs,
      ),
    ).toBe(true);
  };

  beforeEach(() => {
    storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duplicate-sweep-'));
    nowMs = T0;
    activeTimers = [];
    setTimer = jest.fn((run: () => void, delayMs: number): ArmedTimer => {
      const timer: ArmedTimer = { run, delayMs };
      activeTimers.push(timer);
      return timer;
    });
    clearTimer = jest.fn((handle: unknown) => {
      const index = activeTimers.findIndex((timer) => timer === handle);
      if (index >= 0) activeTimers.splice(index, 1);
    });
    issueRepository = mock<DuplicateSweepIssueRepository>();
    issueRepository.listIssuesCreatedSince.mockResolvedValue([]);
    issueRepository.createCommentByUrl.mockResolvedValue(undefined);
    issueRepository.closeIssueByUrl.mockResolvedValue(undefined);
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    fs.rmSync(storeDir, { recursive: true, force: true });
  });

  it.each([
    [
      'the marker line of an action id',
      'act-1',
      '<!-- tdpm-create-action-id: act-1 -->',
    ],
    [
      'the marker line of a longer action id',
      'create-2026-01-10-abc',
      '<!-- tdpm-create-action-id: create-2026-01-10-abc -->',
    ],
  ])('createActionMarkerLine renders %s', (_name, actionId, expected) => {
    expect(createActionMarkerLine(actionId)).toBe(expected);
  });

  describe('scheduling and the delayed run', () => {
    it.each([
      'Owner/a/issues/1/../../../../Other/Repo',
      '../user',
      './repo',
      'owner/..',
      'owner/.',
      '../..',
      'a/b/c',
      '/b',
      'a/',
      'a b/c',
      'a/b?x',
      '',
    ])(
      'does not list another repository for malformed nameWithOwner %s',
      async (nameWithOwner) => {
        createSweeper().schedule({ ...registration, nameWithOwner });
        nowMs = T0 + MINUTE_MS;

        await fireArmedTimer();

        expect(issueRepository.listIssuesCreatedSince).not.toHaveBeenCalled();
        expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      },
    );

    it('arms the first delay from the creation time and closes a late-appearing original issue as not planned, never the kept issue', async () => {
      createSweeper().schedule(registration);

      expect(activeTimers.map((timer) => timer.delayMs)).toEqual([MINUTE_MS]);

      nowMs = T0 + MINUTE_MS;
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
        listedItem(ORIGINAL_URL, ACTION_ID),
        listedItem(KEPT_URL, ACTION_ID),
      ]);

      await fireArmedTimer();

      expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledWith({
        owner: 'acme-labs',
        repositoryName: 'portal',
        creator: 'alice',
        title: 'Task',
        actionId: ACTION_ID,
        createdNotBeforeMs: T0 - CREATION_BOUND_MARGIN_MS,
      });
      expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
        ORIGINAL_URL,
        closeComment(KEPT_URL),
      );
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        ORIGINAL_URL,
        'not_planned',
      );
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalledWith(
        KEPT_URL,
        expect.anything(),
      );
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalledWith(
        KEPT_URL,
        expect.anything(),
      );
      expect(storedSweep(ACTION_ID)).toMatchObject({ nextDelayIndex: 1 });
      expect(activeTimers.map((timer) => timer.delayMs)).toEqual([
        2 * MINUTE_MS,
      ]);
    });

    it.each([
      [
        'a duplicate that is already closed',
        listedItem(ORIGINAL_URL, ACTION_ID, 'closed'),
      ],
      [
        'an issue without the action marker',
        {
          ...listedItem(ORIGINAL_URL, ACTION_ID),
          body: 'Written by a person',
        },
      ],
      [
        'an issue marked for another action',
        listedItem(ORIGINAL_URL, 'act-other'),
      ],
    ])('does not close %s', async (_name, item) => {
      createSweeper().schedule(registration);
      nowMs = T0 + MINUTE_MS;
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
        item,
        listedItem(KEPT_URL, ACTION_ID),
      ]);

      await fireArmedTimer();

      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
    });

    it('retries a failed close at the next delay, which lists the duplicate again and closes it', async () => {
      issueRepository.listIssuesCreatedSince.mockResolvedValue([
        listedItem(ORIGINAL_URL, ACTION_ID),
        listedItem(KEPT_URL, ACTION_ID),
      ]);
      issueRepository.closeIssueByUrl.mockRejectedValueOnce(
        new Error('close refused'),
      );
      createSweeper().schedule(registration);

      nowMs = T0 + MINUTE_MS;
      await fireArmedTimer();

      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
      expect(storedSweep(ACTION_ID)).toMatchObject({ nextDelayIndex: 1 });
      expect(activeTimers.map((timer) => timer.delayMs)).toEqual([
        2 * MINUTE_MS,
      ]);

      nowMs = T0 + 3 * MINUTE_MS;
      await fireArmedTimer();

      expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledTimes(2);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(2);
      expect(issueRepository.closeIssueByUrl).toHaveBeenLastCalledWith(
        ORIGINAL_URL,
        'not_planned',
      );
      expect(activeTimers.map((timer) => timer.delayMs)).toEqual([
        7 * MINUTE_MS,
      ]);
    });

    it('logs a listing failure, does not throw out of the run, and arms the next delay', async () => {
      issueRepository.listIssuesCreatedSince.mockRejectedValueOnce(
        new Error('network unreachable'),
      );
      createSweeper().schedule(registration);

      nowMs = T0 + MINUTE_MS;
      await fireArmedTimer();

      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(storedSweep(ACTION_ID)).toMatchObject({ nextDelayIndex: 1 });
      expect(activeTimers.map((timer) => timer.delayMs)).toEqual([
        2 * MINUTE_MS,
      ]);
    });

    it('does nothing when the record is gone from the store at run time', async () => {
      createSweeper().schedule(registration);
      deleteConsoleActionRecord(
        storeDir,
        `${DUPLICATE_SWEEP_KEY_PREFIX}${ACTION_ID}`,
        T0,
      );

      nowMs = T0 + MINUTE_MS;
      await fireArmedTimer();

      expect(issueRepository.listIssuesCreatedSince).not.toHaveBeenCalled();
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(activeTimers).toEqual([]);
    });

    it('closes duplicates at each delay and deletes the record after the last delay', async () => {
      issueRepository.listIssuesCreatedSince.mockResolvedValue([
        listedItem(ORIGINAL_URL, ACTION_ID),
        listedItem(KEPT_URL, ACTION_ID),
      ]);
      createSweeper().schedule(registration);

      for (const delayMinutes of DUPLICATE_SWEEP_DELAYS_MS.map(
        (delayMs) => delayMs / MINUTE_MS,
      )) {
        nowMs = T0 + delayMinutes * MINUTE_MS;
        await fireArmedTimer();
      }

      expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledTimes(
        DUPLICATE_SWEEP_DELAYS_MS.length,
      );
      expect(activeTimers).toEqual([]);
      expect(readRawStore()).not.toHaveProperty([
        `${DUPLICATE_SWEEP_KEY_PREFIX}${ACTION_ID}`,
      ]);
    });
  });

  describe('expiry', () => {
    it('keeps an unknown creation outcome armed after the final scheduled check when no issue is listed', async () => {
      createSweeper().schedule({ ...registration, keptIssueUrl: null });

      for (const delayMs of DUPLICATE_SWEEP_DELAYS_MS) {
        nowMs = T0 + delayMs;
        await fireArmedTimer();
      }

      expect(storedSweep(ACTION_ID)).toMatchObject({
        keptIssueUrl: null,
        sweepPending: true,
      });
      expect(activeTimers).toHaveLength(1);
    });

    it('keeps the sweep armed when the final duplicate listing fails', async () => {
      issueRepository.listIssuesCreatedSince.mockRejectedValue(
        new Error('listing unavailable'),
      );
      createSweeper().schedule(registration);

      for (const delayMs of DUPLICATE_SWEEP_DELAYS_MS) {
        nowMs = T0 + delayMs;
        await fireArmedTimer();
      }

      expect(storedSweep(ACTION_ID)).toMatchObject({ sweepPending: true });
      expect(activeTimers).toHaveLength(1);
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
    });

    it('deletes the record after one last duplicate listing when the run happens after the 24 hour expiry', async () => {
      createSweeper().schedule(registration);

      nowMs = T0 + DUPLICATE_SWEEP_EXPIRY_MS + MINUTE_MS;
      await fireArmedTimer();

      expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledTimes(1);
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      expect(readRawStore()).not.toHaveProperty([
        `${DUPLICATE_SWEEP_KEY_PREFIX}${ACTION_ID}`,
      ]);
      expect(activeTimers).toEqual([]);
    });

    it.each([
      [
        'created exactly 24 hours earlier',
        { createdAtMs: T0 - DUPLICATE_SWEEP_EXPIRY_MS, nextDelayIndex: 0 },
        1,
      ],
      [
        'created more than 24 hours earlier',
        {
          createdAtMs: T0 - DUPLICATE_SWEEP_EXPIRY_MS - MINUTE_MS,
          nextDelayIndex: 0,
        },
        1,
      ],
      [
        'past its last delay',
        { createdAtMs: T0 - 2 * MINUTE_MS, nextDelayIndex: 5 },
        0,
      ],
    ])(
      'resume drops a record %s with no timer armed',
      async (_name, seed, expectedListings) => {
        seedSweepRecord(seed);

        nowMs = T0;
        createSweeper().resume();
        await flushAsync();

        expect(readRawStore()).not.toHaveProperty([
          `${DUPLICATE_SWEEP_KEY_PREFIX}${ACTION_ID}`,
        ]);
        expect(activeTimers).toEqual([]);
        expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledTimes(
          expectedListings,
        );
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      },
    );

    it.each([
      [
        'the delayed run lookup',
        { createdAtMs: T0 - 5 * MINUTE_MS, nextDelayIndex: 2 },
        T0 - 5 * MINUTE_MS + DUPLICATE_SWEEP_DELAYS_MS[2],
      ],
      [
        'the expiry lookup',
        { createdAtMs: T0 - DUPLICATE_SWEEP_EXPIRY_MS, nextDelayIndex: 0 },
        T0,
      ],
    ])(
      'passes the creation-time bound of the record to %s',
      async (_name, seed, fireAtMs) => {
        seedSweepRecord(seed);
        nowMs = T0;
        createSweeper().resume();
        if (activeTimers.length > 0) {
          nowMs = fireAtMs;
          await fireArmedTimer();
        }
        await flushAsync();

        expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledWith(
          expect.objectContaining({
            actionId: ACTION_ID,
            createdNotBeforeMs: seed.createdAtMs - CREATION_BOUND_MARGIN_MS,
          }),
        );
      },
    );

    it('at expiry closes every still-open duplicate of the kept issue and logs the kept and duplicate URLs', async () => {
      createSweeper().schedule(registration);
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
        listedItem(ORIGINAL_URL, ACTION_ID),
        listedItem(KEPT_URL, ACTION_ID),
      ]);

      nowMs = T0 + DUPLICATE_SWEEP_EXPIRY_MS + MINUTE_MS;
      await fireArmedTimer();

      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        ORIGINAL_URL,
        'not_planned',
      );
      expect(storedSweep(ACTION_ID)).toBeUndefined();
      const messages = consoleErrorSpy.mock.calls.map((args: unknown[]) =>
        String(args[0]),
      );
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(ACTION_ID);
      expect(messages[0]).toContain(KEPT_URL);
      expect(messages[0]).toContain(ORIGINAL_URL);
    });

    it('at expiry with no kept issue keeps the oldest open issue, closes the newer duplicates, and logs every open issue URL found for the action', async () => {
      createSweeper().schedule({ ...registration, keptIssueUrl: null });
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
        listedItem(ORIGINAL_URL, ACTION_ID),
        listedItem(KEPT_URL, ACTION_ID),
      ]);

      nowMs = T0 + DUPLICATE_SWEEP_EXPIRY_MS + MINUTE_MS;
      await fireArmedTimer();

      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        KEPT_URL,
        'not_planned',
      );
      const messages = consoleErrorSpy.mock.calls.map((args: unknown[]) =>
        String(args[0]),
      );
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(ORIGINAL_URL);
      expect(messages[0]).toContain(KEPT_URL);
    });
  });

  describe('resume', () => {
    it('arms the remaining time to the next delay of a record created 5 minutes earlier, and running it closes the duplicate', async () => {
      seedSweepRecord({ createdAtMs: T0 - 5 * MINUTE_MS, nextDelayIndex: 2 });
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
        listedItem(ORIGINAL_URL, ACTION_ID),
        listedItem(KEPT_URL, ACTION_ID),
      ]);

      nowMs = T0;
      createSweeper().resume();

      expect(activeTimers.map((timer) => timer.delayMs)).toEqual([
        5 * MINUTE_MS,
      ]);

      nowMs = T0 + 5 * MINUTE_MS;
      await fireArmedTimer();

      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        ORIGINAL_URL,
        'not_planned',
      );
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalledWith(
        KEPT_URL,
        expect.anything(),
      );
      expect(storedSweep(ACTION_ID)).toMatchObject({ nextDelayIndex: 3 });
      expect(activeTimers.map((timer) => timer.delayMs)).toEqual([
        20 * MINUTE_MS,
      ]);
    });

    it('runs a record whose due time has passed in a fresh process at once (0 ms)', async () => {
      seedSweepRecord({ createdAtMs: T0 - 30 * MINUTE_MS, nextDelayIndex: 0 });
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
        listedItem(ORIGINAL_URL, ACTION_ID),
        listedItem(KEPT_URL, ACTION_ID),
      ]);

      nowMs = T0;
      createSweeper().resume();

      expect(activeTimers.map((timer) => timer.delayMs)).toEqual([0]);

      await fireArmedTimer();

      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        ORIGINAL_URL,
        'not_planned',
      );
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalledWith(
        KEPT_URL,
        expect.anything(),
      );
    });

    it('arms nothing when the store holds no duplicate sweep record', () => {
      nowMs = T0;
      createSweeper().resume();

      expect(setTimer).not.toHaveBeenCalled();
      expect(readConsoleActionRecords(storeDir, nowMs)).toEqual({});
    });
  });

  describe('registration without a kept issue', () => {
    it('adopts the oldest open issue, records it as the action result, and closes the other open duplicates', async () => {
      createSweeper().schedule({ ...registration, keptIssueUrl: null });
      nowMs = T0 + MINUTE_MS;
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
        listedItem(KEPT_URL, ACTION_ID),
        listedItem(ORIGINAL_URL, ACTION_ID),
        listedItem(
          'https://github.com/acme-labs/portal/issues/80',
          ACTION_ID,
          'closed',
        ),
      ]);

      await fireArmedTimer();

      expect(
        readConsoleActionRecords(storeDir, nowMs)[ACTION_ID]?.body,
      ).toEqual({
        ok: false,
        issueCreated: true,
        issueUrl: ORIGINAL_URL,
        completedSteps: [],
        duplicateCheckPending: false,
      });
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        KEPT_URL,
        'not_planned',
      );
      expect(storedSweep(ACTION_ID)).toMatchObject({
        keptIssueUrl: ORIGINAL_URL,
      });
    });

    it('keeps the issue a completed resubmission already recorded, and does not overwrite that success with a failure record', async () => {
      writeConsoleActionRecord(
        storeDir,
        ACTION_ID,
        {
          recordedAtMs: T0,
          statusCode: 200,
          body: { ok: true, issueUrl: KEPT_URL },
        },
        T0,
      );
      createSweeper().schedule({ ...registration, keptIssueUrl: null });
      nowMs = T0 + MINUTE_MS;
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
        listedItem(ORIGINAL_URL, ACTION_ID),
        listedItem(KEPT_URL, ACTION_ID),
      ]);

      await fireArmedTimer();

      expect(
        readConsoleActionRecords(storeDir, nowMs)[ACTION_ID]?.body,
      ).toEqual({ ok: true, issueUrl: KEPT_URL });
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
      expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
        ORIGINAL_URL,
        'not_planned',
      );
      expect(storedSweep(ACTION_ID)).toMatchObject({
        keptIssueUrl: KEPT_URL,
      });
    });

    it('records nothing and closes nothing while no open issue exists for the action', async () => {
      createSweeper().schedule({ ...registration, keptIssueUrl: null });
      nowMs = T0 + MINUTE_MS;
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
        listedItem(KEPT_URL, ACTION_ID, 'closed'),
      ]);

      await fireArmedTimer();

      expect(readConsoleActionRecords(storeDir, nowMs)[ACTION_ID]).toBe(
        undefined,
      );
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(storedSweep(ACTION_ID)).toMatchObject({ keptIssueUrl: null });
    });
  });

  describe('persistence failures at the final scheduled delay', () => {
    it('keeps an adoption sweep armed when recording the adopted issue fails, then adopts it on a later pass', async () => {
      seedSweepRecord({
        createdAtMs: T0,
        nextDelayIndex: DUPLICATE_SWEEP_DELAYS_MS.length - 1,
        keptIssueUrl: null,
      });
      issueRepository.listIssuesCreatedSince.mockResolvedValue([
        listedItem(ORIGINAL_URL, ACTION_ID),
      ]);
      const writeRecord = jest
        .spyOn(consoleActionResultStore, 'writeConsoleActionRecord')
        .mockImplementationOnce(() => false);
      try {
        createSweeper().resume();
        nowMs =
          T0 + DUPLICATE_SWEEP_DELAYS_MS[DUPLICATE_SWEEP_DELAYS_MS.length - 1];
        await fireArmedTimer();

        expect(storedSweep(ACTION_ID)).toMatchObject({
          keptIssueUrl: null,
          sweepPending: true,
        });
        expect(activeTimers).toHaveLength(1);

        nowMs += 60 * MINUTE_MS;
        await fireArmedTimer();

        expect(writeRecord).toHaveBeenCalled();
        expect(storedSweep(ACTION_ID)).toMatchObject({
          keptIssueUrl: ORIGINAL_URL,
        });
      } finally {
        writeRecord.mockRestore();
      }
    });

    it('keeps the sweep armed at the final delay while the known kept issue is not yet listed', async () => {
      seedSweepRecord({
        createdAtMs: T0,
        nextDelayIndex: DUPLICATE_SWEEP_DELAYS_MS.length - 1,
      });
      issueRepository.listIssuesCreatedSince.mockResolvedValue([]);
      createSweeper().resume();
      nowMs =
        T0 + DUPLICATE_SWEEP_DELAYS_MS[DUPLICATE_SWEEP_DELAYS_MS.length - 1];

      await fireArmedTimer();

      expect(activeTimers).toHaveLength(1);
      expect(storedSweep(ACTION_ID)).toMatchObject({
        keptIssueUrl: KEPT_URL,
        sweepPending: true,
      });
    });

    it('re-arms the sweep and retains the record when both final-pass record writes fail', async () => {
      seedSweepRecord({
        createdAtMs: T0,
        nextDelayIndex: DUPLICATE_SWEEP_DELAYS_MS.length - 1,
      });
      issueRepository.listIssuesCreatedSince.mockResolvedValue([
        listedItem(KEPT_URL, ACTION_ID),
      ]);
      const writeRecord = jest
        .spyOn(consoleActionResultStore, 'writeConsoleActionRecord')
        .mockReturnValue(false);
      try {
        createSweeper().resume();
        nowMs =
          T0 + DUPLICATE_SWEEP_DELAYS_MS[DUPLICATE_SWEEP_DELAYS_MS.length - 1];
        await fireArmedTimer();

        expect(activeTimers).toHaveLength(1);
        expect(storedSweep(ACTION_ID)).toBeDefined();
        expect(consoleErrorSpy).toHaveBeenCalledWith(
          '[duplicateSweep] record write failed twice, keeping the stored record for the next pass:',
          { actionId: ACTION_ID },
        );
      } finally {
        writeRecord.mockRestore();
      }
    });
  });

  describe('adoption resume failure', () => {
    const resumeError = new Error('project placement failed');

    const scheduleAdoptionWithResume = (
      resumeAdoptedCreation: () => Promise<unknown>,
    ): void => {
      createSweeper().schedule(
        { ...registration, keptIssueUrl: null },
        resumeAdoptedCreation,
      );
      nowMs = T0 + MINUTE_MS;
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
        listedItem(ORIGINAL_URL, ACTION_ID),
      ]);
    };

    const expectAdoptedFailureKept = (): void => {
      expect(
        readConsoleActionRecords(storeDir, nowMs)[ACTION_ID]?.body,
      ).toEqual({
        ok: false,
        issueCreated: true,
        issueUrl: ORIGINAL_URL,
        completedSteps: [],
        duplicateCheckPending: false,
      });
      expect(storedSweep(ACTION_ID)).toMatchObject({
        nextDelayIndex: 1,
        keptIssueUrl: ORIGINAL_URL,
      });
      expect(activeTimers.map((timer) => timer.delayMs)).toEqual([
        2 * MINUTE_MS,
      ]);
    };

    it('logs the error with console.error when the continuation rejects, and does not throw out of the sweep', async () => {
      const resumeAdoptedCreation = jest.fn(() => Promise.reject(resumeError));
      scheduleAdoptionWithResume(resumeAdoptedCreation);

      await fireArmedTimer();

      expect(resumeAdoptedCreation).toHaveBeenCalledTimes(1);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '[duplicateSweep] adopted creation resume failed:',
        { actionId: ACTION_ID },
        resumeError,
      );
      expectAdoptedFailureKept();
    });

    it.each([
      ['rejects with an Error', () => Promise.reject(resumeError)],
      [
        'resolves with a non-success status body',
        () => Promise.resolve({ statusCode: 500, body: { ok: false } }),
      ],
    ])(
      'keeps the adopted action a failure and completes the sweep when the continuation %s',
      async (_name, resumeAdoptedCreation) => {
        const resumeSpy = jest.fn(resumeAdoptedCreation);
        scheduleAdoptionWithResume(resumeSpy);

        await fireArmedTimer();

        expect(resumeSpy).toHaveBeenCalledTimes(1);
        expect(consoleErrorSpy.mock.calls).toContainEqual(
          expect.arrayContaining([expect.stringContaining('[duplicateSweep]')]),
        );
        expectAdoptedFailureKept();
      },
    );
  });

  describe('adoption resume retry on later passes', () => {
    const adoptedSuccessBody = { ok: true, issueUrl: ORIGINAL_URL };
    const failure = (): Promise<unknown> =>
      Promise.resolve({ statusCode: 500, body: { ok: false } });
    const success = (): Promise<unknown> =>
      Promise.resolve({ statusCode: 200, body: adoptedSuccessBody });

    const scheduleAdoption = (resume: () => Promise<unknown>): void => {
      createSweeper().schedule({ ...registration, keptIssueUrl: null }, resume);
      nowMs = T0 + MINUTE_MS;
      issueRepository.listIssuesCreatedSince.mockResolvedValue([
        listedItem(ORIGINAL_URL, ACTION_ID),
      ]);
    };

    it('retries the resume on the next pass after a failure, records success once it succeeds, and never closes or creates another issue', async () => {
      const resume = jest
        .fn<Promise<unknown>, []>()
        .mockImplementationOnce(failure)
        .mockImplementationOnce(success);
      scheduleAdoption(resume);

      await fireArmedTimer();
      expect(storedSweep(ACTION_ID)).toMatchObject({ resumePending: true });
      expect(
        readConsoleActionRecords(storeDir, nowMs)[ACTION_ID]?.statusCode,
      ).toBe(500);

      nowMs = T0 + 3 * MINUTE_MS;
      await fireArmedTimer();

      expect(resume).toHaveBeenCalledTimes(2);
      expect(
        readConsoleActionRecords(storeDir, nowMs)[ACTION_ID],
      ).toMatchObject({ statusCode: 200, body: adoptedSuccessBody });
      expect(storedSweep(ACTION_ID)).toMatchObject({ resumePending: false });
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();

      nowMs = T0 + 10 * MINUTE_MS;
      await fireArmedTimer();
      expect(resume).toHaveBeenCalledTimes(2);
    });

    it('keeps retrying past the last scheduled delay while the resume is pending, and stops resuming once the record expires without touching any issue', async () => {
      const resume = jest.fn<Promise<unknown>, []>(failure);
      scheduleAdoption(resume);

      await fireArmedTimer();
      for (const minutes of [3, 10, 30, 60, 120, 180]) {
        nowMs = T0 + minutes * MINUTE_MS;
        await fireArmedTimer();
      }

      expect(resume).toHaveBeenCalledTimes(7);
      expect(storedSweep(ACTION_ID)).toMatchObject({ resumePending: true });
      expect(activeTimers.map((timer) => timer.delayMs)).toEqual([
        60 * MINUTE_MS,
      ]);

      nowMs = T0 + DUPLICATE_SWEEP_EXPIRY_MS + MINUTE_MS;
      await fireArmedTimer();

      expect(resume).toHaveBeenCalledTimes(7);
      expect(storedSweep(ACTION_ID)).toBeUndefined();
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(
        consoleErrorSpy.mock.calls.map((args: unknown[]) => String(args[0])),
      ).toContainEqual(
        expect.stringContaining(
          `keptIssueUrl=${ORIGINAL_URL} resumePending=true`,
        ),
      );
    });

    it('stops retrying when the UI re-sent request has already recorded the creation as a success', async () => {
      const resume = jest.fn<Promise<unknown>, []>(failure);
      scheduleAdoption(resume);
      await fireArmedTimer();

      writeConsoleActionRecord(
        storeDir,
        ACTION_ID,
        {
          recordedAtMs: nowMs,
          statusCode: 200,
          body: adoptedSuccessBody,
        },
        nowMs,
      );
      nowMs = T0 + 3 * MINUTE_MS;
      await fireArmedTimer();

      expect(resume).toHaveBeenCalledTimes(1);
      expect(storedSweep(ACTION_ID)).toMatchObject({ resumePending: false });
    });

    it('retries a pending resume right at server start even when every scheduled delay has passed', async () => {
      const record: DuplicateSweepRecord = {
        ...registration,
        createdAtMs: T0 - 2 * 60 * MINUTE_MS,
        nextDelayIndex: DUPLICATE_SWEEP_DELAYS_MS.length,
        resumePending: true,
      };
      writeConsoleActionRecord(
        storeDir,
        `${DUPLICATE_SWEEP_KEY_PREFIX}${ACTION_ID}`,
        {
          recordedAtMs: T0,
          statusCode: 200,
          body: { duplicateSweep: record },
        },
        T0,
      );
      const rebuilt = jest.fn(success);
      createDuplicateSweeper({
        storeDir,
        resolveIssueRepository: () => issueRepository,
        now: () => nowMs,
        setTimer,
        clearTimer,
        resumeAdoptedCreationFor: () => rebuilt,
      }).resume();

      expect(activeTimers.map((timer) => timer.delayMs)).toEqual([0]);
      issueRepository.listIssuesCreatedSince.mockResolvedValue([
        listedItem(ORIGINAL_URL, ACTION_ID),
      ]);
      await fireArmedTimer();

      expect(rebuilt).toHaveBeenCalledTimes(1);
      expect(
        readConsoleActionRecords(storeDir, nowMs)[ACTION_ID],
      ).toMatchObject({ statusCode: 200, body: adoptedSuccessBody });
    });

    it('retries after a process restart through the continuation rebuilt from the persisted pending flag', async () => {
      const resume = jest.fn<Promise<unknown>, []>(failure);
      scheduleAdoption(resume);
      await fireArmedTimer();

      activeTimers.length = 0;
      const rebuilt = jest.fn(success);
      nowMs = T0 + 3 * MINUTE_MS;
      createDuplicateSweeper({
        storeDir,
        resolveIssueRepository: () => issueRepository,
        now: () => nowMs,
        setTimer,
        clearTimer,
        resumeAdoptedCreationFor: () => rebuilt,
      }).resume();
      await fireArmedTimer();

      expect(rebuilt).toHaveBeenCalledTimes(1);
      expect(
        readConsoleActionRecords(storeDir, nowMs)[ACTION_ID],
      ).toMatchObject({ statusCode: 200, body: adoptedSuccessBody });
    });
  });

  describe('adoption after a process restart', () => {
    it('completes placement, Story and Agent once for the adopted issue through the continuation the restarted sweeper gets from its options, and records the success without a second create', async () => {
      const createIssue = jest.fn(() => ORIGINAL_URL);
      const placeInProject = jest.fn();
      const setStory = jest.fn();
      const setAgent = jest.fn();
      const firstProcessContinuation = jest.fn(() =>
        Promise.resolve({ statusCode: 200, body: { ok: true } }),
      );
      const resumeAdoptedCreationFor = jest.fn(
        (record: DuplicateSweepRecord) => (): Promise<unknown> => {
          placeInProject({
            projectUrl: record.requestedSettings.projectUrl,
            issueUrl: ORIGINAL_URL,
          });
          setStory({
            storyName: record.requestedSettings.storyName,
            issueUrl: ORIGINAL_URL,
          });
          setAgent({
            agentOptionId: record.requestedSettings.agentOptionId,
            issueUrl: ORIGINAL_URL,
          });
          return Promise.resolve({
            statusCode: 200,
            body: { ok: true, issueUrl: ORIGINAL_URL },
          });
        },
      );

      createIssue();
      const firstProcess = createSweeper();
      firstProcess.schedule(
        { ...registration, keptIssueUrl: null },
        firstProcessContinuation,
      );
      firstProcess.stop();

      nowMs = T0 + MINUTE_MS;
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
        listedItem(ORIGINAL_URL, ACTION_ID),
      ]);
      const restartedOptions = {
        storeDir,
        resolveIssueRepository: () => issueRepository,
        now: () => nowMs,
        setTimer,
        clearTimer,
        resumeAdoptedCreationFor,
      };
      const restarted = createDuplicateSweeper(restartedOptions);
      restarted.resume();
      await fireArmedTimer();

      expect(createIssue).toHaveBeenCalledTimes(1);
      expect(firstProcessContinuation).not.toHaveBeenCalled();
      expect(resumeAdoptedCreationFor).toHaveBeenCalledTimes(1);
      expect(placeInProject).toHaveBeenCalledTimes(1);
      expect(placeInProject).toHaveBeenCalledWith({
        projectUrl: registration.requestedSettings.projectUrl,
        issueUrl: ORIGINAL_URL,
      });
      expect(setStory).toHaveBeenCalledTimes(1);
      expect(setStory).toHaveBeenCalledWith({
        storyName: registration.requestedSettings.storyName,
        issueUrl: ORIGINAL_URL,
      });
      expect(setAgent).toHaveBeenCalledTimes(1);
      expect(setAgent).toHaveBeenCalledWith({
        agentOptionId: registration.requestedSettings.agentOptionId,
        issueUrl: ORIGINAL_URL,
      });
      const entry = readConsoleActionRecords(storeDir, nowMs)[ACTION_ID];
      expect(entry?.statusCode).toBeGreaterThanOrEqual(200);
      expect(entry?.statusCode).toBeLessThan(300);
      expect(entry?.body).toMatchObject({ ok: true });
    });
  });

  describe('creator lookup failure', () => {
    it.each([
      ['an Error instance', new Error('Bad credentials')],
      ['a non-Error string', 'token revoked'],
    ])(
      'logs the error when the creator lookup throws %s, closes no issue, keeps the sweep record, and resolves the creator at the next delay',
      async (_name, lookupError) => {
        issueRepository.getAuthenticatedUserLogin.mockRejectedValueOnce(
          lookupError,
        );
        createSweeper().schedule({ ...registration, creator: null });

        nowMs = T0 + MINUTE_MS;
        await fireArmedTimer();

        expect(consoleErrorSpy).toHaveBeenCalledWith(
          '[duplicateSweep] duplicate listing failed:',
          { actionId: ACTION_ID },
          lookupError,
        );
        expect(issueRepository.listIssuesCreatedSince).not.toHaveBeenCalled();
        expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
        expect(storedSweep(ACTION_ID)).toMatchObject({
          creator: null,
          nextDelayIndex: 1,
        });
        expect(activeTimers.map((timer) => timer.delayMs)).toEqual([
          2 * MINUTE_MS,
        ]);

        issueRepository.getAuthenticatedUserLogin.mockResolvedValueOnce(
          'alice',
        );
        issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
          listedItem(ORIGINAL_URL, ACTION_ID),
          listedItem(KEPT_URL, ACTION_ID),
        ]);
        nowMs = T0 + 3 * MINUTE_MS;
        await fireArmedTimer();

        expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledWith({
          owner: 'acme-labs',
          repositoryName: 'portal',
          creator: 'alice',
          title: 'Task',
          actionId: ACTION_ID,
          createdNotBeforeMs: T0 - CREATION_BOUND_MARGIN_MS,
        });
        expect(issueRepository.closeIssueByUrl).toHaveBeenCalledTimes(1);
        expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
          ORIGINAL_URL,
          'not_planned',
        );
      },
    );
  });

  describe('persistent creator lookup failure', () => {
    it.each([
      ['an Error instance', new Error('Bad credentials')],
      ['a non-Error string', 'token revoked'],
    ])(
      'keeps the record and retries at the last delay without closing anything while the creator lookup rejects with %s, then closes only the duplicates once it succeeds',
      async (_name, lookupError) => {
        const lastDelayMs =
          DUPLICATE_SWEEP_DELAYS_MS[DUPLICATE_SWEEP_DELAYS_MS.length - 1];
        const extraAttempts = 3;
        issueRepository.getAuthenticatedUserLogin.mockRejectedValue(
          lookupError,
        );
        issueRepository.listIssuesCreatedSince.mockResolvedValue([
          listedItem(ORIGINAL_URL, ACTION_ID),
          listedItem(KEPT_URL, ACTION_ID),
        ]);
        createSweeper().schedule({ ...registration, creator: null });

        for (const delayMs of DUPLICATE_SWEEP_DELAYS_MS) {
          nowMs = T0 + delayMs;
          await expect(fireArmedTimer()).resolves.toBeUndefined();
        }
        for (let extra = 0; extra < extraAttempts; extra += 1) {
          nowMs += lastDelayMs;
          await expect(fireArmedTimer()).resolves.toBeUndefined();
          expect(activeTimers.map((timer) => timer.delayMs)).toEqual([
            lastDelayMs,
          ]);
        }

        const attempts = DUPLICATE_SWEEP_DELAYS_MS.length + extraAttempts;
        expect(issueRepository.getAuthenticatedUserLogin).toHaveBeenCalledTimes(
          attempts,
        );
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
        const lookupFailureLogs = consoleErrorSpy.mock.calls.filter(
          (args: unknown[]) =>
            String(args[0]).includes('[duplicateSweep]') &&
            args[2] === lookupError,
        );
        expect(lookupFailureLogs).toHaveLength(attempts);
        expect(storedSweep(ACTION_ID)).toMatchObject({
          actionId: ACTION_ID,
          creator: null,
        });

        issueRepository.getAuthenticatedUserLogin.mockResolvedValue('alice');
        nowMs += lastDelayMs;
        await expect(fireArmedTimer()).resolves.toBeUndefined();

        expect(issueRepository.closeIssueByUrl).toHaveBeenCalledWith(
          ORIGINAL_URL,
          'not_planned',
        );
        expect(
          issueRepository.closeIssueByUrl.mock.calls.map(([url]) => url),
        ).not.toContain(KEPT_URL);
      },
    );
  });

  describe('scheduling the same action twice', () => {
    it('keeps the original creation time and index, and leaves exactly one armed timer', () => {
      const sweeper = createSweeper();
      sweeper.schedule(registration);

      nowMs = T0 + 10_000;
      sweeper.schedule(registration);

      expect(storedSweep(ACTION_ID)).toMatchObject({ createdAtMs: T0 });
      expect(storedSweep(ACTION_ID)).toMatchObject({ nextDelayIndex: 0 });
      expect(clearTimer).toHaveBeenCalledTimes(1);
      expect(activeTimers.map((timer) => timer.delayMs)).toEqual([50_000]);
    });

    it('stop clears the timer that is still armed', () => {
      const sweeper = createSweeper();
      sweeper.schedule(registration);
      nowMs = T0 + 10_000;
      sweeper.schedule(registration);

      sweeper.stop();

      expect(activeTimers).toEqual([]);
      expect(clearTimer).toHaveBeenCalledTimes(2);
    });
  });

  describe('expiry of a record whose creator is not known', () => {
    const lookupError = new Error('user lookup unavailable');

    it.each([
      ['creator null', null],
      ['creator known', 'alice'],
    ])(
      'removes a record whose creator is %s at expiry, closes nothing, and logs the expiry naming the action id and the kept issue',
      async (_name, creator) => {
        issueRepository.getAuthenticatedUserLogin.mockRejectedValue(
          lookupError,
        );
        createSweeper().schedule({ ...registration, creator });

        nowMs = T0 + DUPLICATE_SWEEP_EXPIRY_MS + MINUTE_MS;
        await fireArmedTimer();

        expect(storedSweep(ACTION_ID)).toBeUndefined();
        expect(activeTimers).toEqual([]);
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
        const messages = consoleErrorSpy.mock.calls.map((args: unknown[]) =>
          String(args[0]),
        );
        const expiryMessage = messages[messages.length - 1];
        expect(expiryMessage).toMatch(
          /^\[duplicateSweep\] sweep record expired/,
        );
        expect(expiryMessage).toContain(ACTION_ID);
        expect(expiryMessage).toContain(KEPT_URL);
      },
    );

    it.each<[string, string | null, string]>([
      ['a kept URL', KEPT_URL, KEPT_URL],
      ['a null kept URL', null, 'null'],
    ])(
      'logs one error at expiry naming the action id and %s, lists once and closes none',
      async (_name, keptIssueUrl, expectedKeptToken) => {
        createSweeper().schedule({
          ...registration,
          creator: 'alice',
          keptIssueUrl,
        });

        nowMs = T0 + DUPLICATE_SWEEP_EXPIRY_MS + MINUTE_MS;
        await fireArmedTimer();

        expect(storedSweep(ACTION_ID)).toBeUndefined();
        expect(issueRepository.listIssuesCreatedSince).toHaveBeenCalledTimes(1);
        expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
        expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
        const messages = consoleErrorSpy.mock.calls.map((args: unknown[]) =>
          String(args[0]),
        );
        expect(messages).toHaveLength(1);
        expect(messages[0]).toMatch(/^\[duplicateSweep\]/);
        expect(messages[0]).toContain(ACTION_ID);
        expect(messages[0]).toContain(expectedKeptToken);
      },
    );
  });

  describe('adoption of a legacy record without a creation request', () => {
    it('keeps the adopted action a failure, resumes nothing, and logs an error naming the action id', async () => {
      const resumeAdoptedCreationFor = jest.fn(() => undefined);
      createDuplicateSweeper({
        storeDir,
        resolveIssueRepository: () => issueRepository,
        now: () => nowMs,
        setTimer,
        clearTimer,
        resumeAdoptedCreationFor,
      }).schedule({ ...registration, keptIssueUrl: null });
      nowMs = T0 + MINUTE_MS;
      issueRepository.listIssuesCreatedSince.mockResolvedValueOnce([
        listedItem(ORIGINAL_URL, ACTION_ID),
      ]);

      await fireArmedTimer();

      expect(resumeAdoptedCreationFor).toHaveBeenCalledTimes(1);
      expect(
        readConsoleActionRecords(storeDir, nowMs)[ACTION_ID],
      ).toMatchObject({
        statusCode: 500,
        body: { ok: false, issueUrl: ORIGINAL_URL },
      });
      expect(issueRepository.createCommentByUrl).not.toHaveBeenCalled();
      expect(issueRepository.closeIssueByUrl).not.toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('[duplicateSweep]'),
        expect.objectContaining({ actionId: ACTION_ID }),
      );
    });
  });
});
