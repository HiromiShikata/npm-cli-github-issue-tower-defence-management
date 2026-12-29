import { parseRemoteMetricsOutput } from './remoteMachineStatusWriter';

const sections = [
  'MemTotal: 1000 kB\nMemAvailable: 750 kB\nSwapTotal: 1000 kB\nSwapFree: 750 kB',
  'cpu  100 0 100 800 0 0 0 0 0 0\ncpu  130 0 130 840 0 0 0 0 0 0',
  '1 2 3 1/2 4',
  '1000 200 200',
  'procs_blocked 1',
  '1 2 0 3.0 4',
  'some avg10=1 avg60=2 avg300=3 total=4',
  '',
  '202603.example.com',
];

describe('remote worker metric parsing boundaries', () => {
  it('returns null worker fields when section seven omits both lines', () => {
    expect(
      parseRemoteMetricsOutput(sections.join('\n#TDPM-SEP\n')),
    ).toMatchObject({
      workerUserUsec: null,
      logicalCpuCount: null,
      hostname: '202603.example.com',
    });
  });
});
