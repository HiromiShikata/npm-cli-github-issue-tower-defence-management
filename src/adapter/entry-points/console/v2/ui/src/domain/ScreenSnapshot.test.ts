import { describe, expect, it } from 'vitest';
import type { ScreenSnapshot } from './ScreenSnapshot';
import { advanceScreenSnapshot, pinScreenSnapshot } from './ScreenSnapshot';

describe('ScreenSnapshot', () => {
  it('pins a URL and revision at the supplied time', () => {
    const now = new Date('2026-12-24T01:00:00Z');
    expect(pinScreenSnapshot('/projects/demo/TodoByHuman', 7, now)).toEqual({
      screenUrl: '/projects/demo/TodoByHuman',
      revision: 7,
      pinnedAt: now,
    });
  });

  it('re-pins only on Submit and Reload, while background sync leaves it unchanged', () => {
    const original: ScreenSnapshot = {
      screenUrl: '/projects/demo/TodoByHuman',
      revision: 7,
      pinnedAt: new Date('2026-12-24T01:00:00Z'),
    };
    const now = new Date('2026-12-24T02:00:00Z');
    const cases: Array<{
      trigger: 'Submit' | 'Reload' | 'BackgroundSync';
      expected: ScreenSnapshot;
    }> = [
      {
        trigger: 'Submit',
        expected: { ...original, revision: 8, pinnedAt: now },
      },
      {
        trigger: 'Reload',
        expected: { ...original, revision: 8, pinnedAt: now },
      },
      { trigger: 'BackgroundSync', expected: original },
    ];
    for (const testCase of cases) {
      expect(advanceScreenSnapshot(original, testCase.trigger, 8, now)).toEqual(
        testCase.expected,
      );
    }
  });
});
