export const RETIRED_AIRPLANE_MODE_FLAG_KEY = 'tdpm_airplane_mode_on';

export const removeRetiredAirplaneModeFlag = (
  storage: Pick<Storage, 'removeItem'>,
): void => {
  storage.removeItem(RETIRED_AIRPLANE_MODE_FLAG_KEY);
};
