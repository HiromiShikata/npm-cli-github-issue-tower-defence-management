import { describe, expect, it } from 'vitest';
import {
  readStoredConsoleVersionValue,
  writeStoredConsoleVersionValue,
} from './browserConsoleVersionStorage';

describe('browserConsoleVersionStorage', () => {
  it('reads and writes the console version under the canonical local-storage key', () => {
    const values = new Map<string, string>();
    const fakeLocalStorage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };
    const previousWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { localStorage: fakeLocalStorage },
    });

    try {
      expect(readStoredConsoleVersionValue()).toBeNull();
      writeStoredConsoleVersionValue('v2');
      expect(values.get('tdpm-console-version')).toBe('v2');
      expect(readStoredConsoleVersionValue()).toBe('v2');
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: previousWindow,
      });
    }
  });
});
