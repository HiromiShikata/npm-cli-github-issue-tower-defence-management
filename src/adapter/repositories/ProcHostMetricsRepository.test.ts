import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  DiskBlocks,
  ProcHostMetricsRepository,
  cpuUsedPercentFromSamples,
  cycleMinutesFromFetchTimestamps,
  parseCpuSample,
  parseDiskWaitProcessCount,
  parseDiskUsedPercent,
  parseLoadAverages,
  parseMemoryUsedPercent,
  parseMemoryAvailableMiB,
  parseSwapUsedPercent,
  parseCpuRunqueueStateLine,
  parseIoPressureSome60,
} from './ProcHostMetricsRepository';

describe('parseMemoryUsedPercent', () => {
  it('computes (total - available) / total rounded to a whole percent', () => {
    expect(
      parseMemoryUsedPercent(
        'MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 380 kB\n',
      ),
    ).toBe(62);
  });

  it('throws when MemTotal is not positive', () => {
    expect(() =>
      parseMemoryUsedPercent('MemTotal: 0 kB\nMemAvailable: 0 kB\n'),
    ).toThrow();
  });
});

describe('parseMemoryAvailableMiB', () => {
  it.each([
    ['10485760 kB', 10240],
    ['10485759 kB', 10239],
  ])('floors %s to %d MiB', (available, expected) => {
    expect(
      parseMemoryAvailableMiB(
        `MemTotal: 20000000 kB\nMemAvailable: ${available}\n`,
      ),
    ).toBe(expected);
  });

  it('throws when MemAvailable is missing', () => {
    expect(() => parseMemoryAvailableMiB('MemTotal: 20000000 kB\n')).toThrow(
      'MemTotal and MemAvailable are required',
    );
  });
});

describe('parseCpuRunqueueStateLine', () => {
  it('parses the kernel state line fields from the contract sample', () => {
    expect(
      parseCpuRunqueueStateLine(
        '1798455643 12 0 30.41 1156 3 0 0 24.13 21 1798455622 1 33681776640 1000000 0.40 78',
      ),
    ).toEqual({ epochSeconds: 1798455643, minPerCpu: 0, avgPerCpu: 30.41 });
  });

  it.each(['', '1 2', '1 2 nope 4', '1 2 3 nope'])(
    'returns null for malformed state text %j',
    (text) => {
      expect(parseCpuRunqueueStateLine(text)).toBeNull();
    },
  );
});

describe('parseIoPressureSome60', () => {
  it('parses the some avg60 value', () => {
    expect(
      parseIoPressureSome60(
        'some avg10=41.73 avg60=32.95 avg300=33.76 total=17568765422',
      ),
    ).toBe(32.95);
  });

  it('returns null when some avg60 is absent', () => {
    expect(parseIoPressureSome60('full avg10=1 avg60=2 avg300=3')).toBeNull();
  });
});

describe.each([
  ['procs_blocked 7\n', 7],
  ['intr 1\nprocs_blocked 12\n', 12],
])('parseDiskWaitProcessCount', (statText, expected) => {
  it('parses the procs_blocked count', () => {
    expect(parseDiskWaitProcessCount(statText)).toBe(expected);
  });
});

describe('parseDiskWaitProcessCount errors', () => {
  it.each(['cpu 1 2 3\n', 'procs_blocked nope\n'])(
    'throws when the procs_blocked line is missing or malformed',
    (statText) => {
      expect(() => parseDiskWaitProcessCount(statText)).toThrow();
    },
  );
});

describe.each([
  ['SwapTotal: 1000 kB\nSwapFree: 375 kB\n', 63],
  ['SwapTotal: 1000 kB\nSwapFree: 376 kB\n', 62],
  ['SwapTotal: 0 kB\nSwapFree: 0 kB\n', null],
])('parseSwapUsedPercent', (meminfoText, expected) => {
  it('computes rounded used percent or null for no swap', () => {
    expect(parseSwapUsedPercent(meminfoText)).toBe(expected);
  });
});

describe('parseSwapUsedPercent errors', () => {
  it('throws when a swap meminfo line is malformed', () => {
    expect(() =>
      parseSwapUsedPercent('SwapTotal: 1000 kB\nSwapFree: malformed kB\n'),
    ).toThrow();
  });
});

describe('parseCpuSample', () => {
  it('uses the aggregate cpu line with idle = idle + iowait and total = sum of all fields', () => {
    expect(
      parseCpuSample('cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 1 2 3 4\n'),
    ).toEqual({ total: 1000, idle: 800 });
  });

  it('throws when there is no aggregate cpu line', () => {
    expect(() => parseCpuSample('cpu0 1 2 3 4\n')).toThrow();
  });
});

