import { previousDispatchTokenKeepLimitOf } from './previousDispatchTokenKeepDecision';

describe('previousDispatchTokenKeepLimitOf', () => {
  it.each([
    {
      title: 'uses the normal limit at zero utilization',
      sevenDayUtilization: 0,
      taperedLimit: 2,
      normalConcurrentLimit: 6,
      expectedLimit: 6,
    },
    {
      title: 'uses the normal limit below the taper threshold',
      sevenDayUtilization: 0.94,
      taperedLimit: 2,
      normalConcurrentLimit: 6,
      expectedLimit: 6,
    },
    {
      title: 'uses the tapered limit at the taper threshold',
      sevenDayUtilization: 0.95,
      taperedLimit: 2,
      normalConcurrentLimit: 6,
      expectedLimit: 2,
    },
    {
      title: 'uses the tapered limit near full utilization',
      sevenDayUtilization: 0.99,
      taperedLimit: 2,
      normalConcurrentLimit: 6,
      expectedLimit: 2,
    },
    {
      title: 'preserves a larger normal limit below the taper threshold',
      sevenDayUtilization: 0.5,
      taperedLimit: 20,
      normalConcurrentLimit: 60,
      expectedLimit: 60,
    },
  ])(
    '$title',
    ({
      sevenDayUtilization,
      taperedLimit,
      normalConcurrentLimit,
      expectedLimit,
    }) => {
      expect(
        previousDispatchTokenKeepLimitOf(
          sevenDayUtilization,
          taperedLimit,
          normalConcurrentLimit,
        ),
      ).toBe(expectedLimit);
    },
  );
});
