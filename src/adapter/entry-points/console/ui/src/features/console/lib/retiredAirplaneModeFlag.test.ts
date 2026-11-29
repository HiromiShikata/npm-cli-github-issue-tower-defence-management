import {
  RETIRED_AIRPLANE_MODE_FLAG_KEY,
  removeRetiredAirplaneModeFlag,
} from './retiredAirplaneModeFlag';

describe('removeRetiredAirplaneModeFlag', () => {
  it('removes the retired Airplane mode flag from storage', () => {
    const removed: string[] = [];
    removeRetiredAirplaneModeFlag({
      removeItem: (key: string) => {
        removed.push(key);
      },
    });
    expect(removed).toEqual([RETIRED_AIRPLANE_MODE_FLAG_KEY]);
  });
});