describe('cpuUsedPercentFromSamples', () => {
  it('computes (total_delta - idle_delta) / total_delta', () => {
    expect(
      cpuUsedPercentFromSamples(
        { total: 1000, idle: 700 },
        { total: 1100, idle: 770 },
      ),
    ).toBe(30);
  });

  it('throws when the total delta is not positive', () => {
    expect(() =>
      cpuUsedPercentFromSamples(
        { total: 1000, idle: 700 },
        { total: 1000, idle: 700 },
      ),
    ).toThrow();
  });
});

describe('parseLoadAverages', () => {
  it('parses the first three floats from /proc/loadavg', () => {
    expect(parseLoadAverages('1.20 0.98 0.75 1/123 4567\n')).toEqual({
      oneMinute: 1.2,
      fiveMinute: 0.98,
      fifteenMinute: 0.75,
    });
  });

  it('throws when fewer than three numeric values are present', () => {
    expect(() => parseLoadAverages('1.20 0.98\n')).toThrow();
  });
});

describe('parseDiskUsedPercent', () => {
  it('excludes root-reserved blocks from the denominator like df', () => {
    expect(parseDiskUsedPercent(1100, 200, 100)).toBe(90);
  });

  it('matches df when there is no root reservation (bfree equals bavail)', () => {
    expect(parseDiskUsedPercent(1000, 100, 100)).toBe(90);
  });

  it('throws when the disk total is not positive', () => {
    expect(() => parseDiskUsedPercent(100, 200, 0)).toThrow();
  });
});

describe('cycleMinutesFromFetchTimestamps', () => {
  it('rounds the gap between the previous and current fetch to whole minutes', () => {
    expect(
      cycleMinutesFromFetchTimestamps(
        '2026-07-07T00:00:00.000Z',
        '2026-07-07T00:14:00.000Z',
      ),
    ).toBe(14);
  });

  it('rounds a 1620 second gap to 27 minutes', () => {
    expect(
      cycleMinutesFromFetchTimestamps(
        '2026-07-07T00:00:00.000Z',
        '2026-07-07T00:27:00.000Z',
      ),
    ).toBe(27);
  });

  it('returns null when either timestamp is missing', () => {
    expect(
      cycleMinutesFromFetchTimestamps(null, '2026-07-07T00:00:00.000Z'),
    ).toBeNull();
    expect(
      cycleMinutesFromFetchTimestamps('2026-07-07T00:00:00.000Z', null),
    ).toBeNull();
    expect(cycleMinutesFromFetchTimestamps(null, null)).toBeNull();
  });

  it('returns null when a timestamp is not parseable', () => {
    expect(
      cycleMinutesFromFetchTimestamps('not-a-date', '2026-07-07T00:00:00.000Z'),
    ).toBeNull();
  });
});

