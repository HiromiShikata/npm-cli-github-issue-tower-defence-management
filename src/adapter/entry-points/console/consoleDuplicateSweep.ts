import {
  createActionMarkerLine,
  type IssueRepository,
} from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import { parseNameWithOwner } from './nameWithOwner';
import {
  deleteConsoleActionRecord,
  readRawConsoleActionRecords,
  writeConsoleActionRecord,
} from './consoleActionResultStore';

export { createActionMarkerLine };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const DUPLICATE_SWEEP_DELAYS_MS: readonly number[] = [
  1, 3, 10, 30, 60,
].map((minutes) => minutes * MINUTE_MS);
export const DUPLICATE_SWEEP_EXPIRY_MS = 24 * HOUR_MS;
export const DUPLICATE_SWEEP_KEY_PREFIX = 'duplicate-sweep:';

export type DuplicateSweepCreationRequest = {
  pjcode: string;
  body: string | null;
  referenceUrl: string | null;
};

export type DuplicateSweepRecord = {
  actionId: string;
  nameWithOwner: string;
  creator: string | null;
  title: string;
  keptIssueUrl: string | null;
  createdAtMs: number;
  nextDelayIndex: number;
  requestedSettings: {
    projectUrl: string;
    storyName: string;
    agentOptionId: string | null;
  };
  creationRequest?: DuplicateSweepCreationRequest;
  resumePending?: boolean;
  sweepPending?: boolean;
};

export type DuplicateSweepRegistration = Omit<
  DuplicateSweepRecord,
  'createdAtMs' | 'nextDelayIndex'
>;

export type DuplicateSweepIssueRepository = Pick<
  IssueRepository,
  'listIssuesCreatedSince' | 'closeIssueByUrl' | 'getAuthenticatedUserLogin'
> & {
  createCommentByUrl: (
    issueOrPrUrl: string,
    commentBody: string,
  ) => Promise<unknown>;
};

