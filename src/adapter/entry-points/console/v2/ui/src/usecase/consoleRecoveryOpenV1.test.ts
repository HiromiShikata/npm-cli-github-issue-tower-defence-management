import { describe, expect, it } from 'vitest';
import { openV1FromConsoleRecovery } from './consoleRecoveryOpenV1';

describe('openV1FromConsoleRecovery', () => {
  it('stores V1 before navigating to the matching project tab', () => {
    const calls: string[] = [];

    openV1FromConsoleRecovery(
      {
        writeStoredValue: (value) => calls.push(`write:${value}`),
        navigateTo: (path) => calls.push(`navigate:${path}`),
      },
      '/v2/projects/demo/stories',
    );

    expect(calls).toEqual(['write:v1', 'navigate:/projects/demo/stories']);
  });

  it('stores V1 before navigating to the root when the project tab is unknown', () => {
    const calls: string[] = [];

    openV1FromConsoleRecovery(
      {
        writeStoredValue: (value) => calls.push(`write:${value}`),
        navigateTo: (path) => calls.push(`navigate:${path}`),
      },
      '/v2/projects/demo/settings',
    );

    expect(calls).toEqual(['write:v1', 'navigate:/']);
  });

  it('logs a storage write failure and still navigates to V1', () => {
    const calls: string[] = [];
    const storageError = new Error('QuotaExceededError');
    const logged: unknown[] = [];
    const originalConsoleError = console.error;
    console.error = (error: unknown) => logged.push(error);

    try {
      openV1FromConsoleRecovery(
        {
          writeStoredValue: () => {
            throw storageError;
          },
          navigateTo: (path) => calls.push(`navigate:${path}`),
        },
        '/v2/projects/demo/stories',
      );
    } finally {
      console.error = originalConsoleError;
    }

    expect(logged).toEqual([storageError]);
    expect(calls).toEqual(['navigate:/projects/demo/stories']);
  });
});
