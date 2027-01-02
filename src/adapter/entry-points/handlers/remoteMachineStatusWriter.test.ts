import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import {
  buildSshInvocation,
  parseRemoteMetricsOutput,
  parseRemoteSubagentFactsOutput,
  parseWorkerHostsYaml,
  REMOTE_COMMAND_TIMEOUT_MS,
  REMOTE_METRICS_COMMAND,
  REMOTE_SUBAGENT_FACTS_COMMAND,
  REMOTE_SUBAGENT_FACTS_TIMEOUT_MS,
  type RemoteMachineStatusEntry,
  type RemoteMachineStatusFile,
  writeRemoteMachineStatus,
} from './remoteMachineStatusWriter';

const temporaryPaths: string[] = [];

const makeTempDirectory = (): string => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'tdpm-remote-status-'),
  );
  temporaryPaths.push(directory);
  return directory;
};

const makeTempFile = (content: string): string => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'tdpm-remote-status-'),
  );
  temporaryPaths.push(directory);
  const filePath = path.join(directory, 'worker-hosts.yml');
  fs.writeFileSync(filePath, content);
  return filePath;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isStatusEntry = (value: unknown): value is RemoteMachineStatusEntry => {
  if (!isRecord(value)) return false;
  const load = value.load;
  return (
    (typeof value.name === 'string' &&
      typeof value.reachable === 'boolean' &&
      (value.memPct === null || typeof value.memPct === 'number') &&
      (value.cpuPct === null || typeof value.cpuPct === 'number') &&
      (value.diskPct === null || typeof value.diskPct === 'number') &&
      (value.diskWaitProcessCount === null ||
        typeof value.diskWaitProcessCount === 'number') &&
      (value.swapUsedPercent === null ||
        typeof value.swapUsedPercent === 'number') &&
      (load === null ||
        (Array.isArray(load) &&
          load.length === 3 &&
          load.every((item) => typeof item === 'number'))) &&
      value.capturedAt === null) ||
    typeof value.capturedAt === 'string'
  );
};

const parseStatusFile = (content: string): RemoteMachineStatusFile => {
  const parsed: unknown = JSON.parse(content);
  if (
    !isRecord(parsed) ||
    typeof parsed.capturedAt !== 'string' ||
    !Array.isArray(parsed.machines) ||
    !parsed.machines.every(isStatusEntry)
  ) {
    throw new Error('invalid remote machine status file');
  }
  return { capturedAt: parsed.capturedAt, machines: parsed.machines };
};

const host = {
  name: 'worker-a',
  address: '192.0.2.10',
  port: 2222,
  user: 'worker-user',
};

const metricsOutput = [
  'MemTotal: 1000 kB',
  'MemAvailable: 750 kB',
  'SwapTotal: 1000 kB',
  'SwapFree: 750 kB',
  '#TDPM-SEP',
  'cpu  100 0 100 800 0 0 0 0 0 0',
  'cpu  130 0 130 840 0 0 0 0 0 0',
  '#TDPM-SEP',
  '3.5 2.5 1.5 1/100 200',
  '#TDPM-SEP',
  '1000 200 200',
  '#TDPM-SEP',
  'procs_blocked 7',
  '#TDPM-SEP',
  '1798455643 12 0 30.41 1156 3 0 0 24.13 21 1798455622 1 33681776640 1000000 0.40 78',
  '#TDPM-SEP',
  'some avg10=41.73 avg60=32.95 avg300=33.76 total=17568765422',
  '#TDPM-SEP',
  '202603.example.com',
  '#TDPM-SEP',
  'user_usec 1000',
  '#TDPM-SEP',
  '8',
].join('\n');

const workerMetricsOutput = metricsOutput;

const metricsOutputWithServerFields = metricsOutput;

const encodedMetadata = (content: string): string =>
  Buffer.from(content).toString('base64');

const factsOutput = [
  '10\t1\tclaude-worker\thttps://github.com/example-org/example-repo/issues/101\t-',
  `10\tmeta\t${encodedMetadata('{}')}`,
  `10\tmeta\t${encodedMetadata('{"finished":true}')}`,
  `10\tmeta\t${encodedMetadata('{"finished":false}')}`,
  '11\t10\tcodex-launcher\t-\t-',
].join('\n');

