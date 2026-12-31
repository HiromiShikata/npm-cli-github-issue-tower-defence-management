export const awaitingOwnerListSettingsStorageKey =
  'tdpm-awaiting-owner-list-visibility-settings';

export const readShowExecutiveSummaryAndActionButton = (
  storage: Pick<Storage, 'getItem'>,
): boolean => {
  const raw = storage.getItem(awaitingOwnerListSettingsStorageKey);
  if (raw === null) return true;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return true;
    return !(
      'showExecutiveSummaryAndActionButton' in parsed &&
      parsed.showExecutiveSummaryAndActionButton === false
    );
  } catch (caught: unknown) {
    console.error(
      `${awaitingOwnerListSettingsStorageKey} is not valid JSON; showing the summary and action button`,
      caught,
    );
    return true;
  }
};
