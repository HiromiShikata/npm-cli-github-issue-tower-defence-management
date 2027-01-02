import { describe, expect, it, vi } from 'vitest';
import {
  awaitingOwnerListSettingsStorageKey,
  readShowExecutiveSummaryAndActionButton,
} from './awaitingOwnerListSettings';

const storageWith = (value: string | null): Pick<Storage, 'getItem'> => ({
  getItem: (key: string) => {
    expect(key).toBe(awaitingOwnerListSettingsStorageKey);
    return value;
  },
});

describe('readShowExecutiveSummaryAndActionButton', () => {
  it.each([
    { name: 'no stored setting', raw: null, expected: true },
    {
      name: 'setting enabled',
      raw: '{"showExecutiveSummaryAndActionButton":true}',
      expected: true,
    },
    {
      name: 'setting disabled',
      raw: '{"showExecutiveSummaryAndActionButton":false}',
      expected: false,
    },
    { name: 'property absent', raw: '{}', expected: true },
    { name: 'JSON null', raw: 'null', expected: true },
    { name: 'JSON number', raw: '1', expected: true },
  ])('$name -> $expected', ({ raw, expected }) => {
    expect(readShowExecutiveSummaryAndActionButton(storageWith(raw))).toBe(
      expected,
    );
  });

  it('logs and returns the default when the stored value is not valid JSON', () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      expect(
        readShowExecutiveSummaryAndActionButton(storageWith('{broken')),
      ).toBe(true);
      expect(consoleError).toHaveBeenCalledTimes(1);
    } finally {
      consoleError.mockRestore();
    }
  });
});