describe('remote machine status writer parsing', () => {
  it('parses valid worker hosts and ignores tdpmBin', () => {
    expect(
      parseWorkerHostsYaml(
        'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n    tdpmBin: ignored\n',
      ),
    ).toEqual([host]);
  });

  it('parses an empty host list', () => {
    expect(parseWorkerHostsYaml('hosts: []\n')).toEqual([]);
  });

  it.each([
    ['hosts is missing', 'worker: []\n'],
    [
      'name is empty',
      'hosts:\n  - name: ""\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    ],
    [
      'address is empty',
      'hosts:\n  - name: worker-a\n    address: ""\n    port: 2222\n    user: worker-user\n',
    ],
    [
      'user is empty',
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: ""\n',
    ],
    [
      'port is invalid',
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 0\n    user: worker-user\n',
    ],
  ])('rejects %s', (_name, yaml) => {
    expect(() => parseWorkerHostsYaml(yaml)).toThrow(Error);
  });

  it('parses remote metrics sections using the repository helper contract', () => {
    expect(parseRemoteMetricsOutput(workerMetricsOutput)).toEqual({
      memPct: 25,
      memAvailableMiB: 0,
      cpuPct: 60,
      diskPct: 80,
      diskWaitProcessCount: 7,
      swapUsedPercent: 25,
      load: [3.5, 2.5, 1.5],
      hostname: '202603.example.com',
      workerCpuUserUsec: 1000,
      logicalCpuCount: 8,
      runqueue: { epochSeconds: 1798455643, minPerCpu: 0, avgPerCpu: 30.41 },
      ioPressureSome60: 32.95,
    });
  });

  it('parses available memory MiB from the meminfo section', () => {
    expect(parseRemoteMetricsOutput(metricsOutput).memAvailableMiB).toBe(0);
  });

  it('parses remote subagent facts into per-issue-URL counts', () => {
    expect(parseRemoteSubagentFactsOutput(factsOutput)).toEqual({
      subagentCounts: {
        claudeByIssueUrl: {
          'https://github.com/example-org/example-repo/issues/101': 2,
        },
        codexByIssueUrl: {
          'https://github.com/example-org/example-repo/issues/101': 1,
        },
      },
      unreadableWorkerPids: [],
      unmeasuredIssueUrls: [],
    });
  });

  it('rejects malformed remote subagent facts', () => {
    expect(() =>
      parseRemoteSubagentFactsOutput('10\t1\tclaude-worker\tnot-a-key\t2'),
    ).toThrow(Error);
  });

  it.each([
    {
      name: 'a worker row whose URL field contains whitespace',
      output: '10\t1\tclaude-worker\thttps://github.com/a b\t-',
    },
    {
      name: 'a worker row with an empty URL field',
      output: '10\t1\tclaude-worker\t\t-',
    },
    {
      name: 'a worker row carrying a 64-hex token key instead of an issue URL',
      output:
        '10\t1\tclaude-worker\t0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\t-',
    },
    {
      name: 'a Codex launcher row that carries a URL field',
      output:
        '10\t1\tclaude-worker\thttps://github.com/example-org/example-repo/issues/101\t-\n11\t10\tcodex-launcher\thttps://github.com/example-org/example-repo/issues/101\t-',
    },
    {
      name: 'a row whose last field is not a dash',
      output:
        '10\t1\tclaude-worker\thttps://github.com/example-org/example-repo/issues/101\t2',
    },
  ])('rejects $name', ({ output }) => {
    expect(() => parseRemoteSubagentFactsOutput(output)).toThrow(
      'remote subagent facts are malformed',
    );
  });

  it('rejects output with four sections', () => {
    expect(() =>
      parseRemoteMetricsOutput(
        metricsOutput.split('\n#TDPM-SEP\n').slice(0, 4).join('\n#TDPM-SEP\n'),
      ),
    ).toThrow(Error);
  });

  it('rejects malformed remote metrics output', () => {
    expect(() => parseRemoteMetricsOutput('MemTotal: 1000 kB')).toThrow(Error);
  });

  it('includes worker CPU sections after the hostname', () => {
    expect(REMOTE_METRICS_COMMAND).toBe(
      "cat /proc/meminfo; echo '#TDPM-SEP'; grep '^cpu ' /proc/stat; sleep 0.4; grep '^cpu ' /proc/stat; echo '#TDPM-SEP'; cat /proc/loadavg; echo '#TDPM-SEP'; stat -f -c '%b %f %a' /; echo '#TDPM-SEP'; grep '^procs_blocked ' /proc/stat; echo '#TDPM-SEP'; cat \"${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/cpu-runqueue.state\" 2>/dev/null; echo '#TDPM-SEP'; cat /proc/pressure/io 2>/dev/null; echo '#TDPM-SEP'; hostname; echo '#TDPM-SEP'; cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/aiagents.slice/cpu.stat 2>/dev/null; echo '#TDPM-SEP'; nproc --all",
    );
  });

  it('builds the exact batch-mode ssh invocation', () => {
    expect(buildSshInvocation(host, REMOTE_METRICS_COMMAND)).toEqual({
      file: 'ssh',
      args: [
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=5',
        '-p',
        '2222',
        'worker-user@192.0.2.10',
        REMOTE_METRICS_COMMAND,
      ],
    });
  });
});

describe('writeRemoteMachineStatus', () => {
  let dashboardDataDir = '';
  let workerHostsPath = '';

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    for (const temporaryPath of temporaryPaths.splice(0)) {
      fs.rmSync(temporaryPath, { recursive: true, force: true });
    }
    dashboardDataDir = '';
    workerHostsPath = '';
  });

  it.each([
    [{ dashboardDataDir: null, workerHostsPath: null }],
    [{ dashboardDataDir: '', workerHostsPath: '/unconfigured' }],
  ])('does nothing when paths are missing', async (params) => {
    await writeRemoteMachineStatus(params);
  });

  it('writes successful measurements in YAML order with the supplied capture time', async () => {
    dashboardDataDir = makeTempDirectory();
    const sshControlSocketDirectory = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const runner = jest.fn((invocation: { args: string[] }) =>
      Promise.resolve(
        invocation.args[invocation.args.length - 1] ===
          REMOTE_SUBAGENT_FACTS_COMMAND
          ? factsOutput
          : metricsOutput,
      ),
    );
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: runner,
      sshControlSocketDirectory,
      now: new Date('2026-11-25T00:00:00.000Z'),
    });
    const controlSocketPath = path.join(
      sshControlSocketDirectory,
      crypto
        .createHash('sha256')
        .update('worker-user@192.0.2.10:2222')
        .digest('hex')
        .slice(0, 16),
    );
    expect(runner).toHaveBeenCalledWith(
      buildSshInvocation(host, REMOTE_METRICS_COMMAND, controlSocketPath),
      REMOTE_COMMAND_TIMEOUT_MS,
      expect.any(Function),
    );
    expect(runner).toHaveBeenCalledWith(
      buildSshInvocation(
        host,
        REMOTE_SUBAGENT_FACTS_COMMAND,
        controlSocketPath,
      ),
      REMOTE_SUBAGENT_FACTS_TIMEOUT_MS,
      expect.any(Function),
    );
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(dashboardDataDir, 'remote-machine-status.json'),
          'utf8',
        ),
      ),
    ).toEqual({
      capturedAt: '2026-11-25T00:00:00.000Z',
      machines: [
        {
          name: 'worker-a',
          reachable: true,
          memPct: 25,
          memAvailableMiB: 0,
          cpuPct: 60,
          diskPct: 80,
          diskWaitProcessCount: 7,
          swapUsedPercent: 25,
          load: [3.5, 2.5, 1.5],
          hostname: '202603.example.com',
          runqueue: {
            epochSeconds: 1798455643,
            minPerCpu: 0,
            avgPerCpu: 30.41,
          },
          ioPressureSome60: 32.95,
          subagentCounts: {
            claudeByIssueUrl: {
              'https://github.com/example-org/example-repo/issues/101': 2,
            },
            codexByIssueUrl: {
              'https://github.com/example-org/example-repo/issues/101': 1,
            },
          },
          unmeasuredClaudeIssueUrls: [],
          workerCpuPct: null,
          workerCpuSample: {
            userUsec: 1000,
            capturedAtMs: Date.parse('2026-11-25T00:00:00.000Z'),
            logicalCpuCount: 8,
          },
          workerToolCallCount: 0,
          capturedAt: '2026-11-25T00:00:00.000Z',
        },
      ],
    });
  });

  it('does not report a worker tool call error when the dashboard data directory is new', async () => {
    const parentDirectory = makeTempDirectory();
    dashboardDataDir = path.join(parentDirectory, 'dashboard');
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const reportError = jest.fn<void, [string]>();
    const runner = jest.fn((invocation: { args: string[] }) =>
      Promise.resolve(
        invocation.args[invocation.args.length - 1] ===
          REMOTE_SUBAGENT_FACTS_COMMAND
          ? factsOutput
          : metricsOutput,
      ),
    );

    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: runner,
      reportError,
      now: new Date('2026-11-25T00:00:00.000Z'),
    });

    expect(reportError).not.toHaveBeenCalledWith(
      expect.stringContaining('Could not count worker tool calls'),
    );
  });

  it('writes null tool call count when the worker log directory is missing', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const reportError = jest.fn<void, [string]>();
    const runner = jest.fn((invocation: { args: string[] }) =>
      Promise.resolve(
        invocation.args[invocation.args.length - 1] ===
          REMOTE_SUBAGENT_FACTS_COMMAND
          ? factsOutput
          : metricsOutput,
      ),
    );

    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: path.join(dashboardDataDir, 'missing-logs'),
      runRemoteCommand: runner,
      reportError,
      now: new Date('2026-11-25T00:00:00.000Z'),
    });

    const written = parseStatusFile(
      fs.readFileSync(
        path.join(dashboardDataDir, 'remote-machine-status.json'),
        'utf8',
      ),
    );
    expect(written.machines[0]).toMatchObject({
      name: 'worker-a',
      reachable: true,
      memPct: 25,
      cpuPct: 60,
      diskPct: 80,
      diskWaitProcessCount: 7,
      swapUsedPercent: 25,
      workerToolCallCount: null,
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.stringContaining('Could not count worker tool calls'),
    );
  });

  it('keeps the previous values and hostname after a failed measurement on restart', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const workerLogDirectory = makeTempDirectory();
    const runner = jest.fn(() => Promise.resolve(workerMetricsOutput));
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory,
      runRemoteCommand: runner,
      now: new Date('2026-11-25T00:00:00.000Z'),
    });
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory,
      runRemoteCommand: () => Promise.reject(new Error('connection refused')),
      now: new Date('2026-11-25T00:01:00.000Z'),
    });

    const written = parseStatusFile(
      fs.readFileSync(
        path.join(dashboardDataDir, 'remote-machine-status.json'),
        'utf8',
      ),
    );
    expect(written.machines[0]).toMatchObject({
      name: 'worker-a',
      reachable: false,
      hostname: '202603.example.com',
      memPct: 25,
      capturedAt: '2026-11-25T00:00:00.000Z',
    });
  });

  it('writes null values and no capture time when the first measurement fails', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: () => Promise.reject(new Error('connection refused')),
      now: new Date('2026-11-25T00:00:00.000Z'),
    });

    const written = parseStatusFile(
      fs.readFileSync(
        path.join(dashboardDataDir, 'remote-machine-status.json'),
        'utf8',
      ),
    );
    expect(written.machines[0]).toMatchObject({
      name: 'worker-a',
      reachable: false,
      hostname: null,
      memPct: null,
      capturedAt: null,
    });
  });

  it('preserves a successful interleaved write when an older call fails later', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const workerLogDirectory = makeTempDirectory();
    const releaseSlowFailure: { current: () => void } = {
      current: () => {},
    };
    const slowFailure = new Promise<void>((resolve) => {
      releaseSlowFailure.current = resolve;
    });
    const slowCall = writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory,
      runRemoteCommand: () =>
        slowFailure.then(() => Promise.reject(new Error('connection refused'))),
      now: new Date('2026-11-25T00:00:00.000Z'),
    });
    await new Promise((resolve) => setImmediate(resolve));
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory,
      runRemoteCommand: () => Promise.resolve(workerMetricsOutput),
      now: new Date('2026-11-25T00:01:00.000Z'),
    });
    releaseSlowFailure.current();
    await slowCall;

    const written = parseStatusFile(
      fs.readFileSync(
        path.join(dashboardDataDir, 'remote-machine-status.json'),
        'utf8',
      ),
    );
    expect(written.machines[0]).toMatchObject({
      reachable: true,
      hostname: '202603.example.com',
      capturedAt: '2026-11-25T00:01:00.000Z',
    });
  });

  it('writes hostname, runqueue, and io pressure from sections 5, 6, and 7', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const runner = jest.fn((invocation: { args: string[] }) =>
      Promise.resolve(
        invocation.args[invocation.args.length - 1] ===
          REMOTE_SUBAGENT_FACTS_COMMAND
          ? factsOutput
          : metricsOutputWithServerFields,
      ),
    );

    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: runner,
      now: new Date('2026-11-25T00:00:00.000Z'),
    });

    const written = parseStatusFile(
      fs.readFileSync(
        path.join(dashboardDataDir, 'remote-machine-status.json'),
        'utf8',
      ),
    );
    expect(written.machines[0]).toMatchObject({
      hostname: '202603.example.com',
      runqueue: { epochSeconds: 1798455643, minPerCpu: 0, avgPerCpu: 30.41 },
      ioPressureSome60: 32.95,
      capturedAt: '2026-11-25T00:00:00.000Z',
    });
  });

  it('rejects the old five-section metrics output for a host', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const reportError = jest.fn<void, [string]>();
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: jest
        .fn()
        .mockResolvedValue(
          metricsOutput
            .split('\n#TDPM-SEP\n')
            .slice(0, 5)
            .join('\n#TDPM-SEP\n'),
        ),
      reportError,
    });
    const written = parseStatusFile(
      fs.readFileSync(
        path.join(dashboardDataDir, 'remote-machine-status.json'),
        'utf8',
      ),
    );
    expect(written.machines[0].reachable).toBe(false);
    expect(reportError).toHaveBeenCalled();
  });

  it('keeps the host metrics and marks its subagent counts unavailable when the facts scan fails', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const reportError = jest.fn<void, [string]>();
    const runner = jest.fn((invocation: { args: string[] }) =>
      invocation.args[invocation.args.length - 1] ===
      REMOTE_SUBAGENT_FACTS_COMMAND
        ? Promise.reject(new Error('timed out'))
        : Promise.resolve(metricsOutput),
    );
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: runner,
      reportError,
      now: new Date('2026-11-25T00:00:00.000Z'),
    });
    const written = parseStatusFile(
      fs.readFileSync(
        path.join(dashboardDataDir, 'remote-machine-status.json'),
        'utf8',
      ),
    );
    expect(written.machines[0]).toMatchObject({
      name: 'worker-a',
      reachable: true,
      memPct: 25,
      cpuPct: 60,
      diskPct: 80,
      diskWaitProcessCount: 7,
      swapUsedPercent: 25,
      subagentCounts: null,
      unmeasuredClaudeIssueUrls: [],
    });
    expect(reportError).toHaveBeenCalledWith(
      'remote machine worker-a subagent counts could not be measured: timed out',
    );
  });

  it('keeps the readable counts and lists the unreadable worker issue URL when a worker is unreadable', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const reportError = jest.fn<void, [string]>();
    const unreadableFacts = [
      '10\t1\tclaude-worker\thttps://github.com/example-org/example-repo/issues/101\t-',
      '10\tmeta\t!',
    ].join('\n');
    const runner = jest.fn((invocation: { args: string[] }) =>
      Promise.resolve(
        invocation.args[invocation.args.length - 1] ===
          REMOTE_SUBAGENT_FACTS_COMMAND
          ? unreadableFacts
          : metricsOutput,
      ),
    );
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: runner,
      reportError,
      now: new Date('2026-11-25T00:00:00.000Z'),
    });
    const written = parseStatusFile(
      fs.readFileSync(
        path.join(dashboardDataDir, 'remote-machine-status.json'),
        'utf8',
      ),
    );
    expect(written.machines[0]).toMatchObject({
      reachable: true,
      subagentCounts: { claudeByIssueUrl: {}, codexByIssueUrl: {} },
      unmeasuredClaudeIssueUrls: [
        'https://github.com/example-org/example-repo/issues/101',
      ],
    });
    expect(reportError).toHaveBeenCalledWith(
      'remote machine worker-a has unreadable Claude worker subagent count for pid 10',
    );
  });

  it('continues after one host fails and reports an unreachable entry', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n  - name: worker-b\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const reportError = jest.fn<void, [string]>();
    const runner = jest
      .fn()
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValueOnce(metricsOutput)
      .mockResolvedValueOnce(factsOutput);
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: runner,
      reportError,
      now: new Date('2026-11-25T00:00:00.000Z'),
    });
    const written = parseStatusFile(
      fs.readFileSync(
        path.join(dashboardDataDir, 'remote-machine-status.json'),
        'utf8',
      ),
    );
    expect(written.machines[0]).toMatchObject({
      name: 'worker-a',
      reachable: false,
      memPct: null,
      cpuPct: null,
      diskPct: null,
      diskWaitProcessCount: null,
      swapUsedPercent: null,
      load: null,
      subagentCounts: null,
    });
    expect(written.machines[1].reachable).toBe(true);
    expect(reportError).toHaveBeenCalledWith(
      'remote machine worker-a could not be measured: connection refused',
    );
    expect(runner).toHaveBeenCalledTimes(3);
  });

  it('writes available memory MiB for a successful measurement and null for a failed entry', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n  - name: worker-b\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const reportError = jest.fn<void, [string]>();
    const runner = jest
      .fn()
      .mockResolvedValueOnce(metricsOutput)
      .mockResolvedValueOnce(factsOutput)
      .mockRejectedValueOnce(new Error('connection refused'));

    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: runner,
      reportError,
      now: new Date('2026-11-25T00:00:00.000Z'),
    });

    const written = parseStatusFile(
      fs.readFileSync(
        path.join(dashboardDataDir, 'remote-machine-status.json'),
        'utf8',
      ),
    );
    expect(written.machines).toMatchObject([
      { name: 'worker-a', memAvailableMiB: 0 },
      { name: 'worker-b', memAvailableMiB: null },
    ]);
  });

  it('captures each host when its metrics command settles for runqueue age checks', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 209901.example.com\n    port: 2222\n    user: worker-user\n  - name: worker-b\n    address: 209902.example.com\n    port: 2222\n    user: worker-user\n',
    );
    const start = new Date('2026-12-28T11:00:00.000Z');
    const startEpochSeconds = Math.floor(start.getTime() / 1000);
    const metricsOutputWithStartEpoch = metricsOutput.replace(
      '1798455643',
      String(startEpochSeconds),
    );
    const reportError = jest.fn<void, [string]>();
    const runner = jest.fn(
      async (invocation: { args: string[] }): Promise<string> => {
        if (
          invocation.args[invocation.args.length - 1] ===
          REMOTE_SUBAGENT_FACTS_COMMAND
        ) {
          return factsOutput;
        }
        if (invocation.args.includes('worker-user@209901.example.com')) {
          jest.advanceTimersByTime(6000);
          return metricsOutputWithStartEpoch;
        }
        jest.advanceTimersByTime(2000);
        throw new Error('connection refused');
      },
    );

    jest.useFakeTimers();
    jest.setSystemTime(start);
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: runner,
      reportError,
    });

    const written = parseStatusFile(
      fs.readFileSync(
        path.join(dashboardDataDir, 'remote-machine-status.json'),
        'utf8',
      ),
    );
    expect(written.capturedAt).toBe('2026-12-28T11:00:00.000Z');
    expect(written.machines).toMatchObject([
      {
        name: 'worker-a',
        reachable: true,
        capturedAt: '2026-12-28T11:00:06.000Z',
        runqueue: { epochSeconds: startEpochSeconds },
      },
      {
        name: 'worker-b',
        reachable: false,
        capturedAt: null,
        runqueue: null,
      },
    ]);
    const capturedAt = written.machines[0].capturedAt;
    if (typeof capturedAt !== 'string') {
      throw new Error('expected a successful measurement capture time');
    }
    expect(Date.parse(capturedAt) / 1000 - startEpochSeconds).toBeGreaterThan(
      5,
    );
    expect(reportError).toHaveBeenCalledWith(
      'remote machine worker-b could not be measured: connection refused',
    );
  });

  it('writes previous hosts as unreachable when the YAML cannot be read', async () => {
    dashboardDataDir = makeTempDirectory();
    const outputPath = path.join(
      dashboardDataDir,
      'remote-machine-status.json',
    );
    const previous: RemoteMachineStatusFile = {
      capturedAt: '2026-11-24T00:00:00.000Z',
      machines: [
        {
          name: 'worker-a',
          reachable: true,
          memPct: 25,
          cpuPct: 60,
          diskPct: 80,
          diskWaitProcessCount: 7,
          swapUsedPercent: 25,
          load: [3.5, 2.5, 1.5],
          capturedAt: '2026-11-24T00:00:00.000Z',
        },
        {
          name: 'worker-b',
          reachable: true,
          memPct: 30,
          cpuPct: 40,
          diskPct: 50,
          diskWaitProcessCount: 8,
          swapUsedPercent: 20,
          load: [1, 2, 3],
          capturedAt: '2026-11-24T00:00:00.000Z',
        },
      ],
    };
    fs.writeFileSync(outputPath, JSON.stringify(previous));
    const reportError = jest.fn<void, [string]>();

    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath: makeTempFile('hosts: [\n'),
      workerLogDirectory: makeTempDirectory(),
      readFile: () => {
        throw new Error('YAML config is unreadable');
      },
      reportError,
      now: new Date('2026-11-25T00:00:00.000Z'),
    });

    const written = parseStatusFile(fs.readFileSync(outputPath, 'utf8'));
    expect(written).toEqual({
      capturedAt: '2026-11-25T00:00:00.000Z',
      machines: previous.machines.map((machine) => ({
        ...machine,
        reachable: false,
        subagentCounts: null,
        unmeasuredClaudeIssueUrls: [],
      })),
    });
    expect(reportError).toHaveBeenCalledTimes(1);
    const [message] = reportError.mock.calls[0];
    expect(message).toContain('YAML config is unreadable');
  });

  it('removes a stale status file when worker hosts are not configured', async () => {
    dashboardDataDir = makeTempDirectory();
    const outputPath = path.join(
      dashboardDataDir,
      'remote-machine-status.json',
    );
    fs.writeFileSync(outputPath, '{}');

    await expect(
      writeRemoteMachineStatus({ dashboardDataDir, workerHostsPath: null }),
    ).resolves.toBeUndefined();
    expect(fs.existsSync(outputPath)).toBe(false);
  });

  it('does not throw when no status file exists and worker hosts are not configured', async () => {
    dashboardDataDir = makeTempDirectory();

    await expect(
      writeRemoteMachineStatus({
        dashboardDataDir,
        workerHostsPath: undefined,
      }),
    ).resolves.toBeUndefined();
  });

  it('uses different temporary paths for consecutive successful writes', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const renameSpy = jest.spyOn(fs, 'renameSync');
    const runner = jest.fn().mockResolvedValue(metricsOutput);

    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: runner,
    });
    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: runner,
    });

    const temporaryPathsUsed = renameSpy.mock.calls.map(
      ([sourcePath]) => sourcePath,
    );
    expect(temporaryPathsUsed).toHaveLength(2);
    expect(new Set(temporaryPathsUsed).size).toBe(2);
    expect(
      temporaryPathsUsed.every(
        (temporaryPath) =>
          path.dirname(String(temporaryPath)) === dashboardDataDir,
      ),
    ).toBe(true);
    const written = parseStatusFile(
      fs.readFileSync(
        path.join(dashboardDataDir, 'remote-machine-status.json'),
        'utf8',
      ),
    );
    expect(written.machines).toHaveLength(1);
  });

  it('rethrows a rename error and removes the temporary file', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile('hosts: []\n');
    const renameError = new Error('rename failed');
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw renameError;
    });

    await expect(
      writeRemoteMachineStatus({
        dashboardDataDir,
        workerHostsPath,
        workerLogDirectory: makeTempDirectory(),
      }),
    ).rejects.toBe(renameError);
    expect(
      fs
        .readdirSync(dashboardDataDir)
        .filter(
          (fileName) =>
            fileName !==
              path.basename(
                path.join(dashboardDataDir, 'remote-machine-status.json'),
              ) && fileName !== 'worker-tool-call-state.json',
        ),
    ).toEqual([]);
  });

  it('reports a temporary-file cleanup error and rethrows the rename error', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const renameError = new Error('rename failed for test');
    const reportError = jest.fn<void, [string]>();
    const runner = jest.fn((invocation: { args: string[] }) =>
      Promise.resolve(
        invocation.args[invocation.args.length - 1] ===
          REMOTE_SUBAGENT_FACTS_COMMAND
          ? factsOutput
          : metricsOutput,
      ),
    );
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw renameError;
    });
    jest.spyOn(fs, 'rmSync').mockImplementation(() => {
      throw new Error('cleanup failed for test');
    });

    await expect(
      writeRemoteMachineStatus({
        dashboardDataDir,
        workerHostsPath,
        workerLogDirectory: makeTempDirectory(),
        reportError,
        runRemoteCommand: runner,
      }),
    ).rejects.toBe(renameError);
    expect(reportError).toHaveBeenCalledTimes(1);
    const [message] = reportError.mock.calls[0];
    expect(message).toContain(
      'could not remove temporary remote machine status file',
    );
    expect(message).toContain('cleanup failed for test');
  });

  it('propagates a temporary-file write error and removes the temporary file', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile('hosts: []\n');
    const writeError = new Error('write failed');
    jest.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
      throw writeError;
    });

    await expect(
      writeRemoteMachineStatus({
        dashboardDataDir,
        workerHostsPath,
        workerLogDirectory: makeTempDirectory(),
      }),
    ).rejects.toBe(writeError);
    expect(
      fs
        .readdirSync(dashboardDataDir)
        .filter(
          (fileName) =>
            fileName !==
              path.basename(
                path.join(dashboardDataDir, 'remote-machine-status.json'),
              ) && fileName !== 'worker-tool-call-state.json',
        ),
    ).toEqual([]);
  });

  it('rethrows a rename error and removes the temporary file after worker-hosts parsing fails', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile('hosts: [\n');
    const renameError = new Error('rename failed after parse error');
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw renameError;
    });

    await expect(
      writeRemoteMachineStatus({
        dashboardDataDir,
        workerHostsPath,
        workerLogDirectory: makeTempDirectory(),
        readFile: () => {
          throw new Error('YAML config is unreadable');
        },
      }),
    ).rejects.toBe(renameError);
    expect(
      fs
        .readdirSync(dashboardDataDir)
        .filter(
          (fileName) =>
            fileName !==
            path.basename(
              path.join(dashboardDataDir, 'remote-machine-status.json'),
            ),
        ),
    ).toEqual([]);
  });

  it('propagates a temporary-file write error after worker-hosts parsing fails', async () => {
    dashboardDataDir = makeTempDirectory();
    workerHostsPath = makeTempFile('hosts: [\n');
    const writeError = new Error('write failed after parse error');
    jest.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
      throw writeError;
    });

    await expect(
      writeRemoteMachineStatus({
        dashboardDataDir,
        workerHostsPath,
        workerLogDirectory: makeTempDirectory(),
        readFile: () => {
          throw new Error('YAML config is unreadable');
        },
      }),
    ).rejects.toBe(writeError);
    expect(
      fs
        .readdirSync(dashboardDataDir)
        .filter(
          (fileName) =>
            fileName !==
            path.basename(
              path.join(dashboardDataDir, 'remote-machine-status.json'),
            ),
        ),
    ).toEqual([]);
  });
});

