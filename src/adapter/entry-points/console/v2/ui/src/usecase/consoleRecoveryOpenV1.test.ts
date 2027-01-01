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
});
