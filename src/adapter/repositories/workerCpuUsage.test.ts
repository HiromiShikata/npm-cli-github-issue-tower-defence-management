import {
  measureWorkerCpu,
  parseCgroupUserUsec,
  type WorkerCpuSample,
} from './workerCpuUsage';

describe('parseCgroupUserUsec', () => {
  const cases: Array<[string, number | null]> = [
    ['user_usec 123456\nsystem_usec 7\n', 123456],
    ['system_usec 7\n', null],
    ['user_usec nope\n', null],
    ['user_usec -1\n', null],
  ];

  it.each(cases)('parses %j as %j', (text, expected) => {
    expect(parseCgroupUserUsec(text)).toBe(expected);
  });
});

describe('measureWorkerCpu', () => {
  const previousSample: WorkerCpuSample = {
    userUsec: 1000,
    capturedAtMs: 1000,
    logicalCpuCount: 2,
  };
  const currentSample: WorkerCpuSample = {
    userUsec: 5000,
    capturedAtMs: 6000,
    logicalCpuCount: 4,
  };

  const cases = [
    {
      name: 'keeps the previous sample when current is missing',
      previous: { percent: 3, sample: previousSample },
      current: null,
      expected: { percent: null, sample: previousSample },
    },
    {
      name: 'stores the first current sample without a percentage',
      previous: { percent: null, sample: null },
      current: currentSample,
      expected: { percent: null, sample: currentSample },
    },
    {
      name: 'keeps the previous measurement for a short elapsed time',
      previous: { percent: 3, sample: previousSample },
      current: { ...currentSample, capturedAtMs: 1999 },
      expected: { percent: 3, sample: previousSample },
    },
    {
      name: 'rejects a backwards timestamp and uses the current sample',
      previous: { percent: 3, sample: previousSample },
      current: { ...currentSample, capturedAtMs: 999 },
      expected: {
        percent: null,
        sample: { ...currentSample, capturedAtMs: 999 },
      },
    },
    {
      name: 'rejects a reset counter and uses the current sample',
      previous: { percent: 3, sample: previousSample },
      current: { ...currentSample, userUsec: 999 },
      expected: { percent: null, sample: { ...currentSample, userUsec: 999 } },
    },
    {
      name: 'calculates percent from elapsed time and logical CPUs',
      previous: { percent: null, sample: previousSample },
      current: currentSample,
      expected: { percent: 0.02, sample: currentSample },
    },
  ];

  it.each(cases)('$name', ({ previous, current, expected }) => {
    expect(measureWorkerCpu(previous, current)).toEqual(expected);
  });
});
