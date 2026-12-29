import {
  generateWorkerCpuUsage,
  WorkerCpuUsageSample,
} from './GenerateWorkerCpuUsageUseCase';

const previous: WorkerCpuUsageSample = {
  userUsec: 10_000_000,
  capturedAtMs: 1_000,
  logicalCpuCount: 2,
};

describe('generateWorkerCpuUsage', () => {
  it.each([
    {
      name: 'has no previous sample',
      previous: null,
      current: { userUsec: 10, capturedAtMs: 1_000, logicalCpuCount: 2 },
      percent: null,
      sample: { userUsec: 10, capturedAtMs: 1_000, logicalCpuCount: 2 },
    },
    {
      name: 'computes a normalized delta',
      previous,
      current: {
        userUsec: 11_000_000,
        capturedAtMs: 11_000,
        logicalCpuCount: 2,
      },
      percent: 5,
      sample: {
        userUsec: 11_000_000,
        capturedAtMs: 11_000,
        logicalCpuCount: 2,
      },
    },
    {
      name: 'keeps the previous sample when cgroup data is missing',
      previous,
      current: { userUsec: null, capturedAtMs: 11_000, logicalCpuCount: 2 },
      percent: null,
      sample: previous,
    },
    {
      name: 'replaces a backwards counter with the new sample',
      previous,
      current: {
        userUsec: 9_000_000,
        capturedAtMs: 11_000,
        logicalCpuCount: 2,
      },
      percent: null,
      sample: { userUsec: 9_000_000, capturedAtMs: 11_000, logicalCpuCount: 2 },
    },
  ])('handles $name', ({ previous, current, percent, sample }) => {
    expect(generateWorkerCpuUsage(previous, current)).toEqual({
      percent,
      sample,
    });
  });

  it('keeps the previous sample when the timestamp does not advance or CPUs are missing', () => {
    expect(
      generateWorkerCpuUsage(previous, {
        userUsec: 11_000_000,
        capturedAtMs: 1_000,
        logicalCpuCount: null,
      }),
    ).toEqual({ percent: null, sample: previous });
  });
});