describe('REMOTE_METRICS_COMMAND', () => {
  it('prints exactly ten sections and a non-empty hostname section', async () => {
    const { execFile } = await import('child_process');
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile('sh', ['-c', REMOTE_METRICS_COMMAND], (error, output) => {
        if (error) reject(new Error(error.message, { cause: error }));
        else resolve(output);
      });
    });
    const sections = stdout.split(/^(?:#TDPM-SEP)\s*$/m);
    expect(sections).toHaveLength(10);
    expect(sections[7].trim()).not.toBe('');
  });
});

describe('remote machine status read failures', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    for (const temporaryPath of temporaryPaths.splice(0)) {
      fs.rmSync(temporaryPath, { recursive: true, force: true });
    }
  });

  it.each([
    ['empty', ''],
    ['truncated JSON', '{"machines": ['],
    ['invalid JSON', '{not-json'],
    [
      'missing machines',
      JSON.stringify({ capturedAt: '2026-11-25T00:00:00.000Z' }),
    ],
  ])(
    'reports and writes a fresh status file when worker-hosts parsing fails and the file is %s',
    async (_name, content) => {
      const dashboardDataDir = makeTempDirectory();
      const workerHostsPath = makeTempFile('hosts: [\n');
      const outputPath = path.join(
        dashboardDataDir,
        'remote-machine-status.json',
      );
      fs.writeFileSync(outputPath, content);
      const reportError = jest.fn<void, [string]>();

      await writeRemoteMachineStatus({
        dashboardDataDir,
        workerHostsPath,
        workerLogDirectory: makeTempDirectory(),
        readFile: () => {
          throw new Error('worker hosts unavailable');
        },
        reportError,
      });

      expect(reportError).toHaveBeenCalledWith(
        expect.stringContaining(outputPath),
      );
      const written = parseStatusFile(fs.readFileSync(outputPath, 'utf8'));
      expect(written.capturedAt).toEqual(expect.any(String));
      expect(written.machines).toEqual([]);
    },
  );

  it.each([
    ['empty', ''],
    ['truncated JSON', '{"machines": ['],
    ['invalid JSON', '{not-json'],
    [
      'missing machines',
      JSON.stringify({ capturedAt: '2026-11-25T00:00:00.000Z' }),
    ],
  ])(
    'reports and writes fresh measurements when the status file is %s',
    async (_name, content) => {
      const dashboardDataDir = makeTempDirectory();
      const workerHostsPath = makeTempFile(
        'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
      );
      const outputPath = path.join(
        dashboardDataDir,
        'remote-machine-status.json',
      );
      fs.writeFileSync(outputPath, content);
      const reportError = jest.fn<void, [string]>();

      await writeRemoteMachineStatus({
        dashboardDataDir,
        workerHostsPath,
        workerLogDirectory: makeTempDirectory(),
        runRemoteCommand: jest.fn((invocation: { args: string[] }) =>
          Promise.resolve(
            invocation.args[invocation.args.length - 1] ===
              REMOTE_SUBAGENT_FACTS_COMMAND
              ? factsOutput
              : metricsOutput,
          ),
        ),
        reportError,
      });

      expect(reportError).toHaveBeenCalledWith(
        expect.stringContaining(outputPath),
      );
      const written = parseStatusFile(fs.readFileSync(outputPath, 'utf8'));
      expect(written.capturedAt).toEqual(expect.any(String));
      expect(written.machines).toHaveLength(1);
      expect(written.machines[0].name).toBe('worker-a');
    },
  );

  it('reports and skips writing when reading the status path fails', async () => {
    const dashboardDataDir = makeTempDirectory();
    const workerHostsPath = makeTempFile(
      'hosts:\n  - name: worker-a\n    address: 192.0.2.10\n    port: 2222\n    user: worker-user\n',
    );
    const outputPath = path.join(
      dashboardDataDir,
      'remote-machine-status.json',
    );
    fs.mkdirSync(outputPath);
    const reportError = jest.fn<void, [string]>();

    await writeRemoteMachineStatus({
      dashboardDataDir,
      workerHostsPath,
      workerLogDirectory: makeTempDirectory(),
      runRemoteCommand: jest.fn((invocation: { args: string[] }) =>
        Promise.resolve(
          invocation.args[invocation.args.length - 1] ===
            REMOTE_SUBAGENT_FACTS_COMMAND
            ? factsOutput
            : metricsOutput,
        ),
      ),
      reportError,
    });

    expect(reportError).toHaveBeenCalledWith(
      expect.stringContaining(outputPath),
    );
    expect(fs.statSync(outputPath).isDirectory()).toBe(true);
  });
});
