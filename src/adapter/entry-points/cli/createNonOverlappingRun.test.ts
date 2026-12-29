import { createNonOverlappingRun } from './createNonOverlappingRun';

type Step = 'call' | 'release' | 'fail';

const flushMicrotasks = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

const createControllableOperation = () => {
  const starts: Array<{
    release: () => void;
    fail: (error: Error) => void;
  }> = [];
  const operation = jest.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        starts.push({ release: resolve, fail: reject });
      }),
  );
  return { operation, starts };
};

describe('createNonOverlappingRun', () => {
  it('starts the operation only when no earlier run is pending', async () => {
    const cases: Array<{
      name: string;
      steps: Step[];
      expectedStarts: number;
    }> = [
      {
        name: 'a call while the previous run is pending does not start the operation',
        steps: ['call', 'call'],
        expectedStarts: 1,
      },
      {
        name: 'a call after the previous run resolved starts the operation again',
        steps: ['call', 'release', 'call'],
        expectedStarts: 2,
      },
      {
        name: 'a call after the previous run rejected starts the operation again',
        steps: ['call', 'fail', 'call'],
        expectedStarts: 2,
      },
      {
        name: 'calls made while a run is pending start the operation once after it resolves',
        steps: ['call', 'call', 'release', 'call'],
        expectedStarts: 2,
      },
    ];
    for (const testCase of cases) {
      const { operation, starts } = createControllableOperation();
      const guarded = createNonOverlappingRun(operation);
      for (const step of testCase.steps) {
        if (step === 'call') {
          void guarded().catch(() => undefined);
        } else {
          const latest = starts[starts.length - 1];
          if (step === 'release') latest.release();
          else latest.fail(new Error('operation failed'));
        }
        await flushMicrotasks();
      }
      expect({
        case: testCase.name,
        starts: operation.mock.calls.length,
      }).toEqual({ case: testCase.name, starts: testCase.expectedStarts });
    }
  });

  it('passes the failure of the operation to the caller that started it', async () => {
    const { operation, starts } = createControllableOperation();
    const guarded = createNonOverlappingRun(operation);
    const call = guarded();
    starts[0].fail(new Error('read failed'));
    await expect(call).rejects.toThrow('read failed');
  });
});
