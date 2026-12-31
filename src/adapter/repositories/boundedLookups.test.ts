import {
  runWithConcurrencyLimit,
  valueOfSettledLookup,
} from './boundedLookups';

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

describe('runWithConcurrencyLimit', () => {
  it.each([
    {
      name: 'keeps input order when later items finish first',
      items: [1, 2, 3, 4],
      limit: 4,
      delayOf: (item: number) => (5 - item) * 3,
      expectedMaxInFlight: 4,
    },
    {
      name: 'never runs more tasks at once than the limit',
      items: Array.from({ length: 20 }, (_, index) => index),
      limit: 3,
      delayOf: () => 2,
      expectedMaxInFlight: 3,
    },
    {
      name: 'runs fewer tasks than the limit when there are fewer items',
      items: [1, 2],
      limit: 16,
      delayOf: () => 2,
      expectedMaxInFlight: 2,
    },
  ])('$name', async ({ items, limit, delayOf, expectedMaxInFlight }) => {
    let inFlight = 0;
    let maxInFlight = 0;

    const results = await runWithConcurrencyLimit(
      items,
      limit,
      async (item) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await sleep(delayOf(item));
        inFlight -= 1;
        return item * 10;
      },
      { stopLaunchingOnFailure: false },
    );

    expect(
      results.map((result) =>
        result === undefined ? 'not launched' : valueOfSettledLookup(result),
      ),
    ).toEqual(items.map((item) => item * 10));
    expect(maxInFlight).toBe(expectedMaxInFlight);
  });

  it('records a failure per item and still runs the other items when not stopping on failure', async () => {
    const results = await runWithConcurrencyLimit(
      [1, 2, 3],
      1,
      async (item) => {
        if (item === 2) throw new Error('second failed');
        return item;
      },
      { stopLaunchingOnFailure: false },
    );

    expect(results[0]).toEqual({ ok: true, value: 1 });
    expect(results[1]).toEqual({
      ok: false,
      error: new Error('second failed'),
    });
    expect(results[2]).toEqual({ ok: true, value: 3 });
  });

  it('launches no item after a failure when stopping on failure', async () => {
    const launched: number[] = [];

    const results = await runWithConcurrencyLimit(
      [1, 2, 3, 4],
      1,
      async (item) => {
        launched.push(item);
        if (item === 2) throw new Error('second failed');
        return item;
      },
      { stopLaunchingOnFailure: true },
    );

    expect(launched).toEqual([1, 2]);
    expect(results[2]).toBeUndefined();
    expect(results[3]).toBeUndefined();
  });
});

describe('valueOfSettledLookup', () => {
  it.each([
    {
      name: 'returns the value of a success',
      lookup: { ok: true as const, value: 'x' },
      expected: 'x',
    },
  ])('$name', ({ lookup, expected }) => {
    expect(valueOfSettledLookup(lookup)).toBe(expected);
  });

  it('throws the recorded error of a failure', () => {
    const error = new Error('lookup failed');

    expect(() => valueOfSettledLookup({ ok: false, error })).toThrow(error);
  });
});

describe('runWithConcurrencyLimit across calls running at the same time', () => {
  it('never has more than sixteen tasks in flight across the calls together', async () => {
    let inFlight = 0;
    let maximumInFlight = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const task = async (): Promise<void> => {
      inFlight += 1;
      maximumInFlight = Math.max(maximumInFlight, inFlight);
      await gate;
      inFlight -= 1;
    };
    const items = Array.from({ length: 16 }, (_, index) => index);
    const calls = Promise.all([
      runWithConcurrencyLimit(items, 16, task, {
        stopLaunchingOnFailure: false,
      }),
      runWithConcurrencyLimit(items, 16, task, {
        stopLaunchingOnFailure: false,
      }),
    ]);
    await sleep(20);
    try {
      expect(maximumInFlight).toBe(16);
    } finally {
      release();
    }
    await calls;
    expect(maximumInFlight).toBe(16);
  });
});