export type DuplicateSweeperOptions = {
  storeDir: string;
  resolveIssueRepository: (proxyUrl: string) => DuplicateSweepIssueRepository;
  delaysMs?: readonly number[];
  expiryMs?: number;
  now?: () => number;
  setTimer?: (run: () => void, delayMs: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  resumeAdoptedCreationFor?: (
    record: DuplicateSweepRecord,
  ) => (() => Promise<unknown>) | undefined;
};

export type DuplicateSweeper = {
  schedule(
    registration: DuplicateSweepRegistration,
    resumeAdoptedCreation?: () => Promise<unknown>,
  ): void;
  resume(): void;
  stop(): void;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isDuplicateSweepCreationRequest = (
  value: unknown,
): value is DuplicateSweepCreationRequest =>
  isRecord(value) &&
  typeof value.pjcode === 'string' &&
  (value.body === null || typeof value.body === 'string') &&
  (value.referenceUrl === null || typeof value.referenceUrl === 'string');

const isDuplicateSweepRecord = (
  value: unknown,
): value is DuplicateSweepRecord => {
  if (!isRecord(value)) return false;
  const settings: unknown = value.requestedSettings;
  return (
    typeof value.actionId === 'string' &&
    typeof value.nameWithOwner === 'string' &&
    (value.creator === null || typeof value.creator === 'string') &&
    typeof value.title === 'string' &&
    (value.keptIssueUrl === null || typeof value.keptIssueUrl === 'string') &&
    typeof value.createdAtMs === 'number' &&
    typeof value.nextDelayIndex === 'number' &&
    isRecord(settings) &&
    typeof settings.projectUrl === 'string' &&
    typeof settings.storyName === 'string' &&
    (settings.agentOptionId === null ||
      typeof settings.agentOptionId === 'string') &&
    (value.resumePending === undefined ||
      typeof value.resumePending === 'boolean') &&
    (value.sweepPending === undefined ||
      typeof value.sweepPending === 'boolean') &&
    (value.creationRequest === undefined ||
      isDuplicateSweepCreationRequest(value.creationRequest))
  );
};

const isNodeTimer = (
  handle: unknown,
): handle is ReturnType<typeof setTimeout> =>
  handle instanceof Object && 'hasRef' in handle && 'unref' in handle;

const closeCommentFor = (keptIssueUrl: string): string =>
  `Closed as not planned: duplicate of ${keptIssueUrl}. GitHub created this issue for the same task submission as ${keptIssueUrl}; the issue reported to the user is kept.`;

const issueNumberOfUrl = (url: string): number =>
  Number(url.slice(url.lastIndexOf('/') + 1));

const completedIssueUrlOf = (
  storeDir: string,
  actionId: string,
): string | null => {
  const entry = readRawConsoleActionRecords(storeDir)[actionId];
  if (entry === undefined) return null;
  const issueUrl = entry.body.issueUrl;
  return entry.statusCode >= 200 &&
    entry.statusCode < 300 &&
    entry.body.ok !== false &&
    typeof issueUrl === 'string'
    ? issueUrl
    : null;
};

const repositoryPartsOf = parseNameWithOwner;

const openUrlsMarkedFor = (
  listed: Awaited<
    ReturnType<DuplicateSweepIssueRepository['listIssuesCreatedSince']>
  >,
  marker: string,
): string[] =>
  listed
    .filter((item) => item.body.includes(marker) && item.state === 'open')
    .map((item) => item.url);

const oldestUrlOf = (urls: readonly string[]): string | null =>
  urls.reduce<string | null>(
    (oldest, url) =>
      oldest === null || issueNumberOfUrl(url) < issueNumberOfUrl(oldest)
        ? url
        : oldest,
    null,
  );

export const createDuplicateSweeper = (
  options: DuplicateSweeperOptions,
): DuplicateSweeper => {
  const { storeDir, resolveIssueRepository } = options;
  const delaysMs = options.delaysMs ?? DUPLICATE_SWEEP_DELAYS_MS;
  const expiryMs = options.expiryMs ?? DUPLICATE_SWEEP_EXPIRY_MS;
  const now = options.now ?? Date.now;
  const setTimer =
    options.setTimer ??
    ((run: () => void, delayMs: number): unknown => {
      const handle = setTimeout(run, delayMs);
      handle.unref();
      return handle;
    });
  const clearTimer =
    options.clearTimer ??
    ((handle: unknown): void => {
      if (isNodeTimer(handle)) clearTimeout(handle);
    });
  const armedTimers = new Map<string, unknown>();
  const adoptionResumes = new Map<string, () => Promise<unknown>>();

  const keyOf = (actionId: string): string =>
    `${DUPLICATE_SWEEP_KEY_PREFIX}${actionId}`;
  const isExpired = (record: DuplicateSweepRecord, nowMs: number): boolean =>
    nowMs - record.createdAtMs >= expiryMs;
  const isExhausted = (record: DuplicateSweepRecord): boolean =>
    record.nextDelayIndex >= delaysMs.length &&
    record.creator !== null &&
    record.resumePending !== true &&
    record.sweepPending !== true;
  const dueDelayMs = (record: DuplicateSweepRecord, nowMs: number): number =>
    Math.max(0, record.createdAtMs + delaysMs[record.nextDelayIndex] - nowMs);
  const retryDelayMs = (record: DuplicateSweepRecord, nowMs: number): number =>
    record.nextDelayIndex < delaysMs.length
      ? dueDelayMs(record, nowMs)
      : delaysMs[delaysMs.length - 1];
  const advancedDelayIndex = (index: number): number =>
    Math.min(index + 1, delaysMs.length);

  const readRecord = (actionId: string): DuplicateSweepRecord | null => {
    const entry = readRawConsoleActionRecords(storeDir)[keyOf(actionId)];
    if (entry === undefined) return null;
    const sweep: unknown = entry.body.duplicateSweep;
    return isDuplicateSweepRecord(sweep) ? sweep : null;
  };
  const writeRecord = (record: DuplicateSweepRecord): boolean => {
    return writeConsoleActionRecord(
      storeDir,
      keyOf(record.actionId),
      {
        recordedAtMs: now(),
        statusCode: 200,
        body: { duplicateSweep: record },
      },
      now(),
    );
  };
  const removeRecord = (actionId: string): void => {
    adoptionResumes.delete(actionId);
    deleteConsoleActionRecord(storeDir, keyOf(actionId), now());
  };

  const cancel = (actionId: string): void => {
    if (!armedTimers.has(actionId)) return;
    clearTimer(armedTimers.get(actionId));
    armedTimers.delete(actionId);
  };
  const arm = (actionId: string, delayMs: number): void => {
    cancel(actionId);
    const handle = setTimer(() => {
      armedTimers.delete(actionId);
      void runSweep(actionId);
    }, delayMs);
    armedTimers.set(actionId, handle);
  };

  const closeDuplicates = async (
    issueRepository: DuplicateSweepIssueRepository,
    record: DuplicateSweepRecord & { keptIssueUrl: string },
    duplicateUrls: string[],
  ): Promise<boolean> => {
    let allSucceeded = true;
    for (const duplicateUrl of duplicateUrls) {
      try {
        await issueRepository.createCommentByUrl(
          duplicateUrl,
          closeCommentFor(record.keptIssueUrl),
        );
      } catch (commentError) {
        console.error(
          '[duplicateSweep] duplicate issue comment failed:',
          { actionId: record.actionId, duplicateUrl },
          commentError,
        );
      }
      try {
        await issueRepository.closeIssueByUrl(duplicateUrl, 'not_planned');
      } catch (closeError) {
        allSucceeded = false;
        console.error(
          '[duplicateSweep] duplicate issue close failed:',
          { actionId: record.actionId, duplicateUrl },
          closeError,
        );
      }
    }
    return allSucceeded;
  };

  const lookupCreator = async (
    issueRepository: DuplicateSweepIssueRepository,
    actionId: string,
  ): Promise<string | null> => {
    try {
      return await issueRepository.getAuthenticatedUserLogin();
    } catch (lookupError) {
      console.error(
        '[duplicateSweep] duplicate listing failed:',
        { actionId },
        lookupError,
      );
      return null;
    }
  };

  const finishExpiry = async (record: DuplicateSweepRecord): Promise<void> => {
    const openIssueUrls: string[] = [];
    if (record.keptIssueUrl !== null) openIssueUrls.push(record.keptIssueUrl);
    try {
      const repositoryParts = repositoryPartsOf(record.nameWithOwner);
      if (repositoryParts === null) return;
      const { owner, repositoryName } = repositoryParts;
      const issueRepository = resolveIssueRepository(
        `https://github.com/${record.nameWithOwner}/issues/0`,
      );
      const creator =
        record.creator ??
        (await lookupCreator(issueRepository, record.actionId));
      if (creator !== null) {
        const listed = await issueRepository.listIssuesCreatedSince({
          owner,
          repositoryName,
          creator,
          title: record.title,
          actionId: record.actionId,
          createdNotBeforeMs: record.createdAtMs - 600_000,
        });
        const openUrls = openUrlsMarkedFor(
          listed,
          createActionMarkerLine(record.actionId),
        );
        for (const url of openUrls) {
          if (!openIssueUrls.includes(url)) openIssueUrls.push(url);
        }
        const keptIssueUrl =
          record.keptIssueUrl ??
          completedIssueUrlOf(storeDir, record.actionId) ??
          oldestUrlOf(openUrls);
        if (keptIssueUrl !== null) {
          await closeDuplicates(
            issueRepository,
            { ...record, keptIssueUrl },
            openUrls.filter((url) => url !== keptIssueUrl),
          );
        }
      }
    } catch (expiryError) {
      console.error(
        '[duplicateSweep] final duplicate listing at expiry failed:',
        { actionId: record.actionId },
        expiryError,
      );
    }
    removeRecord(record.actionId);
    console.error(
      `[duplicateSweep] sweep record expired: actionId=${record.actionId} keptIssueUrl=${record.keptIssueUrl ?? 'null'} resumePending=${String(record.resumePending === true)} openIssueUrls=${openIssueUrls.join(',')}`,
    );
  };

  const attemptAdoptedResume = async (
    record: DuplicateSweepRecord,
  ): Promise<boolean> => {
    const resumeAdoptedCreation =
      adoptionResumes.get(record.actionId) ??
      options.resumeAdoptedCreationFor?.(record);
    if (resumeAdoptedCreation === undefined) {
      console.error(
        `[duplicateSweep] adopted creation cannot be resumed; no continuation could be rebuilt: actionId=${record.actionId}`,
        { actionId: record.actionId },
      );
      return false;
    }
    try {
      const resumeResult: unknown = await resumeAdoptedCreation();
      if (!isRecord(resumeResult) || !isRecord(resumeResult.body)) {
        console.error(
          `[duplicateSweep] adopted creation resume returned an unrecognized result: actionId=${record.actionId}`,
        );
        return false;
      }
      const { statusCode } = resumeResult;
      const ok = resumeResult.body.ok;
      if (
        typeof statusCode !== 'number' ||
        statusCode < 200 ||
        statusCode >= 300 ||
        ok !== true
      ) {
        console.error(
          `[duplicateSweep] adopted creation resume returned a non-success result: actionId=${record.actionId} statusCode=${String(statusCode)} body.ok=${String(ok)}`,
        );
        return false;
      }
      const recorded = writeConsoleActionRecord(
        storeDir,
        record.actionId,
        { recordedAtMs: now(), statusCode, body: resumeResult.body },
        now(),
      );
      if (!recorded) {
        console.error(
          '[duplicateSweep] adopted creation success could not be recorded:',
          { actionId: record.actionId },
        );
      }
      return recorded;
    } catch (resumeError) {
      console.error(
        '[duplicateSweep] adopted creation resume failed:',
        { actionId: record.actionId },
        resumeError,
      );
      return false;
    }
  };

  const sweepDuplicates = async (
    record: DuplicateSweepRecord,
  ): Promise<DuplicateSweepRecord | null> => {
    const repositoryParts = repositoryPartsOf(record.nameWithOwner);
    if (repositoryParts === null) return null;
    const { owner, repositoryName } = repositoryParts;
    const marker = createActionMarkerLine(record.actionId);
    try {
      const issueRepository = resolveIssueRepository(
        `https://github.com/${record.nameWithOwner}/issues/0`,
      );
      const creator =
        record.creator ??
        (await lookupCreator(issueRepository, record.actionId));
      if (creator === null) return null;
      const listed = await issueRepository.listIssuesCreatedSince({
        owner,
        repositoryName,
        creator,
        title: record.title,
        actionId: record.actionId,
        createdNotBeforeMs: record.createdAtMs - 600_000,
      });
      const openUrls = openUrlsMarkedFor(listed, marker);
      let keptIssueUrl = record.keptIssueUrl;
      let resumePending = record.resumePending === true;
      if (keptIssueUrl === null) {
        keptIssueUrl = completedIssueUrlOf(storeDir, record.actionId);
      }
      if (keptIssueUrl === null) {
        keptIssueUrl = oldestUrlOf(openUrls);
        if (keptIssueUrl === null) return { ...record, sweepPending: true };
        const adopted = writeConsoleActionRecord(
          storeDir,
          record.actionId,
          {
            recordedAtMs: now(),
            statusCode: 500,
            body: {
              ok: false,
              issueCreated: true,
              issueUrl: keptIssueUrl,
              completedSteps: [],
              duplicateCheckPending: false,
            },
          },
          now(),
        );
        if (!adopted) return { ...record, sweepPending: true };
        resumePending = true;
      }
      if (
        resumePending &&
        completedIssueUrlOf(storeDir, record.actionId) !== null
      ) {
        resumePending = false;
      }
      if (resumePending) {
        resumePending = !(await attemptAdoptedResume({
          ...record,
          keptIssueUrl,
        }));
      }
      const swept: DuplicateSweepRecord & { keptIssueUrl: string } = {
        ...record,
        creator,
        keptIssueUrl,
        resumePending,
        sweepPending: false,
      };
      const duplicateUrls = openUrls.filter((url) => url !== keptIssueUrl);
      if (!(await closeDuplicates(issueRepository, swept, duplicateUrls))) {
        swept.sweepPending = true;
      }
      if (!listed.some((item) => item.url === keptIssueUrl)) {
        swept.sweepPending = true;
      }
      return swept;
    } catch (listingError) {
      console.error(
        '[duplicateSweep] duplicate listing failed:',
        { actionId: record.actionId },
        listingError,
      );
      return { ...record, sweepPending: true };
    }
  };

  const runSweep = async (actionId: string): Promise<void> => {
    const record = readRecord(actionId);
    if (record === null) return;
    const nowAtRun = now();
    if (isExpired(record, nowAtRun)) {
      await finishExpiry(record);
      return;
    }
    if (isExhausted(record)) {
      removeRecord(actionId);
      return;
    }
    const swept = await sweepDuplicates(record);
    if (swept === null) {
      const retried: DuplicateSweepRecord = {
        ...record,
        nextDelayIndex: advancedDelayIndex(record.nextDelayIndex),
      };
      writeRecord(retried);
      arm(actionId, retryDelayMs(retried, now()));
      return;
    }
    const next: DuplicateSweepRecord = {
      ...swept,
      nextDelayIndex: advancedDelayIndex(record.nextDelayIndex),
    };
    if (!writeRecord(next)) {
      next.sweepPending = true;
      if (!writeRecord(next)) {
        console.error(
          '[duplicateSweep] record write failed twice, keeping the stored record for the next pass:',
          { actionId },
        );
      }
    }
    if (isExhausted(next)) {
      removeRecord(actionId);
      return;
    }
    arm(actionId, retryDelayMs(next, now()));
  };

  const schedule = (
    registration: DuplicateSweepRegistration,
    resumeAdoptedCreation?: () => Promise<unknown>,
  ): void => {
    if (resumeAdoptedCreation !== undefined) {
      adoptionResumes.set(registration.actionId, resumeAdoptedCreation);
    }
    const nowAtSchedule = now();
    const existing = readRecord(registration.actionId);
    const continuing =
      existing !== null &&
      !isExpired(existing, nowAtSchedule) &&
      !isExhausted(existing)
        ? existing
        : null;
    const record: DuplicateSweepRecord = {
      ...registration,
      createdAtMs: continuing?.createdAtMs ?? nowAtSchedule,
      nextDelayIndex: continuing?.nextDelayIndex ?? 0,
      ...(continuing?.resumePending === true ? { resumePending: true } : {}),
    };
    writeRecord(record);
    arm(registration.actionId, retryDelayMs(record, nowAtSchedule));
  };

  const resume = (): void => {
    const nowAtResume = now();
    for (const [key, entry] of Object.entries(
      readRawConsoleActionRecords(storeDir),
    )) {
      if (!key.startsWith(DUPLICATE_SWEEP_KEY_PREFIX)) continue;
      const actionId = key.slice(DUPLICATE_SWEEP_KEY_PREFIX.length);
      const sweep: unknown = entry.body.duplicateSweep;
      if (!isDuplicateSweepRecord(sweep)) {
        console.error('[duplicateSweep] invalid record skipped:', { key });
        continue;
      }
      if (isExpired(sweep, nowAtResume)) {
        void finishExpiry(sweep);
        continue;
      }
      if (isExhausted(sweep)) {
        removeRecord(actionId);
        continue;
      }
      arm(
        actionId,
        sweep.resumePending === true ? 0 : retryDelayMs(sweep, nowAtResume),
      );
    }
  };

  const stop = (): void => {
    for (const actionId of [...armedTimers.keys()]) {
      cancel(actionId);
    }
  };

  return { schedule, resume, stop };
};
