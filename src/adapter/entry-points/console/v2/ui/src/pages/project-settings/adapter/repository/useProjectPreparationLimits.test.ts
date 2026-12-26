// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useProjectPreparationLimits } from './useProjectPreparationLimits';

const rootReactPath = vi.hoisted(
  () => `${process.cwd()}/../../../../../../node_modules/react/index.js`,
);
vi.mock('react', async () => import(rootReactPath));

describe('useProjectPreparationLimits error paths', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exposes load errors from an unreachable server or local store failure', async () => {
    const cases = [
      {
        name: 'server is not reached',
        prepare: () => {
          Object.defineProperty(globalThis, 'indexedDB', {
            configurable: true,
            value: new IDBFactory(),
          });
          vi.spyOn(window, 'fetch').mockResolvedValue(
            new Response('{}', { status: 503 }),
          );
        },
        expectedError: 'Failed to load settings',
      },
      {
        name: 'local store cannot be opened',
        prepare: () => {
          Object.defineProperty(globalThis, 'indexedDB', {
            configurable: true,
            value: undefined,
          });
          vi.spyOn(window, 'fetch');
        },
        expectedError: 'Failed to load settings',
      },
    ];

    for (const testCase of cases) {
      testCase.prepare();
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const rendered = renderHook(() => useProjectPreparationLimits());

      await waitFor(() => {
        expect(rendered.result.current.isLoadingProjects).toBe(false);
      });
      expect(rendered.result.current.loadError).toBe(testCase.expectedError);
      expect(consoleError).toHaveBeenCalled();
      act(() => rendered.unmount());
      vi.restoreAllMocks();
    }
  });
});
