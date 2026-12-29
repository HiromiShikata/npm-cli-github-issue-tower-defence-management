import {
  REMOTE_METRICS_COMMAND,
  parseRemoteMetricsOutput,
} from './remoteMachineStatusWriter';

const metricsWithWorkerFields = [
  'MemTotal: 1000 kB\nMemAvailable: 750 kB\nSwapTotal: 1000 kB\nSwapFree: 750 kB',
  'cpu  100 0 100 800 0 0 0 0 0 0\ncpu  130 0 130 840 0 0 0 0 0 0',
  '1 2 3 1/2 4',
  '1000 200 200',
  'procs_blocked 1',
  '1 2 0 3.0 4',
  'some avg10=1 avg60=2 avg300=3 total=4',
  'user_usec 12345\nlogical_cpus 4',
  '202603.example.com',
].join('\n#TDPM-SEP\n');

describe('remote worker metrics contract', () => {
  it('requires nine sections and parses worker counters', () => {
    expect(parseRemoteMetricsOutput(metricsWithWorkerFields)).toMatchObject({
      workerUserUsec: 12345,
      logicalCpuCount: 4,
      hostname: '202603.example.com',
    });
    expect(() =>
      parseRemoteMetricsOutput(
        metricsWithWorkerFields
          .split('\n#TDPM-SEP\n')
          .slice(0, 8)
          .join('\n#TDPM-SEP\n'),
      ),
    ).toThrow();
  });

  it('includes the worker cgroup and logical CPU command', () => {
    expect(REMOTE_METRICS_COMMAND).toContain('aiagents.slice/cpu.stat');
    expect(REMOTE_METRICS_COMMAND).toContain('logical_cpus');
  });
});
