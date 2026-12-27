// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useProjectPreparationLimits } from './useProjectPreparationLimits';

type HookResult = ReturnType<typeof useProjectPreparationLimits>;
type LatestResult = { current: HookResult | null };

const HookProbe = ({ latest }: { latest: LatestResult }) => {
  latest.current = useProjectPreparationLimits();
  return null;
};

const renderHookForTest = async () => {
  const latest: LatestResult = { current: null };
  const container = document.createElement('div');
  document.body.append(container);
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(createElement(HookProbe, { latest }));
  });
  return { latest, root };
};

const waitForCondition = async (condition: () => boolean) => {
  const deadline = Date.now() + 1000;
  while (!condition() && Date.now() < deadline) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  expect(condition()).toBe(true);
};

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
      const rendered = await renderHookForTest();

      await waitForCondition(
        () => rendered.latest.current?.isLoadingProjects === false,
      );
      expect(rendered.latest.current?.loadError).toBe(testCase.expectedError);
      expect(consoleError).toHaveBeenCalled();
      act(() => {
        rendered.root.unmount();
      });
      vi.restoreAllMocks();
    }
  });
});
