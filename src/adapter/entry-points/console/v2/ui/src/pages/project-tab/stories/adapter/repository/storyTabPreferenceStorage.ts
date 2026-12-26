import type { StoryTabFilter } from '../../domain/storyTabRows';
export type StoryTabPreference = Pick<
  StoryTabFilter,
  'hideArchived' | 'hideTriggered' | 'hideEmpty' | 'selectedStatuses'
>;
const prefix = 'tdpm-console-v2-story-';
const readBoolean = (
  storage: Pick<Storage, 'getItem'>,
  key: string,
  fallback: boolean,
) => {
  const value = storage.getItem(`${prefix}${key}`);
  return value === null
    ? fallback
    : value === 'true'
      ? true
      : value === 'false'
        ? false
        : key !== 'hideEmpty';
};
export const readStoryTabPreference = (
  storage: Pick<Storage, 'getItem'>,
): StoryTabPreference => {
  const raw = storage.getItem(`${prefix}selectedStatuses`);
  let selectedStatuses: string[] | null = null;
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      selectedStatuses =
        Array.isArray(parsed) &&
        parsed.every((value) => typeof value === 'string')
          ? parsed
          : null;
    } catch {
      selectedStatuses = null;
    }
  }
  return {
    hideArchived: readBoolean(storage, 'hideArchived', true),
    hideTriggered: readBoolean(storage, 'hideTriggered', false),
    hideEmpty: readBoolean(storage, 'hideEmpty', false),
    selectedStatuses,
  };
};
export const writeStoryTabPreference = (
  storage: Pick<Storage, 'setItem' | 'removeItem'>,
  preference: StoryTabPreference,
): void => {
  storage.setItem(`${prefix}hideArchived`, String(preference.hideArchived));
  storage.setItem(`${prefix}hideTriggered`, String(preference.hideTriggered));
  storage.setItem(`${prefix}hideEmpty`, String(preference.hideEmpty));
  if (preference.selectedStatuses === null)
    storage.removeItem(`${prefix}selectedStatuses`);
  else
    storage.setItem(
      `${prefix}selectedStatuses`,
      JSON.stringify(preference.selectedStatuses),
    );
};