describe('ProcHostMetricsRepository', () => {
  let procDirectory: string;

  beforeEach(() => {
    procDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-proc-host-'));
  });

  afterEach(() => {
    fs.rmSync(procDirectory, { recursive: true, force: true });
  });

  it('reads memory used percent from /proc/meminfo', () => {
    fs.writeFileSync(
      path.join(procDirectory, 'meminfo'),
      'MemTotal: 1000 kB\nMemAvailable: 380 kB\n',
    );
    const repository = new ProcHostMetricsRepository(procDirectory);
    expect(repository.readMemoryUsedPercent()).toBe(62);
  });

  it('reads available memory MiB from the same meminfo file', () => {
    fs.writeFileSync(
      path.join(procDirectory, 'meminfo'),
      'MemTotal: 20000000 kB\nMemAvailable: 10485759 kB\n',
    );
    const repository = new ProcHostMetricsRepository(procDirectory);
    expect(repository.readMemoryAvailableMiB()).toBe(10239);
  });

  it('reads load averages from /proc/loadavg', () => {
    fs.writeFileSync(
      path.join(procDirectory, 'loadavg'),
      '2.00 1.00 0.50 1/100 200\n',
    );
    const repository = new ProcHostMetricsRepository(procDirectory);
    expect(repository.readLoadAverages()).toEqual({
      oneMinute: 2.0,
      fiveMinute: 1.0,
      fifteenMinute: 0.5,
    });
  });

  it('reads disk-wait count and swap used percent from the fake proc directory', () => {
    fs.writeFileSync(
      path.join(procDirectory, 'stat'),
      'cpu  1 2 3 4\nprocs_blocked 7\n',
    );
    fs.writeFileSync(
      path.join(procDirectory, 'meminfo'),
      'SwapTotal: 1000 kB\nSwapFree: 375 kB\n',
    );
    const repository = new ProcHostMetricsRepository(procDirectory);
    expect(repository.readDiskWaitProcessCount()).toBe(7);
    expect(repository.readSwapUsedPercent()).toBe(63);
  });

  it('reads the df-style disk used percent from the root filesystem statfs', () => {
    const diskBlocks: DiskBlocks = { blocks: 1100, bfree: 200, bavail: 100 };
    const repository = new ProcHostMetricsRepository(
      procDirectory,
      async () => {},
      () => diskBlocks,
    );
    expect(repository.readDiskUsedPercent()).toBe(90);
  });

  it('reads the df-style disk used percent for a given mountpoint', () => {
    const blocksByMountpoint: Record<string, DiskBlocks> = {
      '/': { blocks: 1100, bfree: 200, bavail: 100 },
      '/mountpoint-a': { blocks: 1000, bfree: 700, bavail: 700 },
    };
    const requestedMountpoints: string[] = [];
    const repository = new ProcHostMetricsRepository(
      procDirectory,
      async () => {},
      (mountpoint) => {
        requestedMountpoints.push(mountpoint);
        const blocks = blocksByMountpoint[mountpoint];
        if (!blocks) {
          throw new Error(`unexpected mountpoint ${mountpoint}`);
        }
        return blocks;
      },
    );
    expect(repository.readDiskUsedPercentForMountpoint('/mountpoint-a')).toBe(
      30,
    );
    expect(repository.readDiskUsedPercentForMountpoint('/')).toBe(90);
    expect(requestedMountpoints).toEqual(['/mountpoint-a', '/']);
  });

  it('samples /proc/stat twice and computes the busy percent', async () => {
    const statPath = path.join(procDirectory, 'stat');
    let sampleIndex = 0;
    fs.writeFileSync(statPath, 'cpu  700 0 0 300 0 0 0 0 0 0\n');
    const sleep = async (): Promise<void> => {
      sampleIndex += 1;
      fs.writeFileSync(statPath, 'cpu  770 0 0 330 0 0 0 0 0 0\n');
    };
    const repository = new ProcHostMetricsRepository(procDirectory, sleep);
    expect(await repository.readCpuUsedPercent()).toBe(70);
    expect(sampleIndex).toBe(1);
  });

  it('reads worker user usec and logical CPU count from injected sources', () => {
    const cgroupPath = path.join(procDirectory, 'cpu.stat');
    fs.writeFileSync(cgroupPath, 'usage_usec 8\nuser_usec 123456\n');
    const repository = new ProcHostMetricsRepository(
      procDirectory,
      async () => {},
      () => ({ blocks: 1, bfree: 1, bavail: 1 }),
      '/',
      path.join(procDirectory, 'runqueue.state'),
      () => '202601.example',
      cgroupPath,
      () => 16,
    );

    expect(repository.readWorkerCpuUserUsec()).toBe(123456);
    expect(repository.readLogicalCpuCount()).toBe(16);
  });

  it('returns null when the worker cgroup cpu.stat or user_usec line is unavailable', () => {
    const cgroupPath = path.join(procDirectory, 'cpu.stat');
    const repository = new ProcHostMetricsRepository(
      procDirectory,
      async () => {},
      () => ({ blocks: 1, bfree: 1, bavail: 1 }),
      '/',
      path.join(procDirectory, 'runqueue.state'),
      () => '202601.example',
      cgroupPath,
      () => 4,
    );

    expect(repository.readWorkerCpuUserUsec()).toBeNull();
    fs.writeFileSync(cgroupPath, 'usage_usec 8\n');
    expect(repository.readWorkerCpuUserUsec()).toBeNull();
  });

  it('reports a worker cgroup read error and returns null', () => {
    const cgroupPath = path.join(procDirectory, 'cpu.stat');
    fs.mkdirSync(cgroupPath);
    const reportError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const repository = new ProcHostMetricsRepository(
      procDirectory,
      async () => {},
      () => ({ blocks: 1, bfree: 1, bavail: 1 }),
      '/',
      path.join(procDirectory, 'runqueue.state'),
      () => '202601.example',
      cgroupPath,
      () => 4,
    );

    expect(repository.readWorkerCpuUserUsec()).toBeNull();
    expect(reportError).toHaveBeenCalled();
    reportError.mockRestore();
  });
});
