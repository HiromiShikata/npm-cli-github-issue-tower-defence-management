import { isBlockedByHeldUploadWait } from './heldUploadWait';

const NOW_EPOCH_MS = 1_798_000_000_000;

describe('isBlockedByHeldUploadWait', () => {
  it.each([
    {
      name: 'is blocked when a referenced held upload is still waiting',
      heldIds: ['held-a'],
      retryTimes: { 'held-a': NOW_EPOCH_MS + 1 },
      expected: true,
    },
    {
      name: 'is not blocked when the referenced retry time has passed',
      heldIds: ['held-a'],
      retryTimes: { 'held-a': NOW_EPOCH_MS - 1 },
      expected: false,
    },
    {
      name: 'is not blocked when the referenced held upload has no retry time',
      heldIds: ['held-a'],
      retryTimes: {},
      expected: false,
    },
    {
      name: 'is blocked when any one of several referenced held uploads is waiting',
      heldIds: ['held-a', 'held-b'],
      retryTimes: { 'held-a': NOW_EPOCH_MS - 1, 'held-b': NOW_EPOCH_MS + 1 },
      expected: true,
    },
    {
      name: 'is not blocked when no held upload is referenced',
      heldIds: [],
      retryTimes: {},
      expected: false,
    },
  ])('$name', ({ heldIds, retryTimes, expected }) => {
    const retryNotBeforeEpochOf = (heldId: string): number | null =>
      (retryTimes as Record<string, number | undefined>)[heldId] ?? null;
    expect(
      isBlockedByHeldUploadWait(heldIds, retryNotBeforeEpochOf, NOW_EPOCH_MS),
    ).toBe(expected);
  });
});
