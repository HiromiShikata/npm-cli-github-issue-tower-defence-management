import {
  DEFAULT_WORKER_LAUNCH_SETTINGS,
  evaluateWorkerLaunchHost,
  memoryFloorMibOf,
  parseRunQueueStateLine,
  type WorkerHostStateReading,
} from './workerLaunchHostSelection';

const NOW = 1_000_000;
const MIB_IN_KIB = 1024;
const GIB_IN_KIB = 1024 * 1024;
const REMOTE_MEMORY_FLOOR_KIB = 36864 * MIB_IN_KIB;
const ROOT_FLOOR_KIB = 5 * GIB_IN_KIB;
const HOME_FLOOR_KIB = 1 * GIB_IN_KIB;

const runQueueLine = (epochSeconds: number, mean: number): string =>
  `${epochSeconds} 0 0 0 0 0 0 0 ${mean} 0 0 ok 0 0 0 0`;

const healthy: WorkerHostStateReading = {
  reachable: true,
  availableMemoryKib: REMOTE_MEMORY_FLOOR_KIB,
  rootAvailableKib: ROOT_FLOOR_KIB,
  homeAvailableKib: HOME_FLOOR_KIB,
  runQueueStateLine: null,
  liveSessionCount: null,
};

const reasonsOf = (
  reading: Partial<WorkerHostStateReading>,
  options: { isLocal?: boolean; priorityDispatch?: boolean } = {},
) =>
  evaluateWorkerLaunchHost({
    isLocal: options.isLocal ?? false,
    reading: { ...healthy, ...reading },
    nowEpochSeconds: NOW,
    settings: DEFAULT_WORKER_LAUNCH_SETTINGS,
    priorityDispatch: options.priorityDispatch ?? false,
  });

describe('evaluateWorkerLaunchHost', () => {
  it.each([
    {
      name: 'mean exactly 600 is admitted',
      reading: { runQueueStateLine: runQueueLine(NOW, 600) },
      expected: [],
    },
    {
      name: 'mean above 600 is refused for cpu',
      reading: { runQueueStateLine: runQueueLine(NOW, 600.01) },
      expected: ['cpu'],
    },
    {
      name: 'no run queue record never refuses for cpu',
      reading: { runQueueStateLine: null },
      expected: [],
    },
    {
      name: 'malformed record never refuses for cpu',
      reading: { runQueueStateLine: `${NOW} 0 0 0 0 0 0 0 9999 0 0` },
      expected: [],
    },
    {
      name: 'a record 4 seconds old is fresh',
      reading: { runQueueStateLine: runQueueLine(NOW - 4, 601) },
      expected: ['cpu'],
    },
    {
      name: 'a record 6 seconds old is stale and never refuses for cpu',
      reading: { runQueueStateLine: runQueueLine(NOW - 6, 601) },
      expected: [],
    },
    {
      name: 'memory exactly 36864 MiB is admitted',
      reading: { availableMemoryKib: REMOTE_MEMORY_FLOOR_KIB },
      expected: [],
    },
    {
      name: 'memory one KiB below 36864 MiB is refused',
      reading: { availableMemoryKib: REMOTE_MEMORY_FLOOR_KIB - 1 },
      expected: ['memory'],
    },
    {
      name: 'unreadable memory is refused',
      reading: { availableMemoryKib: null },
      expected: ['memory'],
    },
    {
      name: 'root disk exactly 5 GiB is admitted',
      reading: { rootAvailableKib: ROOT_FLOOR_KIB },
      expected: [],
    },
    {
      name: 'root disk one KiB below 5 GiB is refused',
      reading: { rootAvailableKib: ROOT_FLOOR_KIB - 1 },
      expected: ['disk'],
    },
    {
      name: 'remote home disk one KiB below 1 GiB is refused',
      reading: { homeAvailableKib: HOME_FLOOR_KIB - 1 },
      expected: ['disk'],
    },
    {
      name: 'an unreachable host is refused only as unreachable',
      reading: { reachable: false, availableMemoryKib: 0, rootAvailableKib: 0 },
      expected: ['unreachable'],
    },
    {
      name: 'priority dispatch skips the cpu condition only',
      reading: {
        runQueueStateLine: runQueueLine(NOW, 9999),
        availableMemoryKib: REMOTE_MEMORY_FLOOR_KIB - 1,
      },
      priorityDispatch: true,
      expected: ['memory'],
    },
  ])('$name', ({ reading, expected, priorityDispatch }) => {
    expect(reasonsOf(reading, { priorityDispatch })).toEqual(expected);
  });
});

describe('local memory floor with live sessions', () => {
  it.each([
    { liveSessionCount: null, expectedMib: 36864 },
    { liveSessionCount: 0, expectedMib: 36864 },
    { liveSessionCount: 1, expectedMib: 41984 },
    { liveSessionCount: 2, expectedMib: 47104 },
    { liveSessionCount: 3, expectedMib: 47104 },
  ])(
    'live sessions $liveSessionCount give a floor of $expectedMib MiB',
    ({ liveSessionCount, expectedMib }) => {
      expect(
        memoryFloorMibOf({
          isLocal: true,
          liveSessionCount,
          settings: DEFAULT_WORKER_LAUNCH_SETTINGS,
        }),
      ).toBe(expectedMib);
      const atFloorKib = expectedMib * MIB_IN_KIB;
      expect(
        reasonsOf(
          { liveSessionCount, availableMemoryKib: atFloorKib },
          { isLocal: true },
        ),
      ).toEqual([]);
      expect(
        reasonsOf(
          { liveSessionCount, availableMemoryKib: atFloorKib - 1 },
          { isLocal: true },
        ),
      ).toEqual(['memory']);
    },
  );

  it('does not apply the remote home disk condition to the local host', () => {
    expect(reasonsOf({ homeAvailableKib: 0 }, { isLocal: true })).toEqual([]);
  });
});

describe('parseRunQueueStateLine', () => {
  it('reads the epoch and the window mean from a 16-field line', () => {
    expect(parseRunQueueStateLine(runQueueLine(NOW, 12.5))).toEqual({
      epochSeconds: NOW,
      meanWaitingTasksPerCpu: 12.5,
    });
  });

  it.each([
    { name: 'null', line: null },
    { name: 'too few fields', line: '1 2 3' },
    { name: 'non-numeric mean', line: `${NOW} 0 0 0 0 0 0 0 x 0 0 0 0 0 0 0` },
  ])('returns null for $name', ({ line }) => {
    expect(parseRunQueueStateLine(line)).toBeNull();
  });
});
