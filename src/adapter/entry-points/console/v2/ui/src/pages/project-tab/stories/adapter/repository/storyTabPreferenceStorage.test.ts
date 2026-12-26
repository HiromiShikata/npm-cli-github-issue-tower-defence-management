import { describe, expect, it } from 'vitest';
import {
  readStoryTabPreference,
  writeStoryTabPreference,
} from './storyTabPreferenceStorage';

const preference = {
  hideArchived: false,
  hideTriggered: true,
  hideEmpty: true,
  selectedStatuses: ['Todo', 'In Progress'],
};

describe('story tab preference storage', () => {
  it('returns the V2 defaults for empty storage', () => {
    expect(readStoryTabPreference({ getItem: () => null })).toEqual({
      hideArchived: true,
      hideTriggered: false,
      hideEmpty: false,
      selectedStatuses: null,
    });
  });

  it('round-trips every preference through V2-prefixed keys only', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };

    writeStoryTabPreference(storage, preference);

    expect(
      [...values.keys()].every((key) =>
        key.startsWith('tdpm-console-v2-story-'),
      ),
    ).toBe(true);
    expect(readStoryTabPreference(storage)).toEqual(preference);
  });

  it('recovers invalid stored values to the documented defaults', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    writeStoryTabPreference(storage, preference);
    for (const key of values.keys()) values.set(key, 'invalid');
    expect(readStoryTabPreference(storage)).toEqual({
      hideArchived: true,
      hideTriggered: true,
      hideEmpty: false,
      selectedStatuses: null,
    });
  });
});
